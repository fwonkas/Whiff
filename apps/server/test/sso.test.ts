import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServerApp, type ServerApp } from "../src/app.ts";
import type { ServerConfig } from "../src/config.ts";
import { Devices } from "../src/devices.ts";
import { UserRegistry } from "../src/registry.ts";
import { ServerDb } from "../src/serverdb.ts";
import { Users } from "../src/users.ts";

const BASE = "http://svc.test";
let dir: string;
let registry: UserRegistry;
let users: Users;

const start = (ssoHeader: string | null): ServerApp => {
  const config: ServerConfig = { dataDir: join(dir, "data"), port: 0, host: "127.0.0.1", webRoot: join(dir, "none"), storageDir: null, trustProxy: true, ssoHeader, ssoAdmin: "joe" };
  const sdb = new ServerDb(":memory:");
  users = new Users(sdb);
  registry = new UserRegistry(config.dataDir);
  return createServerApp({ config, users, devices: new Devices(sdb), registry });
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "whiff-sso-"));
});
afterEach(() => {
  registry.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("health", () => {
  it("answers without signing in and says nothing about data", async () => {
    const s = start(null);
    const r = await s.app.request(`${BASE}/healthz`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
  });
});

describe("single sign-on behind a login proxy", () => {
  it("is off unless configured: no /sso, no sso hint", async () => {
    const s = start(null);
    expect((await s.app.request(`${BASE}/sso`, { headers: { "remote-user": "joe" } })).status).not.toBe(302);
    const me = await s.app.request(`${BASE}/api/auth/me`);
    expect(me.status).toBe(401);
    expect(await me.json()).toEqual({ error: "not signed in" });
  });

  it("signs in the named account, makes it on first sight, and makes only the configured one an admin", async () => {
    const s = start("Remote-User");
    expect(await (await s.app.request(`${BASE}/api/auth/me`)).json()).toMatchObject({ sso: true });
    const r = await s.app.request(`${BASE}/sso`, { headers: { "remote-user": "joe" } });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/");
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]!;
    const me = (await (await s.app.request(`${BASE}/api/auth/me`, { headers: { cookie } })).json()) as { user: { username: string; isAdmin: boolean } };
    expect(me.user).toMatchObject({ username: "joe", isAdmin: true });
    const second = await s.app.request(`${BASE}/sso`, { headers: { "remote-user": "sam" } });
    const c2 = (second.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(((await (await s.app.request(`${BASE}/api/auth/me`, { headers: { cookie: c2 } })).json()) as { user: { isAdmin: boolean } }).user.isAdmin).toBe(false);
    expect(users.list().map((u) => u.username).sort()).toEqual(["joe", "sam"]);
  });

  it("refuses with no header, a bad name, a disabled account, or a connection from elsewhere", async () => {
    const s = start("Remote-User");
    expect((await s.app.request(`${BASE}/sso`)).status).toBe(403);
    expect((await s.app.request(`${BASE}/sso`, { headers: { "remote-user": "a b/../x" } })).status).toBe(403);
    await s.app.request(`${BASE}/sso`, { headers: { "remote-user": "joe" } });
    await users.add("other", "correct horse battery", true);
    users.setDisabled("joe", true);
    expect((await s.app.request(`${BASE}/sso`, { headers: { "remote-user": "joe" } })).status).toBe(403);
    // Not from this machine: as if someone reached the app without the proxy.
    const remote = await s.app.request(`${BASE}/sso`, { headers: { "remote-user": "joe" } }, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
    expect(remote.status).toBe(404);
  });

  it("gives the made account no password anyone could guess", async () => {
    const s = start("Remote-User");
    await s.app.request(`${BASE}/sso`, { headers: { "remote-user": "sam" } });
    const row = users.find("sam")!;
    expect(row.passwordHash.startsWith("scrypt$")).toBe(true);
    expect(await users.authenticate("sam", "")).toBeNull();
    expect(await users.authenticate("sam", "sam")).toBeNull();
  });
});

describe("storage folder", () => {
  it("keeps recordings and replays in per-user subfolders of it, and the database in the data folder", () => {
    const storage = join(dir, "bigdisk");
    registry = new UserRegistry(join(dir, "data"), storage);
    const u = registry.get("11111111-1111-1111-1111-111111111111");
    expect(u.recordingsDir).toBe(join(storage, "recordings", "11111111-1111-1111-1111-111111111111"));
    expect(u.replaysDir).toBe(join(storage, "replays", "11111111-1111-1111-1111-111111111111"));
    expect(u.dir.startsWith(join(dir, "data"))).toBe(true);
  });

  it("defaults to the user's own folder", () => {
    registry = new UserRegistry(join(dir, "data"));
    const u = registry.get("22222222-2222-2222-2222-222222222222");
    expect(u.recordingsDir).toBe(join(u.dir, "recordings"));
    expect(u.replaysDir).toBe(join(u.dir, "replays"));
  });
});
