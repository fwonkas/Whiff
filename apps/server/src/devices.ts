import { randomUUID } from "node:crypto";
import type { CreatedDevice, DeviceInfo, DeviceScope } from "@rl/api-contract";
import { hashToken, newToken } from "./auth.ts";
import type { DeviceRow, ServerDb, UserRow } from "./serverdb.ts";
import { UserError } from "./users.ts";

export const TOKEN_PREFIX = "whiff_";
export const MAX_DEVICES_PER_USER = 20;
/** A token's last use is written at most this often. */
const TOUCH_EVERY_MS = 60_000;

const info = (d: DeviceRow): DeviceInfo => ({ id: d.id, name: d.name, scope: d.scope, prefix: d.prefix, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt });

/**
 * Tokens for the desktop and iOS apps. A token is random, shown once and
 * stored only as a hash; it can be revoked at any time, and stops working
 * when its user is disabled.
 */
export class Devices {
  constructor(
    private readonly db: ServerDb,
    private readonly now: () => number = Date.now,
  ) {}

  create(userId: string, name: string, scope: DeviceScope): CreatedDevice {
    if (this.db.activeDevices(userId).length >= MAX_DEVICES_PER_USER) throw new UserError(`At most ${MAX_DEVICES_PER_USER} tokens at a time. Revoke one you don't use.`);
    const token = TOKEN_PREFIX + newToken();
    const row: DeviceRow = {
      id: randomUUID(),
      userId,
      name,
      scope,
      tokenHash: hashToken(token),
      prefix: token.slice(0, TOKEN_PREFIX.length + 4),
      createdAt: this.now(),
      lastUsedAt: null,
      revokedAt: null,
    };
    this.db.insertDevice(row);
    return { ...info(row), token };
  }

  list(userId: string): DeviceInfo[] {
    return this.db.activeDevices(userId).map(info);
  }

  revoke(userId: string, id: string): boolean {
    return this.db.revokeDevice(userId, id, this.now());
  }

  /** The user and scope a token stands for, or null (unknown, revoked, or its user is disabled). */
  authenticate(token: string): { user: UserRow; device: DeviceRow } | null {
    if (!token.startsWith(TOKEN_PREFIX)) return null;
    const device = this.db.deviceByTokenHash(hashToken(token));
    if (!device) return null;
    const user = this.db.userById(device.userId);
    if (!user || user.disabled) return null;
    const now = this.now();
    if (device.lastUsedAt === null || now - device.lastUsedAt > TOUCH_EVERY_MS) this.db.touchDevice(device.id, now);
    return { user, device };
  }
}
