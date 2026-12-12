import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ingestRecording } from "@rl/collector";
import type { ShareInfo, SharedMatch } from "@rl/api-contract";
import { fixture, ME } from "../../collector/test/fixtures.ts";
import { createServerApp, type ServerApp } from "../src/app.ts";
import type { ServerConfig } from "../src/config.ts";
import { Devices } from "../src/devices.ts";
import { UserRegistry } from "../src/registry.ts";
import { ServerDb } from "../src/serverdb.ts";
import { Shares } from "../src/shares.ts";
import { Users } from "../src/users.ts";

const BASE = "http://svc.test";
const PW = "correct horse battery";
let dir: string;
let registry: UserRegistry;
let server: ServerApp;
let users: Users;
let aliceId: string;
let aliceCookie: string;
let bobCookie: string;
let matchId: string;
let practiceId: string | null;
let clock = Date.now();

const call = (path: string, init: RequestInit = {}) => server.app.request(`${BASE}${path}`, init);
const as = (cookie: string, path: string, method = "GET", body?: unknown) =>
  call(path, { method, headers: { cookie, origin: BASE, host: "svc.test", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const login = async (username: string) => {
  const r = await call("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password: PW }) });
  return (r.headers.get("set-cookie") ?? "").split(";")[0]!;
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "whiff-share-"));
  const config: ServerConfig = { dataDir: join(dir, "data"), port: 0, host: "127.0.0.1", webRoot: join(dir, "none"), trustProxy: false };
  const sdb = new ServerDb(":memory:");
  users = new Users(sdb);
  registry = new UserRegistry(config.dataDir);
  server = createServerApp({ config, users, devices: new Devices(sdb), registry, shares: new Shares(sdb, () => clock) });
  aliceId = (await users.add("alice", PW, true)).id;
  await users.add("bob", PW, false);
  aliceCookie = await login("alice");
  bobCookie = await login("bob");
  const db = registry.get(aliceId).db;
  for (const s of (await ingestRecording(fixture("ranked-2s-party"), { myPrimaryIds: [ME], knownTeammates: [{ primaryId: "Epic|teammate|0" }] })).sessions) db.saveSession(s);
  matchId = (db.listSessionIds({ kinds: ["match"] })[0] as { id: string }).id;
  practiceId = (db.listSessionIds({ kinds: ["freeplay", "training"] })[0] as { id: string } | undefined)?.id ?? null;
  db.updateSession(matchId, { starred: true, note: "PRIVATE-NOTE" });
  db.setTags(matchId, ["PRIVATE-TAG"]);
});
afterEach(() => {
  registry.close();
  rmSync(dir, { recursive: true, force: true });
});

const make = async (body: object = { sessionId: matchId }) => (await (await as(aliceCookie, "/api/shares", "POST", body)).json()) as ShareInfo;

describe("share links", () => {
  it("shows one match to anyone with the link, with names but no Epic IDs and nothing private", async () => {
    const share = await make();
    expect(share.token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    // No cookie, no token: the link is the permission.
    const res = await call(`/api/shared/${share.token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const text = await res.text();
    const view = JSON.parse(text) as SharedMatch;
    expect(view.players.length).toBeGreaterThan(1);
    expect(view.players.every((p) => p.name.length > 0)).toBe(true);
    expect(view.players.map((p) => p.key)).toEqual(view.players.map((_, i) => `p${i + 1}`));
    expect(view.touches.length).toBeGreaterThan(0);
    expect(view.touches.every((t) => /^p\d+$/.test(t.playerKey))).toBe(true);
    for (const secret of ["Epic|", "PRIVATE-NOTE", "PRIVATE-TAG", matchId, "starred", "replayId", "neighbors"]) expect(text).not.toContain(secret);
    expect(view.players.some((p) => p.isKnownTeammate)).toBe(false);
  });

  it("only reaches the one match, and nothing else of the account", async () => {
    const share = await make();
    for (const path of ["/api/sessions", `/api/sessions/${matchId}`, "/api/summary", "/api/players", "/sync/hello"]) {
      expect((await call(path, { headers: { authorization: `Bearer ${share.token}` } })).status, path).toBeGreaterThanOrEqual(401);
      expect((await call(`${path}?token=${share.token}`)).status, path).toBeGreaterThanOrEqual(401);
    }
  });

  it("can be listed, revoked and expired, and bob can't see or revoke alice's", async () => {
    const forever = await make();
    const week = await make({ sessionId: matchId, expiresInDays: 7 });
    expect(week.expiresAt).toBe(clock + 7 * 86_400_000);
    expect(((await (await as(aliceCookie, `/api/shares?sessionId=${matchId}`)).json()) as { shares: ShareInfo[] }).shares.map((s) => s.token).sort()).toEqual([forever.token, week.token].sort());
    expect(((await (await as(bobCookie, "/api/shares")).json()) as { shares: ShareInfo[] }).shares).toEqual([]);
    expect((await as(bobCookie, `/api/shares/${forever.token}`, "DELETE")).status).toBe(404);
    expect((await call(`/api/shared/${forever.token}`)).status).toBe(200);

    clock += 8 * 86_400_000;
    expect((await call(`/api/shared/${week.token}`)).status).toBe(404);
    expect((await call(`/api/shared/${forever.token}`)).status).toBe(200);
    expect((await as(aliceCookie, `/api/shares/${forever.token}`, "DELETE")).status).toBe(204);
    expect((await call(`/api/shared/${forever.token}`)).status).toBe(404);
    expect(((await (await as(aliceCookie, "/api/shares")).json()) as { shares: ShareInfo[] }).shares).toEqual([]);
  });

  it("is refused for what isn't a match, for another user's match, and without signing in", async () => {
    if (practiceId) expect((await as(aliceCookie, "/api/shares", "POST", { sessionId: practiceId })).status).toBe(404);
    expect((await as(bobCookie, "/api/shares", "POST", { sessionId: matchId })).status).toBe(404);
    expect((await as(aliceCookie, "/api/shares", "POST", { sessionId: "nope" })).status).toBe(404);
    expect((await as(aliceCookie, "/api/shares", "POST", { expiresInDays: 0 })).status).toBe(400);
    expect((await call("/api/shares", { method: "POST", headers: { origin: BASE, host: "svc.test", "content-type": "application/json" }, body: JSON.stringify({ sessionId: matchId }) })).status).toBe(401);
  });

  it("stops working when the owner is disabled, and answers the same for every miss", async () => {
    await users.add("carol", PW, true);
    const share = await make();
    const miss = await call(`/api/shared/${"A".repeat(22)}`);
    expect(miss.status).toBe(404);
    const missBody = await miss.text();
    users.setDisabled("alice", true);
    const off = await call(`/api/shared/${share.token}`);
    expect(off.status).toBe(404);
    expect(await off.text()).toBe(missBody);
    users.setDisabled("alice", false);
    expect((await call(`/api/shared/${share.token}`)).status).toBe(200);
    expect((await call(`/api/shared/not-a-token`)).status).toBe(404);
  });

  it("slows down someone guessing tokens", async () => {
    let last = 0;
    for (let i = 0; i < 32; i++) last = (await call(`/api/shared/${"B".repeat(21)}${i % 10}`)).status;
    expect(last).toBe(429);
  });
});
