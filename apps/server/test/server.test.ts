import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestRecording } from "@rl/collector";
import type { MeResponse, SessionsResponse, SettingsResponse } from "@rl/api-contract";
import { fixture, ME } from "../../collector/test/fixtures.ts";
import { createServerApp, SESSION_COOKIE, type ServerApp } from "../src/app.ts";
import { LoginLimiter } from "../src/auth.ts";
import type { ServerConfig } from "../src/config.ts";
import { Devices } from "../src/devices.ts";
import { UserRegistry } from "../src/registry.ts";
import { ServerDb } from "../src/serverdb.ts";
import { UserError, Users, LOGIN_LIFETIME_MS } from "../src/users.ts";

const PASSWORD = "correct horse battery";
let dir: string;
let clock = 1_800_000_000_000;
let db: ServerDb;
let users: Users;
let devices: Devices;
let registry: UserRegistry;
let server: ServerApp;
let config: ServerConfig;
let aliceId: string;
let bobId: string;

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  server.app.request(`http://svc.test${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const get = (path: string, cookie?: string, base = "http://svc.test") => server.app.request(`${base}${path}`, { headers: cookie ? { cookie } : {} });
const login = async (username: string, password = PASSWORD) => {
  const res = await post("/api/auth/login", { username, password });
  const set = res.headers.get("set-cookie") ?? "";
  return { res, cookie: set.split(";")[0] ?? "", set };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "whiff-server-"));
  const web = join(dir, "web");
  mkdirSync(web);
  writeFileSync(join(web, "index.html"), "<!doctype html><title>Whiff</title>");
  writeFileSync(join(web, "app.js"), "console.log(1)");
  config = { dataDir: join(dir, "data"), port: 0, host: "127.0.0.1", webRoot: web, storageDir: null, trustProxy: false, ssoHeader: null, ssoAdmin: null };
  db = new ServerDb(":memory:");
  users = new Users(db, () => clock);
  devices = new Devices(db, () => clock);
  registry = new UserRegistry(config.dataDir);
  server = createServerApp({ config, users, devices, registry, limiter: new LoginLimiter(5, 15 * 60_000, () => clock) });
  aliceId = (await users.add("alice", PASSWORD, true)).id;
  bobId = (await users.add("Bob", PASSWORD)).id;
  // Alice has a match; Bob has none.
  const alice = registry.get(aliceId);
  for (const s of (await ingestRecording(fixture("ranked-1s"), { myPrimaryIds: [ME], knownTeammates: [], recordCasual: true })).sessions) alice.db.saveSession(s);
  alice.service.invalidateAll();
});

afterAll(() => {
  registry.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("accounts", () => {
  it("checks usernames and password length, and refuses duplicates ignoring case", async () => {
    await expect(users.add("a b", PASSWORD)).rejects.toThrow(UserError);
    await expect(users.add("carol", "short")).rejects.toThrow(/at least 10/);
    await expect(users.add("ALICE", PASSWORD)).rejects.toThrow(/already/);
  });

  it("stores only a hash, and gives the same refusal for a wrong password, an unknown name and a disabled account", async () => {
    const stored = users.find("alice")!.passwordHash;
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(stored).not.toContain(PASSWORD);
    expect(await users.authenticate("alice", PASSWORD)).not.toBeNull();
    expect(await users.authenticate("alice", "wrong password!")).toBeNull();
    expect(await users.authenticate("nobody", PASSWORD)).toBeNull();
  });

  it("won't disable the only active admin", () => {
    expect(() => users.setDisabled("alice", true)).toThrow(/only active admin/);
  });
});

describe("login", () => {
  it("keeps the API closed to anyone not signed in", async () => {
    expect((await get("/api/sessions")).status).toBe(401);
    expect((await get("/api/health")).status).toBe(401);
    expect((await get("/api/auth/me")).status).toBe(401);
  });

  it("signs in with an HttpOnly, SameSite=Lax cookie that holds no password and no user id", async () => {
    const { res, set, cookie } = await login("alice");
    expect(res.status).toBe(200);
    expect(((await res.json()) as MeResponse).user).toMatchObject({ username: "alice", isAdmin: true });
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    expect(set).not.toMatch(/Secure/i);
    expect(cookie).not.toContain(aliceId);
    const me = await get("/api/auth/me", cookie);
    expect(((await me.json()) as MeResponse).user.username).toBe("alice");
  });

  it("marks the cookie Secure over https", async () => {
    const res = await server.app.request("https://svc.test/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", password: PASSWORD }),
    });
    expect(res.headers.get("set-cookie")).toMatch(/Secure/i);
  });

  it("refuses a login from another site", async () => {
    const res = await post("/api/auth/login", { username: "alice", password: PASSWORD }, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("signs out: the cookie stops working", async () => {
    const { cookie } = await login("alice");
    expect((await get("/api/sessions", cookie)).status).toBe(200);
    const out = await server.app.request("http://svc.test/api/auth/logout", { method: "POST", headers: { cookie } });
    expect(out.status).toBe(204);
    expect((await get("/api/sessions", cookie)).status).toBe(401);
  });

  it("locks out after 5 wrong passwords, and forgives after the window", async () => {
    for (let i = 0; i < 5; i++) expect((await login("Bob", "nope nope nope")).res.status).toBe(401);
    const locked = await login("Bob");
    expect(locked.res.status).toBe(429);
    expect(Number(locked.res.headers.get("retry-after"))).toBeGreaterThan(0);
    clock += 16 * 60_000;
    expect((await login("Bob")).res.status).toBe(200);
  });

  it("expires a login after its lifetime, and renews one used in its second half", async () => {
    const { cookie } = await login("alice");
    clock += LOGIN_LIFETIME_MS * 0.6;
    expect((await get("/api/auth/me", cookie)).status).toBe(200); // renewed
    clock += LOGIN_LIFETIME_MS * 0.6;
    expect((await get("/api/auth/me", cookie)).status).toBe(200);
    clock += LOGIN_LIFETIME_MS + 1;
    expect((await get("/api/auth/me", cookie)).status).toBe(401);
  });

  it("signs a disabled user out at once and keeps their data", async () => {
    const carol = await users.add("carol", PASSWORD);
    const { cookie } = await login("carol");
    expect((await get("/api/auth/me", cookie)).status).toBe(200);
    users.setDisabled("carol", true);
    expect((await get("/api/auth/me", cookie)).status).toBe(401);
    expect((await login("carol")).res.status).toBe(401);
    expect(users.find("carol")?.id).toBe(carol.id);
    users.setDisabled("carol", false);
    expect((await login("carol")).res.status).toBe(200);
  });
});

describe("each user sees only their own data", () => {
  it("serves the dashboard API from the signed-in user's own database", async () => {
    const a = (await (await get("/api/sessions", (await login("alice")).cookie)).json()) as SessionsResponse;
    const b = (await (await get("/api/sessions", (await login("Bob")).cookie)).json()) as SessionsResponse;
    expect(a.items.length).toBeGreaterThan(0);
    expect(b.items).toHaveLength(0);
    expect(registry.dirOf(aliceId)).not.toBe(registry.dirOf(bobId));
  });

  it("has no way to ask for another user's data", async () => {
    const { cookie } = await login("Bob");
    const id = ((await (await get("/api/sessions", (await login("alice")).cookie)).json()) as SessionsResponse).items[0]!.id;
    expect((await get(`/api/sessions/${encodeURIComponent(id)}`, cookie)).status).toBe(404);
  });

  it("tells the dashboard it is on a service, with no game", async () => {
    const s = (await (await get("/api/settings", (await login("alice")).cookie)).json()) as SettingsResponse;
    expect(s).toMatchObject({ server: true, canLaunchGame: false, ballchasing: false });
  });

  it("leaves out the desktop's own routes", async () => {
    const { cookie } = await login("alice");
    for (const path of ["/api/config", "/api/replays"]) expect([404, 503]).toContain((await get(path, cookie)).status);
    const goto = await server.app.request("http://svc.test/api/replay/goto", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ replayId: "0".repeat(32), frame: 1 }) });
    expect(goto.status).toBe(503);
  });
});

describe("the web app", () => {
  it("loads before sign-in, with client routes falling back to index.html", async () => {
    expect(await (await get("/app.js")).text()).toContain("console.log");
    const deep = await get("/sessions/abc");
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain("<title>Whiff</title>");
  });

  it("sends headers that keep it out of search engines and frames", async () => {
    const res = await get("/");
    expect(res.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("doesn't answer unknown API paths with the page", async () => {
    expect((await get("/api/nope", (await login("alice")).cookie)).status).toBe(404);
  });
});

it("names its cookie", () => {
  expect(SESSION_COOKIE).toBe("whiff_session");
});
