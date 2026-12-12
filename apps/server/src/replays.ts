import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Hono } from "hono";
import { MAX_REPLAY_BYTES, REPLAY_FILE_ID, type ReplayFileList, type SyncSaved } from "@rl/api-contract";
import { readReplayHeader, replaySummary } from "@rl/collector";
import type { UserData } from "./registry.ts";
import type { SyncEnv } from "./sync.ts";

export function ensureReplayTables(data: UserData): void {
  data.db.db.exec("CREATE TABLE IF NOT EXISTS sync_replays (replay_id TEXT PRIMARY KEY, size INTEGER NOT NULL, sha256 TEXT NOT NULL, received_at INTEGER NOT NULL, match_guid TEXT)");
  if (!(data.db.db.prepare("PRAGMA table_info(sync_replays)").all() as { name: string }[]).some((c) => c.name === "match_guid")) data.db.db.exec("ALTER TABLE sync_replays ADD COLUMN match_guid TEXT");
}

export const replayDir = (data: UserData) => join(data.dir, "replays");

interface Row {
  replay_id: string;
  size: number;
  sha256: string;
  match_guid?: string | null;
}

/**
 * Stores a replay file the desktop app (or a ballchasing download) provides:
 * checks it is a replay, records its checksum and tells the dashboard, whose
 * replay status then reads "saved" for the match because the file is in the
 * folder the service lists. Returns false when the id is taken by a different file.
 */
