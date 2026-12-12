import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface UserRow {
  id: string;
  username: string;
  passwordHash: string;
  isAdmin: boolean;
  disabled: boolean;
  createdAt: number;
}

export interface DeviceRow {
  id: string;
  userId: string;
  name: string;
  scope: "sync" | "api";
  tokenHash: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface LoginSessionRow {
  userId: string;
  expiresAt: number;
}

/** Each entry runs once, in order, and bumps PRAGMA user_version. Add new ones at the end; never edit one. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE login_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX login_sessions_user ON login_sessions(user_id);
  `,
  `
  CREATE TABLE device_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('sync', 'api')),
    token_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER
  );
  CREATE INDEX device_tokens_user ON device_tokens(user_id);
  `,
  `
  CREATE TABLE shares (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    session_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    revoked_at INTEGER
  );
  CREATE INDEX shares_user ON shares(user_id, session_id);
  `,
  `
  ALTER TABLE shares ADD COLUMN allow_replay INTEGER NOT NULL DEFAULT 0;
  `,
];

/** The server's own database: accounts and login sessions. Game data is in each user's own database. */
export class ServerDb {
  readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version > MIGRATIONS.length) throw new Error(`server.db is from a newer Whiff service (schema ${version}, this one knows ${MIGRATIONS.length})`);
    for (let i = version; i < MIGRATIONS.length; i++) {
      this.db.exec("BEGIN");
      try {
        this.db.exec(MIGRATIONS[i]!);
        this.db.exec(`PRAGMA user_version = ${i + 1}`);
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    }
  }

  close(): void {
    this.db.close();
  }

  private toUser(r: Record<string, unknown>): UserRow {
    return {
      id: String(r.id),
      username: String(r.username),
      passwordHash: String(r.password_hash),
      isAdmin: r.is_admin === 1,
      disabled: r.disabled === 1,
      createdAt: Number(r.created_at),
    };
  }

  countUsers(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  }

  listUsers(): UserRow[] {
    return this.db.prepare("SELECT * FROM users ORDER BY created_at, username").all().map((r) => this.toUser(r));
  }

  userById(id: string): UserRow | null {
    const r = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id);
    return r ? this.toUser(r) : null;
  }

  userByName(username: string): UserRow | null {
    const r = this.db.prepare("SELECT * FROM users WHERE username = ?").get(username);
    return r ? this.toUser(r) : null;
  }

  insertUser(u: UserRow): void {
    this.db
      .prepare("INSERT INTO users (id, username, password_hash, is_admin, disabled, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(u.id, u.username, u.passwordHash, u.isAdmin ? 1 : 0, u.disabled ? 1 : 0, u.createdAt);
  }

  setPasswordHash(id: string, hash: string): void {
    this.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, id);
    this.deleteLoginSessionsOf(id);
  }

  /** Disabling signs the user out everywhere. Their data stays. */
  setDisabled(id: string, disabled: boolean): void {
    this.db.prepare("UPDATE users SET disabled = ? WHERE id = ?").run(disabled ? 1 : 0, id);
    if (disabled) this.deleteLoginSessionsOf(id);
  }

  insertLoginSession(tokenHash: string, userId: string, now: number, expiresAt: number): void {
    this.db.prepare("INSERT INTO login_sessions (token_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(tokenHash, userId, now, now, expiresAt);
  }

  loginSession(tokenHash: string): LoginSessionRow | null {
    const r = this.db.prepare("SELECT user_id, expires_at FROM login_sessions WHERE token_hash = ?").get(tokenHash) as { user_id: string; expires_at: number } | undefined;
    return r ? { userId: r.user_id, expiresAt: r.expires_at } : null;
  }

  touchLoginSession(tokenHash: string, now: number, expiresAt: number): void {
    this.db.prepare("UPDATE login_sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?").run(now, expiresAt, tokenHash);
  }

  deleteLoginSession(tokenHash: string): void {
    this.db.prepare("DELETE FROM login_sessions WHERE token_hash = ?").run(tokenHash);
  }

  deleteLoginSessionsOf(userId: string): void {
    this.db.prepare("DELETE FROM login_sessions WHERE user_id = ?").run(userId);
  }

  deleteExpiredLoginSessions(now: number): void {
    this.db.prepare("DELETE FROM login_sessions WHERE expires_at <= ?").run(now);
  }

  private toDevice(r: Record<string, unknown>): DeviceRow {
    return {
      id: String(r.id),
      userId: String(r.user_id),
      name: String(r.name),
      scope: r.scope as "sync" | "api",
      tokenHash: String(r.token_hash),
      prefix: String(r.prefix),
      createdAt: Number(r.created_at),
      lastUsedAt: r.last_used_at === null ? null : Number(r.last_used_at),
      revokedAt: r.revoked_at === null ? null : Number(r.revoked_at),
    };
  }

  insertDevice(d: DeviceRow): void {
    this.db
      .prepare("INSERT INTO device_tokens (id, user_id, name, scope, token_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(d.id, d.userId, d.name, d.scope, d.tokenHash, d.prefix, d.createdAt);
  }

  /** A user's tokens that still work, oldest first. */
  activeDevices(userId: string): DeviceRow[] {
    return this.db.prepare("SELECT * FROM device_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at").all(userId).map((r) => this.toDevice(r));
  }

  deviceByTokenHash(tokenHash: string): DeviceRow | null {
    const r = this.db.prepare("SELECT * FROM device_tokens WHERE token_hash = ? AND revoked_at IS NULL").get(tokenHash);
    return r ? this.toDevice(r) : null;
  }

  /** False when the user has no such active token. */
  revokeDevice(userId: string, id: string, now: number): boolean {
    return this.db.prepare("UPDATE device_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL").run(now, id, userId).changes > 0;
  }

  touchDevice(id: string, now: number): void {
    this.db.prepare("UPDATE device_tokens SET last_used_at = ? WHERE id = ?").run(now, id);
  }
}
