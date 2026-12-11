import { Hono } from "hono";
import { z } from "zod";
import {
  BallchasingBody,
  DeletedBody,
  FieldEditsBody,
  ReplayAnalysisBody,
  SessionBundle,
  SYNC_SCHEMA_VERSION,
  type FieldChangesResponse,
  type FieldEditsResult,
  type ReplayAnalysisIndex,
  type SessionHashes,
  type SyncCount,
  type SyncHello,
  type SyncSaved,
} from "@rl/api-contract";
import type { Session } from "@rl/domain";
import { BodyTooLarge, readJsonBody } from "./body.ts";
import { ensureReplayTables, mountReplayRoutes, storageUsed } from "./replays.ts";
import { ensureRecordingTables, mountRecordingRoutes } from "./recordings.ts";
import type { UserData } from "./registry.ts";
import type { UserRow } from "./serverdb.ts";

/** One session with all its touches and boost pickups: megabytes unzipped, well under this. */
const SESSION_LIMITS = { compressed: 16 * 1024 * 1024, expanded: 96 * 1024 * 1024 };
const SMALL_LIMITS = { compressed: 8 * 1024 * 1024, expanded: 32 * 1024 * 1024 };

export type SyncEnv = { Variables: { user: UserRow } };

/** The table that remembers what each pushed session looked like, so an unchanged one isn't sent again. */
export function ensureSyncTables(data: UserData): void {
  ensureRecordingTables(data);
  ensureReplayTables(data);
  data.db.db.exec("CREATE TABLE IF NOT EXISTS sync_sessions (id TEXT PRIMARY KEY, hash TEXT NOT NULL, received_at INTEGER NOT NULL)");
}

/**
 * The /sync endpoints the desktop app talks to. Game data goes one way, PC to
 * service: the service's copy of a session is replaced by the one pushed. The
 * fields a person edits (notes, tags, stars...) go both ways: /edits and /changes.
 */
