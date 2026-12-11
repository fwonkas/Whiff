import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Hono } from "hono";
import { MAX_RECORDING_BYTES, RECORDING_NAME, type RecordingList, type SyncSaved } from "@rl/api-contract";
import type { UserData } from "./registry.ts";
import type { SyncEnv } from "./sync.ts";

export function ensureRecordingTables(data: UserData): void {
  data.db.db.exec("CREATE TABLE IF NOT EXISTS sync_recordings (name TEXT PRIMARY KEY, size INTEGER NOT NULL, sha256 TEXT NOT NULL, received_at INTEGER NOT NULL)");
}

interface Row {
  name: string;
  size: number;
  sha256: string;
}

/**
 * A backup of the desktop app's raw recordings: finished `.ndjson.gz` files,
 * kept exactly as sent under `<user dir>/recordings/`. The PC keeps its own
 * copies; nothing here ever deletes or replaces a recording.
 */
export function mountRecordingRoutes(app: Hono<SyncEnv>, dataFor: (userId: string) => UserData, now: () => number): void {
  const find = (data: UserData, name: string) => data.db.db.prepare("SELECT name, size, sha256 FROM sync_recordings WHERE name = ?").get(name) as Row | undefined;

  app.get("/recordings", (c) => {
    const rows = dataFor(c.get("user").id).db.db.prepare("SELECT name, size, sha256 FROM sync_recordings ORDER BY name").all() as unknown as Row[];
    return c.json({ recordings: rows } satisfies RecordingList);
  });

  app.put("/recordings/:name", async (c) => {
    const name = c.req.param("name");
    if (!RECORDING_NAME.test(name)) return c.json({ error: "not a recording's name" }, 400);
    const want = (c.req.header("x-whiff-sha256") ?? "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(want)) return c.json({ error: "x-whiff-sha256 is required" }, 400);
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > MAX_RECORDING_BYTES) return c.json({ error: "too large" }, 413);
    const data = dataFor(c.get("user").id);
    const have = find(data, name);
    if (have) {
      if (have.sha256 === want) return c.json({ saved: false } satisfies SyncSaved);
      return c.json({ error: "the service already has a different recording with this name" }, 409);
    }
    if (!c.req.raw.body) return c.json({ error: "empty body" }, 400);

    const dir = join(data.dir, "recordings");
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `${name}.${randomBytes(6).toString("hex")}.tmp`);
    const hash = createHash("sha256");
    let size = 0;
    let head: Buffer | null = null;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length;
        if (!head) head = chunk;
        if (size > MAX_RECORDING_BYTES) return done(new RangeError("too large"));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(c.req.raw.body as import("node:stream/web").ReadableStream), counter, createWriteStream(tmp));
    } catch (e) {
      try {
        unlinkSync(tmp);
      } catch {
        // already gone
      }
      return e instanceof RangeError ? c.json({ error: "too large" }, 413) : c.json({ error: "the upload broke off" }, 400);
    }
    const first = head as Buffer | null;
    if (size === 0 || !first || first[0] !== 0x1f || first[1] !== 0x8b || hash.digest("hex") !== want) {
      unlinkSync(tmp);
      return c.json({ error: size === 0 ? "empty body" : "not a gzip file with that checksum" }, 400);
    }
    renameSync(tmp, join(dir, name));
    data.db.db.prepare("INSERT OR IGNORE INTO sync_recordings (name, size, sha256, received_at) VALUES (?, ?, ?, ?)").run(name, size, want, now());
    return c.json({ saved: true } satisfies SyncSaved);
  });

  app.get("/recordings/:name", (c) => {
    const name = c.req.param("name");
    if (!RECORDING_NAME.test(name)) return c.json({ error: "not a recording's name" }, 400);
    const data = dataFor(c.get("user").id);
    const row = find(data, name);
    if (!row) return c.json({ error: "not found" }, 404);
    const path = join(data.dir, "recordings", name);
    try {
      if (statSync(path).size !== row.size) throw new Error("size");
    } catch {
      return c.json({ error: "the file is missing on the service" }, 410);
    }
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
      headers: { "content-type": "application/gzip", "content-length": String(row.size), "x-whiff-sha256": row.sha256 },
    });
  });
}
