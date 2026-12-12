import type { DatabaseSync } from "node:sqlite";

/**
 * Versions for the fields a person edits (notes, tags, stars and so on), so
 * the desktop app and a Whiff service can merge edits made on either side.
 *
 * Every field has a key ("session:<id>:note") and one current version: its
 * value, when it was edited and by which device. The latest edit wins; a tie
 * goes to the larger device id, so both sides pick the same one. The version
 * that lost, or was replaced, is kept in a short history (field_history).
 *
 * Three more tables serve the two ways a version travels:
 *  - field_outbox: keys edited here and not yet sent (the desktop pushes these);
 *  - field_log: each key's latest change with a sequence number (the service
 *    hands these out, "everything after seq N");
 *  - sync_state: small values for the sync agent (device id, cursors).
 */
export const FIELDS_SCHEMA = `
CREATE TABLE IF NOT EXISTS field_versions (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  device TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS field_outbox (key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS field_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  device TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS field_log_key ON field_log(key);
CREATE TABLE IF NOT EXISTS field_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  device TEXT NOT NULL,
  kept_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS field_history_key ON field_history(key);
CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- The replay files the service held at the last sync (desktop side): which replays are backed up there.
CREATE TABLE IF NOT EXISTS service_replays (replay_id TEXT PRIMARY KEY, size INTEGER NOT NULL, sha256 TEXT, match_guid TEXT);
`;

export interface FieldChange {
  key: string;
  /** JSON-able: a string, boolean, string list or object; null is "cleared". */
  value: unknown;
  /** Milliseconds since the epoch. */
  updatedAt: number;
  device: string;
}

export interface LoggedFieldChange extends FieldChange {
  seq: number;
}

/** Older values of a key kept, newest first, at most this many. */
export const HISTORY_PER_KEY = 10;

/** True when `a` is the later edit. */
export function isNewer(a: Pick<FieldChange, "updatedAt" | "device">, b: Pick<FieldChange, "updatedAt" | "device">): boolean {
  return a.updatedAt > b.updatedAt || (a.updatedAt === b.updatedAt && a.device > b.device);
}

interface Row {
  key: string;
  value: string;
  updated_at: number;
  device: string;
}

const toChange = (r: Row): FieldChange => ({ key: r.key, value: JSON.parse(r.value), updatedAt: r.updated_at, device: r.device });