export function createSyncRoutes(dataFor: (userId: string) => UserData, now: () => number = Date.now): Hono<SyncEnv> {
  const app = new Hono<SyncEnv>();

  /** Reads and checks a JSON body; the error is the answer to send. */
  const parse = async <T extends z.ZodType>(req: Request, schema: T, limits = SMALL_LIMITS) => {
    let json: unknown;
    try {
      json = await readJsonBody(req, limits);
    } catch (e) {
      return { error: e instanceof BodyTooLarge ? ({ error: "too large", status: 413 } as const) : ({ error: "the body isn't valid (gzipped) JSON", status: 400 } as const) };
    }
    const r = schema.safeParse(json);
    return r.success ? { data: r.data as z.infer<T> } : { error: { error: "invalid request", status: 400 as const, details: z.flattenError(r.error) } };
  };

  app.get("/hello", (c) => {
    const user = c.get("user");
    const data = dataFor(user.id);
    return c.json({ schemaVersion: SYNC_SCHEMA_VERSION, username: user.username, sessions: data.db.countSessions(), fieldSeq: data.db.fields.lastSeq(), storage: storageUsed(data) } satisfies SyncHello);
  });

  app.get("/sessions", (c) => {
    const rows = dataFor(c.get("user").id).db.db.prepare("SELECT id, hash FROM sync_sessions").all() as { id: string; hash: string }[];
    return c.json({ items: rows } satisfies SessionHashes);
  });

  app.put("/sessions/:id", async (c) => {
    const r = await parse(c.req.raw, SessionBundle, SESSION_LIMITS);
    if (r.error) return c.json(r.error, r.error.status);
    const { schemaVersion, hash, session } = r.data;
    if (schemaVersion !== SYNC_SCHEMA_VERSION)
      return c.json({ error: `this service speaks sync schema ${SYNC_SCHEMA_VERSION}, the app sent ${schemaVersion}: update the older one`, serverSchemaVersion: SYNC_SCHEMA_VERSION }, 409);
    if (session.id !== c.req.param("id")) return c.json({ error: "the session's id doesn't match the URL" }, 400);
    const data = dataFor(c.get("user").id);
    let saved: boolean;
    try {
      saved = data.db.saveSession(session as unknown as Session);
    } catch (e) {
      return c.json({ error: `couldn't store the session: ${e instanceof Error ? e.message : String(e)}` }, 400);
    }
    if (saved) data.db.db.prepare("INSERT OR REPLACE INTO sync_sessions (id, hash, received_at) VALUES (?, ?, ?)").run(session.id, hash, now());
    data.service.invalidate(session.id, (session as { matchGuid?: string | null }).matchGuid);
    return c.json({ saved } satisfies SyncSaved);
  });

  app.get("/replay-analysis", (c) => {
    const rows = dataFor(c.get("user").id).db.db.prepare("SELECT replay_id AS replayId, analyzer, analyzed_at AS analyzedAt FROM replay_analysis").all() as ReplayAnalysisIndex["items"];
    return c.json({ items: rows } satisfies ReplayAnalysisIndex);
  });

  app.post("/replay-analysis", async (c) => {
    const r = await parse(c.req.raw, ReplayAnalysisBody);
    if (r.error) return c.json(r.error, r.error.status);
    const data = dataFor(c.get("user").id);
    const put = data.db.db.prepare("INSERT OR REPLACE INTO replay_analysis (replay_id, match_guid, analyzer, analyzed_at, error, data) VALUES (?, ?, ?, ?, ?, ?)");
    for (const row of r.data.rows) put.run(row.replayId.toUpperCase(), row.matchGuid?.toUpperCase() ?? null, row.analyzer, row.analyzedAt, row.error, row.data);
    data.service.invalidateReplayStatus();
    return c.json({ count: r.data.rows.length } satisfies SyncCount);
  });

  app.post("/ballchasing", async (c) => {
    const r = await parse(c.req.raw, BallchasingBody);
    if (r.error) return c.json(r.error, r.error.status);
    const data = dataFor(c.get("user").id);
    for (const u of r.data.uploads) data.db.recordBallchasingUpload(u.replayId, u.ballchasingId, u.how);
    for (const k of r.data.checks) data.db.recordBallchasingCheck(k.matchGuid, k.found);
    data.service.invalidateReplayStatus();
    return c.json({ count: r.data.uploads.length + r.data.checks.length } satisfies SyncCount);
  });

  app.post("/deleted", async (c) => {
    const r = await parse(c.req.raw, DeletedBody);
    if (r.error) return c.json(r.error, r.error.status);
    const data = dataFor(c.get("user").id);
    const sql = data.db.db;
    const mark = sql.prepare("INSERT OR REPLACE INTO deleted_matches (key, deleted_at) VALUES (?, ?)");
    for (const key of r.data.keys) {
      if (key.startsWith("guid:")) {
        mark.run(key, now());
        sql.prepare("DELETE FROM sessions WHERE UPPER(match_guid) = ?").run(key.slice(5).toUpperCase());
      } else if (!data.db.deleteMatch(key)) {
        // Not a match here (never pushed, or not a match): the mark still keeps it from coming back.
        mark.run(key, now());
        sql.prepare("DELETE FROM sessions WHERE id = ?").run(key);
      }
    }
    sql.exec("DELETE FROM session_tags WHERE session_id NOT IN (SELECT id FROM sessions); DELETE FROM sync_sessions WHERE id NOT IN (SELECT id FROM sessions)");
    data.service.invalidateAll();
    return c.json({ count: r.data.keys.length } satisfies SyncCount);
  });

  mountRecordingRoutes(app, dataFor, now);
  mountReplayRoutes(app, dataFor, now);

  // Notes, tags, stars and the rest of what a person edits go both ways.
  app.post("/edits", async (c) => {
    const r = await parse(c.req.raw, FieldEditsBody);
    if (r.error) return c.json(r.error, r.error.status);
    const data = dataFor(c.get("user").id);
    const result = data.db.applyRemote(r.data.changes.map((ch) => ({ key: ch.key, value: ch.value, updatedAt: ch.updatedAt, device: ch.device })));
    if (result.applied) data.service.invalidateAll();
    return c.json(result satisfies FieldEditsResult);
  });

  app.get("/changes", async (c) => {
    const since = Math.max(0, Math.floor(Number(c.req.query("since") ?? 0)) || 0);
    const limit = Math.min(1000, Math.max(1, Math.floor(Number(c.req.query("limit") ?? 500)) || 500));
    const fields = dataFor(c.get("user").id).db.fields;
    // Long poll: hold the request while nothing is new, so the desktop hears of a browser edit at once.
    const until = Date.now() + Math.min(25, Math.max(0, Number(c.req.query("wait") ?? 0) || 0)) * 1000;
    while (fields.lastSeq() <= since && Date.now() < until && !c.req.raw.signal.aborted) await new Promise((r) => setTimeout(r, 250));
    const rows = fields.since(since, limit + 1);
    const page = rows.slice(0, limit);
    return c.json({ changes: page, last: page.at(-1)?.seq ?? since, more: rows.length > limit } satisfies FieldChangesResponse);
  });

  return app;
}
