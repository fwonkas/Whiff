import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { StatsDb } from "@rl/collector";
import { ApiError, createSyncClient, SYNC_SCHEMA_VERSION, type ReplayAnalysisRow, type SyncClient } from "@rl/api-contract";

export interface PushOptions {
  /** The desktop app's database (stats.db). It is copied first and never changed. */
  statsDb: string;
  /** Absent with `dryRun`. */
  server?: string;
  token?: string;
  /** Measure what would be sent (sizes, time) without a server. */
  dryRun?: boolean;
  concurrency?: number;
  log?: (message: string) => void;
  fetch?: typeof fetch;
}

export interface PushReport {
  sessions: { total: number; sent: number; unchanged: number; notStored: number; failed: { id: string; reason: string }[] };
  analysis: { total: number; sent: number };
  ballchasing: number;
  deleted: number;
  /** What the sessions came to as JSON and gzipped (what was or would be sent; unchanged ones are counted too in a dry run only). */
  bytes: { raw: number; gzip: number };
  byKind: Record<string, { sessions: number; raw: number; gzip: number }>;
  biggest: { id: string; kind: string; raw: number; gzip: number }[];
  seconds: number;
}

/** A consistent copy of a live database (SQLite's backup, safe while the app writes), opened as a StatsDb. */
export async function snapshot(path: string): Promise<{ stats: StatsDb; close(): void }> {
  const source = new DatabaseSync(path, { readOnly: true });
  const dir = mkdtempSync(join(tmpdir(), "whiff-push-"));
  const copy = join(dir, "stats.db");
  try {
    await backup(source, copy);
  } finally {
    source.close();
  }
  const stats = new StatsDb(copy);
  return {
    stats,
    close() {
      stats.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Runs `work` over `items`, `concurrency` at a time. */
async function pool<T>(items: T[], concurrency: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await work(items[i]!, i);
      }
    }),
  );
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Sends a copy of the desktop app's game data to a Whiff service: every
 * session (skipping the ones the service already has unchanged), replay
 * analyses, what ballchasing has and the matches deleted in the app. Notes,
 * tags and stars are not included: they sync both ways from step 3.
 */