export class FieldVersions {
  /** Who edits here: "pc-1f3a…" on the desktop, "web" on the service. */
  device = "local";

  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number = Date.now,
  ) {}

  current(key: string): FieldChange | null {
    const r = this.db.prepare("SELECT key, value, updated_at, device FROM field_versions WHERE key = ?").get(key) as Row | undefined;
    return r ? toChange(r) : null;
  }

  /**
   * An edit made here. Null when the field already has this value. Otherwise
   * the new version, queued to be sent and logged for anyone pulling.
   */
  edit(key: string, value: unknown): FieldChange | null {
    const cur = this.current(key);
    if (cur && same(cur.value, value)) return null;
    const change: FieldChange = { key, value: value ?? null, updatedAt: Math.max(this.now(), (cur?.updatedAt ?? 0) + 1), device: this.device };
    if (cur) this.keep(cur);
    this.store(change);
    this.db.prepare("INSERT OR IGNORE INTO field_outbox (key) VALUES (?)").run(key);
    return change;
  }

  /**
   * A version that came from the other side. "applied": it is the latest, the
   * caller must now write its value; "kept": ours is later (the incoming one
   * goes to the history); "same": nothing to do.
   */
  receive(change: FieldChange): "applied" | "kept" | "same" {
    const cur = this.current(change.key);
    if (cur && cur.updatedAt === change.updatedAt && cur.device === change.device) return "same";
    if (cur && isNewer(cur, change)) {
      if (!same(cur.value, change.value)) this.keep(change);
      return "kept";
    }
    if (cur && !same(cur.value, change.value)) this.keep(cur);
    this.store(change);
    // An unsent edit of ours lost to this one.
    this.db.prepare("DELETE FROM field_outbox WHERE key = ?").run(change.key);
    return "applied";
  }

  /** Versions to send: edited here since they were last sent. */
  pending(limit = 500): FieldChange[] {
    return (
      this.db
        .prepare("SELECT v.key, v.value, v.updated_at, v.device FROM field_outbox o JOIN field_versions v ON v.key = o.key ORDER BY v.updated_at LIMIT ?")
        .all(limit) as unknown as Row[]
    ).map(toChange);
  }

  /** The service has these. A field edited again since stays queued. */
  markSent(changes: readonly FieldChange[]): void {
    const del = this.db.prepare("DELETE FROM field_outbox WHERE key = ? AND EXISTS (SELECT 1 FROM field_versions WHERE key = ? AND updated_at = ? AND device = ?)");
    for (const c of changes) del.run(c.key, c.key, c.updatedAt, c.device);
  }

  /**
   * Gives fields that were never versioned (data from before sync existed) a
   * version older than any real edit, queued to be sent. Returns how many.
   */
  seed(fields: Iterable<{ key: string; value: unknown }>): number {
    const has = this.db.prepare("SELECT 1 FROM field_versions WHERE key = ?");
    const add = this.db.prepare("INSERT INTO field_versions (key, value, updated_at, device) VALUES (?, ?, 1, ?)");
    const queue = this.db.prepare("INSERT OR IGNORE INTO field_outbox (key) VALUES (?)");
    let n = 0;
    this.db.exec("BEGIN");
    try {
      for (const f of fields) {
        if (has.get(f.key)) continue;
        add.run(f.key, JSON.stringify(f.value ?? null), this.device);
        queue.run(f.key);
        n++;
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return n;
  }

  /** The logged changes after `seq`, oldest first. */
  since(seq: number, limit = 500): LoggedFieldChange[] {
    return (this.db.prepare("SELECT seq, key, value, updated_at, device FROM field_log WHERE seq > ? ORDER BY seq LIMIT ?").all(seq, limit) as unknown as (Row & { seq: number })[]).map(
      (r) => ({ seq: r.seq, ...toChange(r) }),
    );
  }

  lastSeq(): number {
    return (this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM field_log").get() as { n: number }).n;
  }

  /** Values that were replaced or lost for a key, newest first. */
  history(key: string): (FieldChange & { keptAt: number })[] {
    return (this.db.prepare("SELECT key, value, updated_at, device, kept_at FROM field_history WHERE key = ? ORDER BY id DESC").all(key) as unknown as (Row & { kept_at: number })[]).map((r) => ({
      ...toChange(r),
      keptAt: r.kept_at,
    }));
  }

  state(key: string): string | null {
    return (this.db.prepare("SELECT value FROM sync_state WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  }

  setState(key: string, value: string): void {
    this.db.prepare("INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  private store(c: FieldChange): void {
    const value = JSON.stringify(c.value ?? null);
    this.db
      .prepare("INSERT INTO field_versions (key, value, updated_at, device) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, device = excluded.device")
      .run(c.key, value, c.updatedAt, c.device);
    // Only a key's latest change matters to someone catching up.
    this.db.prepare("DELETE FROM field_log WHERE key = ?").run(c.key);
    this.db.prepare("INSERT INTO field_log (key, value, updated_at, device) VALUES (?, ?, ?, ?)").run(c.key, value, c.updatedAt, c.device);
  }

  /** Puts a version in the history (true/false switches aren't worth keeping). */
  private keep(c: FieldChange): void {
    if (typeof c.value === "boolean" || c.value === null) return;
    this.db.prepare("INSERT INTO field_history (key, value, updated_at, device, kept_at) VALUES (?, ?, ?, ?, ?)").run(c.key, JSON.stringify(c.value), c.updatedAt, c.device, this.now());
    this.db
      .prepare("DELETE FROM field_history WHERE key = ? AND id NOT IN (SELECT id FROM field_history WHERE key = ? ORDER BY id DESC LIMIT ?)")
      .run(c.key, c.key, HISTORY_PER_KEY);
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