export async function storeReplay(data: UserData, replayId: string, body: ReadableStream | Uint8Array, expectSha: string | null, now: () => number): Promise<{ ok: true; saved: boolean } | { ok: false; status: 400 | 409 | 413; error: string }> {
  const have = data.db.db.prepare("SELECT replay_id, size, sha256 FROM sync_replays WHERE replay_id = ?").get(replayId) as Row | undefined;
  if (have && expectSha && have.sha256 === expectSha) return { ok: true, saved: false };
  if (have) return { ok: false, status: 409, error: "the service already has a different file with this replay id" };
  const dir = replayDir(data);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${replayId}.${randomBytes(6).toString("hex")}.tmp`);
  const hash = createHash("sha256");
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      if (size > MAX_REPLAY_BYTES) return done(new RangeError("too large"));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  const drop = () => {
    try {
      unlinkSync(tmp);
    } catch {
      // already gone
    }
  };
  try {
    const source = body instanceof Uint8Array ? Readable.from([Buffer.from(body)]) : Readable.fromWeb(body as import("node:stream/web").ReadableStream);
    await pipeline(source, counter, createWriteStream(tmp));
  } catch (e) {
    drop();
    return e instanceof RangeError ? { ok: false, status: 413, error: "too large" } : { ok: false, status: 400, error: "the upload broke off" };
  }
  const sha = hash.digest("hex");
  if (expectSha && sha !== expectSha) {
    drop();
    return { ok: false, status: 400, error: "the checksum doesn't match" };
  }
  let guid: string | null = null;
  try {
    if (size === 0) throw new Error("empty");
    guid = replaySummary(readReplayHeader(tmp)).matchGuid;
  } catch {
    drop();
    return { ok: false, status: 400, error: "not a Rocket League replay" };
  }
  renameSync(tmp, join(dir, `${replayId}.replay`));
  data.db.db.prepare("INSERT OR REPLACE INTO sync_replays (replay_id, size, sha256, received_at, match_guid) VALUES (?, ?, ?, ?, ?)").run(replayId, size, sha, now(), guid);
  data.service.invalidateReplayStatus();
  return { ok: true, saved: true };
}

/** Records a replay file that is already in the folder (the service downloaded it from ballchasing) so its checksum can be compared with the PC's. */
export function adoptReplay(data: UserData, replayId: string, now: () => number): void {
  const bytes = readFileSync(join(replayDir(data), `${replayId}.replay`));
  const sha = createHash("sha256").update(bytes).digest("hex");
  data.db.db.prepare("INSERT OR IGNORE INTO sync_replays (replay_id, size, sha256, received_at, match_guid) VALUES (?, ?, ?, ?, ?)").run(replayId, bytes.length, sha, now(), replaySummary(readReplayHeader(join(replayDir(data), `${replayId}.replay`))).matchGuid);
  data.service.invalidateReplayStatus();
}

/** Removes a replay from the service (the user unticked "Keep replay on server"). Returns whether there was one. */
export function removeReplay(data: UserData, replayId: string): boolean {
  const had = data.db.db.prepare("DELETE FROM sync_replays WHERE replay_id = ?").run(replayId).changes > 0;
  try {
    unlinkSync(join(replayDir(data), `${replayId}.replay`));
  } catch {
    // not there
  }
  if (had) data.service.invalidateReplayStatus();
  return had;
}

/** Bytes used by this user's recordings and replays, from what is on disk. */
export function storageUsed(data: UserData): { recordingsBytes: number; replaysBytes: number } {
  const total = (dir: string) => {
    let n = 0;
    try {
      for (const name of readdirSync(dir)) n += statSync(join(dir, name)).size;
    } catch {
      // none yet
    }
    return n;
  };
  return { recordingsBytes: total(join(data.dir, "recordings")), replaysBytes: total(replayDir(data)) };
}

/** A stored replay file as a response (with its checksum), or null when this user doesn't have it. */
export function replayFileResponse(data: UserData, id: string): Response | null {
  const row = data.db.db.prepare("SELECT size, sha256 FROM sync_replays WHERE replay_id = ?").get(id) as { size: number; sha256: string } | undefined;
  if (!row) return null;
  let stream: ReturnType<typeof createReadStream>;
  try {
    statSync(join(replayDir(data), `${id}.replay`));
    stream = createReadStream(join(replayDir(data), `${id}.replay`));
  } catch {
    return null;
  }
  return new Response(Readable.toWeb(stream) as ReadableStream, { headers: { "content-type": "application/octet-stream", "content-length": String(row.size), "x-whiff-sha256": row.sha256, "x-whiff-replay-id": id, "cache-control": "no-store" } });
}

export function mountReplayRoutes(app: Hono<SyncEnv>, dataFor: (userId: string) => UserData, now: () => number): void {
  app.get("/replays", (c) => {
    const data = dataFor(c.get("user").id);
    const rows = data.db.db.prepare("SELECT replay_id, size, sha256, match_guid FROM sync_replays ORDER BY replay_id").all() as unknown as Row[];
    // Files stored before the match was recorded get it now, from the file's header.
    for (const r of rows) {
      if (r.match_guid) continue;
      try {
        r.match_guid = replaySummary(readReplayHeader(join(replayDir(data), `${r.replay_id}.replay`))).matchGuid;
        if (r.match_guid) data.db.db.prepare("UPDATE sync_replays SET match_guid = ? WHERE replay_id = ?").run(r.match_guid, r.replay_id);
      } catch {
        // the file is gone or unreadable: listed without a match
      }
    }
    return c.json({ replays: rows.map((r) => ({ replayId: r.replay_id, size: r.size, sha256: r.sha256, matchGuid: r.match_guid ?? null })) } satisfies ReplayFileList);
  });

  app.get("/replays/:id", (c) => {
    const id = c.req.param("id").toUpperCase();
    if (!REPLAY_FILE_ID.test(id)) return c.json({ error: "not a replay id" }, 400);
    return replayFileResponse(dataFor(c.get("user").id), id) ?? c.json({ error: "no such replay" }, 404);
  });

  app.put("/replays/:id", async (c) => {
    const id = c.req.param("id").toUpperCase();
    if (!REPLAY_FILE_ID.test(id)) return c.json({ error: "not a replay id" }, 400);
    const sha = (c.req.header("x-whiff-sha256") ?? "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha)) return c.json({ error: "x-whiff-sha256 is required" }, 400);
    if (Number(c.req.header("content-length") ?? 0) > MAX_REPLAY_BYTES) return c.json({ error: "too large" }, 413);
    if (!c.req.raw.body) return c.json({ error: "empty body" }, 400);
    const r = await storeReplay(dataFor(c.get("user").id), id, c.req.raw.body, sha, now);
    return r.ok ? c.json({ saved: r.saved } satisfies SyncSaved) : c.json({ error: r.error }, r.status);
  });
}