export async function pushDatabase(opts: PushOptions): Promise<PushReport> {
  const log = opts.log ?? (() => {});
  const started = performance.now();
  const { stats, close } = await snapshot(opts.statsDb);
  try {
    const sql = stats.db;
    let client: SyncClient | null = null;
    const serverHashes = new Map<string, string>();
    if (!opts.dryRun) {
      if (!opts.server || !opts.token) throw new Error("a server address and a token are needed (or --dry-run)");
      client = createSyncClient(opts.server, opts.token, opts.fetch);
      const hello = await client.hello();
      if (hello.schemaVersion !== SYNC_SCHEMA_VERSION)
        throw new Error(`the service speaks sync schema ${hello.schemaVersion}, this tool ${SYNC_SCHEMA_VERSION}: update the older one`);
      log(`Signed in to the service as ${hello.username} (${hello.sessions} sessions there).`);
      for (const r of (await client.sessionHashes()).items) serverHashes.set(r.id, r.hash);
    }

    const ids = (sql.prepare("SELECT id FROM sessions ORDER BY started_at").all() as { id: string }[]).map((r) => r.id);
    const report: PushReport = {
      sessions: { total: ids.length, sent: 0, unchanged: 0, notStored: 0, failed: [] },
      analysis: { total: 0, sent: 0 },
      ballchasing: 0,
      deleted: 0,
      bytes: { raw: 0, gzip: 0 },
      byKind: {},
      biggest: [],
      seconds: 0,
    };
    log(`${ids.length} sessions to look at.`);

    let done = 0;
    await pool(ids, opts.concurrency ?? 4, async (id) => {
      const session = stats.loadSession(id);
      if (!session) return;
      const json = JSON.stringify(session);
      const hash = sha256(json);
      const unchanged = serverHashes.get(id) === hash;
      if (unchanged) report.sessions.unchanged++;
      if (!unchanged || opts.dryRun) {
        const raw = Buffer.byteLength(json);
        const gz = gzipSync(json).byteLength;
        report.bytes.raw += raw;
        report.bytes.gzip += gz;
        const kind = (report.byKind[session.kind] ??= { sessions: 0, raw: 0, gzip: 0 });
        kind.sessions++;
        kind.raw += raw;
        kind.gzip += gz;
        report.biggest.push({ id, kind: session.kind, raw, gzip: gz });
        if (report.biggest.length > 40) report.biggest = report.biggest.sort((a, b) => b.gzip - a.gzip).slice(0, 5);
      }
      if (!unchanged && client) {
        try {
          const r = await client.putSession(session as never, hash);
          if (r.saved) report.sessions.sent++;
          else report.sessions.notStored++;
        } catch (e) {
          report.sessions.failed.push({ id, reason: e instanceof ApiError ? `${e.status} ${e.message}` : String(e) });
        }
      }
      if (++done % 100 === 0) log(`  ${done} of ${ids.length} sessions`);
    });
    report.biggest = report.biggest.sort((a, b) => b.gzip - a.gzip).slice(0, 5);

    // Replay analyses newer than the service's.
    const rows = (sql.prepare("SELECT replay_id, match_guid, analyzer, analyzed_at, error, data FROM replay_analysis").all() as Record<string, unknown>[]).map(
      (r): ReplayAnalysisRow => ({ replayId: String(r.replay_id), matchGuid: (r.match_guid as string | null) ?? null, analyzer: String(r.analyzer), analyzedAt: Number(r.analyzed_at), error: (r.error as string | null) ?? null, data: (r.data as string | null) ?? null }),
    );
    report.analysis.total = rows.length;
    if (client) {
      const known = new Map((await client.analysisIndex()).items.map((i) => [i.replayId, i]));
      const fresh = rows.filter((r) => {
        const k = known.get(r.replayId.toUpperCase());
        return !k || k.analyzedAt < r.analyzedAt || k.analyzer !== r.analyzer;
      });
      for (const group of chunks(fresh, 10)) report.analysis.sent += (await client.putAnalysis({ rows: group })).count;
    } else {
      for (const r of rows) report.bytes.gzip += r.data ? gzipSync(r.data).byteLength : 0;
    }

    const uploads = (sql.prepare("SELECT replay_id, ballchasing_id, how, at FROM ballchasing_uploads").all() as Record<string, unknown>[]).map((r) => ({
      replayId: String(r.replay_id),
      ballchasingId: (r.ballchasing_id as string | null) ?? null,
      how: r.how as "uploaded" | "duplicate" | "already" | "downloaded",
      at: Number(r.at),
    }));
    const checks = (sql.prepare("SELECT match_guid, found, checked_at FROM ballchasing_checks").all() as Record<string, unknown>[]).map((r) => ({ matchGuid: String(r.match_guid), found: r.found === 1, checkedAt: Number(r.checked_at) }));
    report.ballchasing = uploads.length + checks.length;
    const deleted = (sql.prepare("SELECT key FROM deleted_matches").all() as { key: string }[]).map((r) => r.key);
    report.deleted = deleted.length;
    if (client) {
      for (let i = 0; i < Math.max(Math.ceil(uploads.length / 500), Math.ceil(checks.length / 500)); i++)
        await client.putBallchasing({ uploads: uploads.slice(i * 500, i * 500 + 500), checks: checks.slice(i * 500, i * 500 + 500) });
      for (const keys of chunks(deleted, 1000)) await client.putDeleted({ keys });
    }

    report.seconds = (performance.now() - started) / 1000;
    return report;
  } finally {
    close();
  }
}

const mb = (n: number) => (n < 1_048_576 ? `${Math.round(n / 1024)} kB` : `${(n / 1_048_576).toFixed(1)} MB`);

export function describeReport(r: PushReport, dryRun: boolean): string {
  const lines = [
    dryRun
      ? `Would send ${r.sessions.total} sessions: ${mb(r.bytes.raw)} as JSON, ${mb(r.bytes.gzip)} gzipped (analyses included in the gzipped figure).`
      : `Sessions: ${r.sessions.sent} sent, ${r.sessions.unchanged} already there unchanged, ${r.sessions.notStored} left out (deleted in the app), ${r.sessions.failed.length} failed. ${mb(r.bytes.gzip)} gzipped went over the wire.`,
    ...Object.entries(r.byKind).map(([k, v]) => `  ${k}: ${v.sessions} sessions, ${mb(v.raw)} raw, ${mb(v.gzip)} gzipped (${Math.round(v.gzip / Math.max(v.sessions, 1) / 1024)} kB each)`),
    `Biggest: ${r.biggest.map((b) => `${b.kind} ${mb(b.gzip)}`).join(", ") || "none"}`,
    `Replay analyses: ${dryRun ? r.analysis.total : `${r.analysis.sent} sent of ${r.analysis.total}`}. ballchasing records: ${r.ballchasing}. Deleted-match marks: ${r.deleted}.`,
    `Took ${r.seconds.toFixed(1)} s${dryRun ? " (reading and compressing, no network)" : ""}.`,
  ];
  for (const f of r.sessions.failed.slice(0, 10)) lines.push(`  failed ${f.id}: ${f.reason}`);
  return lines.join("\n");
}
