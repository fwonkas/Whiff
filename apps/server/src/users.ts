import { randomBytes, randomUUID } from "node:crypto";
import { dummyHash, hashPassword, hashToken, MIN_PASSWORD_LENGTH, newToken, verifyPassword } from "./auth.ts";
import type { ServerDb, UserRow } from "./serverdb.ts";

/** A login lasts this long, and is renewed when used in its second half. */
export const LOGIN_LIFETIME_MS = 30 * 24 * 3_600_000;

const USERNAME = /^[a-z0-9][a-z0-9._-]{0,31}$/i;

export class UserError extends Error {}

/** Accounts and logins. There is no sign-up: an admin adds users (npm run server:user -- add <name>). */
export class Users {
  constructor(
    private readonly db: ServerDb,
    private readonly now: () => number = Date.now,
  ) {}

  async add(username: string, password: string, isAdmin = false): Promise<UserRow> {
    if (!USERNAME.test(username)) throw new UserError("A username is 1 to 32 letters, digits, dots, dashes or underscores, starting with a letter or digit.");
    if (password.length < MIN_PASSWORD_LENGTH) throw new UserError(`A password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
    if (this.db.userByName(username)) throw new UserError(`There is already a user called ${username}.`);
    const user: UserRow = { id: randomUUID(), username, passwordHash: await hashPassword(password), isAdmin, disabled: false, createdAt: this.now() };
    this.db.insertUser(user);
    return user;
  }

  /**
   * The account for a name a trusted proxy vouched for, made on first sight.
   * Its password is random and never shown, so only the proxy's login opens it
   * (an admin can still set one with `passwd`). Null for a name that isn't a
   * valid username here, or for a disabled account.
   */
  async forSso(username: string, makeAdmin: boolean): Promise<UserRow | null> {
    if (!USERNAME.test(username)) return null;
    const existing = this.db.userByName(username);
    if (existing) return existing.disabled ? null : existing;
    return this.add(username, randomBytes(24).toString("base64url"), makeAdmin);
  }

  list(): UserRow[] {
    return this.db.listUsers();
  }

  find(username: string): UserRow | null {
    return this.db.userByName(username);
  }

  async setPassword(username: string, password: string): Promise<void> {
    const user = this.db.userByName(username);
    if (!user) throw new UserError(`No user called ${username}.`);
    if (password.length < MIN_PASSWORD_LENGTH) throw new UserError(`A password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
    this.db.setPasswordHash(user.id, await hashPassword(password));
  }

  /** Disabling signs the user out everywhere and keeps their data. */
  setDisabled(username: string, disabled: boolean): void {
    const user = this.db.userByName(username);
    if (!user) throw new UserError(`No user called ${username}.`);
    if (disabled && user.isAdmin && this.db.listUsers().filter((u) => u.isAdmin && !u.disabled && u.id !== user.id).length === 0) {
      throw new UserError("That is the only active admin.");
    }
    this.db.setDisabled(user.id, disabled);
  }

  /** The user for a correct name and password, else null (the same for an unknown name, a wrong password and a disabled account). */
  async authenticate(username: string, password: string): Promise<UserRow | null> {
    const user = this.db.userByName(username);
    const ok = await verifyPassword(password, user?.passwordHash ?? (await dummyHash()));
    return user && ok && !user.disabled ? user : null;
  }

  /** Starts a login; the returned token goes in the cookie. */
  startLogin(user: UserRow): { token: string; maxAgeSeconds: number } {
    const token = newToken();
    const now = this.now();
    this.db.insertLoginSession(hashToken(token), user.id, now, now + LOGIN_LIFETIME_MS);
    return { token, maxAgeSeconds: LOGIN_LIFETIME_MS / 1000 };
  }

  /** The user a cookie belongs to, renewing it in its second half. */
  userForLogin(token: string): UserRow | null {
    const hash = hashToken(token);
    const row = this.db.loginSession(hash);
    if (!row) return null;
    const now = this.now();
    if (row.expiresAt <= now) {
      this.db.deleteLoginSession(hash);
      return null;
    }
    const user = this.db.userById(row.userId);
    if (!user || user.disabled) return null;
    if (row.expiresAt - now < LOGIN_LIFETIME_MS / 2) this.db.touchLoginSession(hash, now, now + LOGIN_LIFETIME_MS);
    return user;
  }

  endLogin(token: string): void {
    this.db.deleteLoginSession(hashToken(token));
  }

  purgeExpired(): void {
    this.db.deleteExpiredLoginSessions(this.now());
  }
}
