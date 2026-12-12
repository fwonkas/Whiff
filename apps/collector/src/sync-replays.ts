import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_REPLAY_BYTES, type SyncClient } from "@rl/api-contract";
import type { StatsDb } from "./db.ts";
import type { SavedReplay } from "./replay-files.ts";

export interface ReplayUploadReport {
  sent: number;
  /** Already on the service with the same size. */
  unchanged: number;
  failed: { replayId: string; reason: string }[];
}

export interface ReplayUploadOptions {
  db: StatsDb;
  client: SyncClient;
  /** The replays in the game's folders. */
  saved: readonly SavedReplay[];
  /** The switch: send every saved replay nobody has decided about. */
  all: boolean;
  log?: (message: string) => void;
  progress?: (done: number, total: number) => void;
  cancelled?: () => boolean;
}

/**
 * Whether a saved replay goes to the service: yes when its match was marked
 * "keep" (even with the switch off), no when it was marked not to, and
 * otherwise whatever the switch says.
 */
export function wantedOnService(db: StatsDb, r: Pick<SavedReplay, "matchGuid">, all: boolean): boolean {
  const keep = r.matchGuid ? db.keepOnService(r.matchGuid) : undefined;
  return keep ?? all;
}

/**
 * Refreshes what the service holds (kept in the database, so the dashboard
 * and the cleanup know which replays are backed up there) and sends the saved
 * replays it should have and doesn't, one at a time.
 */
export async function syncReplays(o: ReplayUploadOptions): Promise<ReplayUploadReport> {
  const report: ReplayUploadReport = { sent: 0, unchanged: 0, failed: [] };
  const there = new Map((await o.client.replays()).replays.map((r) => [r.replayId, r]));
  o.db.setServiceReplays([...there.values()]);
  const todo: SavedReplay[] = [];
  for (const r of o.saved) {
    if (!wantedOnService(o.db, r, o.all)) continue;
    const theirs = there.get(r.replayId);
    if (theirs && theirs.size === statSync(r.path).size) report.unchanged++;
    else if (!theirs) todo.push(r);
  }
  let done = 0;
  o.progress?.(0, todo.length);
  for (const r of todo) {
    if (o.cancelled?.()) break;
    try {
      if (statSync(r.path).size > MAX_REPLAY_BYTES) throw new Error("larger than the service accepts");
      const bytes = new Uint8Array(readFileSync(r.path));
      await o.client.putReplay(r.replayId, bytes, createHash("sha256").update(bytes).digest("hex"));
      report.sent++;
      // Counts as backed up only after the next refresh shows the service's own checksum; until then the size is all that is known.
      o.db.setServiceReplays([...there.values(), { replayId: r.replayId, size: bytes.length, sha256: null, matchGuid: r.matchGuid }]);
      there.set(r.replayId, { replayId: r.replayId, size: bytes.length, sha256: "" });
    } catch (e) {
      report.failed.push({ replayId: r.replayId, reason: e instanceof Error ? e.message : String(e) });
      if (/fetch failed|ECONN|ENOTFOUND|401|403/.test(String(e))) break;
    }
    o.progress?.(++done, todo.length);
  }
  return report;
}

const hashCache = new Map<string, { size: number; mtime: number; sha256: string }>();

/**
 * Whether the service confirmed a copy identical to this local replay file:
 * the checksum the service computed at the last sync equals this file's. A
 * copy removed from the service (unticked in the browser) is gone from that
 * list at the next sync, so it is never counted. The cleanup (TODO 59) asks
 * this at run time, right after a sync.
 */
export function backedUpOnService(db: StatsDb, replayId: string, path: string): boolean {
  const theirs = db.serviceReplayFile(replayId);
  if (!theirs?.sha256) return false;
  const st = statSync(path);
  if (st.size !== theirs.size) return false;
  const cached = hashCache.get(path);
  let sha = cached && cached.size === st.size && cached.mtime === st.mtimeMs ? cached.sha256 : null;
  if (!sha) {
    sha = createHash("sha256").update(readFileSync(path)).digest("hex");
    hashCache.set(path, { size: st.size, mtime: st.mtimeMs, sha256: sha });
  }
  return sha === theirs.sha256;
}

export interface ReplayRestoreOptions {
  /** Where the game's replays are. */
  dir: string;
  client: SyncClient;
  /** Only these replay ids (a match's own file), else every replay the service holds. */
  only?: readonly string[];
  log?: (message: string) => void;
  progress?: (done: number, total: number) => void;
  cancelled?: () => boolean;
}

export interface ReplayRestoreReport {
  restored: string[];
  /** Already in the folder. */
  unchanged: number;
  failed: { replayId: string; reason: string }[];
}

/**
 * Brings replays back from the service into the game's replays folder: the
 * ones it holds that the folder lacks. A file already there is never replaced
 * (the game's own file stays), and a download whose checksum doesn't match
 * what the service stored is thrown away.
 */
export async function restoreReplays(o: ReplayRestoreOptions): Promise<ReplayRestoreReport> {
  const report: ReplayRestoreReport = { restored: [], unchanged: 0, failed: [] };
  mkdirSync(o.dir, { recursive: true });
  const wanted = o.only ? new Set(o.only.map((i) => i.toUpperCase())) : null;
  const todo = [];
  for (const r of (await o.client.replays()).replays) {
    if (wanted && !wanted.has(r.replayId.toUpperCase())) continue;
    if (existsSync(join(o.dir, `${r.replayId}.replay`))) report.unchanged++;
    else todo.push(r);
  }
  let done = 0;
  o.progress?.(0, todo.length);
  for (const r of todo) {
    if (o.cancelled?.()) break;
    const tmp = join(o.dir, `${r.replayId}.replay.tmp`);
    try {
      const { bytes, sha256: stored } = await o.client.getReplay(r.replayId);
      const actual = createHash("sha256").update(bytes).digest("hex");
      if (actual !== r.sha256 || (stored && actual !== stored)) throw new Error("the download didn't match its checksum");
      writeFileSync(tmp, bytes);
      renameSync(tmp, join(o.dir, `${r.replayId}.replay`));
      report.restored.push(r.replayId);
    } catch (e) {
      try {
        unlinkSync(tmp);
      } catch {
        // none made
      }
      report.failed.push({ replayId: r.replayId, reason: e instanceof Error ? e.message : String(e) });
    }
    o.progress?.(++done, todo.length);
  }
  return report;
}
