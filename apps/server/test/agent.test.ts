import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestRecording, StatsDb, SyncAgent } from "@rl/collector";
import type { CreatedDevice, SessionsResponse } from "@rl/api-contract";
import { fixture, ME } from "../../collector/test/fixtures.ts";
import { createServerApp, type ServerApp } from "../src/app.ts";
import type { ServerConfig } from "../src/config.ts";
import { Devices } from "../src/devices.ts";
import { UserRegistry } from "../src/registry.ts";
import { ServerDb } from "../src/serverdb.ts";
import { Users } from "../src/users.ts";

const PASSWORD = "correct horse battery";
const BASE = "http://svc.test";
let dir: string;
let registry: UserRegistry;
let server: ServerApp;
let aliceId: string;
let cookie: string;
let sync: CreatedDevice;
let apiToken: CreatedDevice;
let pc: StatsDb;
let agent: SyncAgent;
let matchId: string;
let remoteChanges = 0;
let online = true;

const fetchTo = (url: string | URL | Request, init?: RequestInit) => {
  if (!online) return Promise.reject(new TypeError("fetch failed"));
  return Promise.resolve(server.app.request(String(url), init));
};
const call = (path: string, init: RequestInit = {}) => server.app.request(`${BASE}${path}`, init);
/** What the browser does: sign-in cookie, same-origin writes. */
const web = (path: string, method = "GET", body?: unknown) =>
  call(path, { method, headers: { cookie, origin: BASE, host: "svc.test", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "whiff-agent-"));
  const config: ServerConfig = { dataDir: join(dir, "data"), port: 0, host: "127.0.0.1", webRoot: join(dir, "none"), trustProxy: false };
  const db = new ServerDb(":memory:");
  const users = new Users(db);
  registry = new UserRegistry(config.dataDir);
  server = createServerApp({ config, users, devices: new Devices(db), registry });
  aliceId = (await users.add("alice", PASSWORD, true)).id;
  const login = await call("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "alice", password: PASSWORD }) });
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
  const mk = async (scope: "sync" | "api") =>
    (await (await call("/api/devices", { method: "POST", headers: { cookie, origin: BASE, host: "svc.test", "content-type": "application/json" }, body: JSON.stringify({ name: scope, scope }) })).json()) as CreatedDevice;
  sync = await mk("sync");
  apiToken = await mk("api");

  pc = new StatsDb(join(dir, "stats.db"));
  for (const name of ["ranked-1s-win", "ranked-2s-party"]) {
    for (const s of (await ingestRecording(fixture(name), { myPrimaryIds: [ME], knownTeammates: [] })).sessions) pc.saveSession(s);
  }
  matchId = (pc.listSessionIds({ kinds: ["match"] })[0] as { id: string }).id;
  // Things edited on the PC before it ever talked to the service.
  pc.updateSession(matchId, { starred: true, note: "written before the service existed" });
  pc.setTags(matchId, ["kickoff"]);
  pc.setPlayerNote("Epic|teammate|0", "plays wide");

  agent = new SyncAgent({ db: pc, settings: () => ({ url: BASE, token: sync.token }), fetch: fetchTo, onRemoteChange: () => remoteChanges++, knownTeammates: () => ["Epic|teammate|0"] });
});

afterAll(() => {
  pc.close();
  registry.close();
  rmSync(dir, { recursive: true, force: true });
});

const asApi = async <T>(path: string) => (await (await call(path, { headers: { authorization: `Bearer ${apiToken.token}` } })).json()) as T;
const serverDb = () => registry.get(aliceId).db;

describe("SyncAgent against a real service", () => {
  it("first sync sends the matches and what was already edited on the PC", async () => {
    const status = await agent.syncNow();
    expect(status).toMatchObject({ state: "idle", username: "alice", queued: 0 });
    const list = await asApi<SessionsResponse>("/api/sessions?kind=match");
    expect(list.items.length).toBe(pc.listSessionIds({ kinds: ["match"] }).length);
    const row = serverDb().sessionRow(matchId);
    expect(row).toMatchObject({ starred: 1, note: "written before the service existed" });
    expect(serverDb().tagsFor(matchId)).toEqual(["kickoff"]);
    expect(serverDb().playerNote("Epic|teammate|0")).toBe("plays wide");
    expect(serverDb().fields.current("setting:knownTeammates")?.value).toEqual(["Epic|teammate|0"]);
  });

  it("an edit made in the browser reaches the PC", async () => {
    const before = remoteChanges;
    const r = await web(`/api/sessions/${matchId}`, "PATCH", { starred: false, note: "from the browser" });
    expect(r.status).toBe(200);
    await agent.syncNow();
    expect(pc.sessionRow(matchId)).toMatchObject({ starred: 0, note: "from the browser" });
    expect(remoteChanges).toBe(before + 1);
    // What the PC had was kept.
    expect(pc.fields.history(`session:${matchId}:note`).map((h) => h.value)).toContain("written before the service existed");
    // Nothing bounces back.
    expect(pc.fields.pending()).toEqual([]);
    expect(agent.status().queued).toBe(0);
  });

  it("an edit made on the PC reaches the service", async () => {
    pc.setTags(matchId, ["kickoff", "boost"]);
    expect(agent.status().queued).toBe(1);
    await agent.syncNow();
    expect(serverDb().tagsFor(matchId).sort()).toEqual(["boost", "kickoff"]);
    expect(agent.status().queued).toBe(0);
  });

  it("keeps edits while the service can't be reached and sends them when it can", async () => {
    online = false;
    pc.updateSession(matchId, { note: "written offline" });
    const down = await agent.syncNow();
    expect(down.state).toBe("error");
    expect(down.error).toMatch(/couldn't reach/);
    expect(down.queued).toBe(1);
    online = true;
    expect((await agent.syncNow()).state).toBe("idle");
    expect(serverDb().sessionRow(matchId)?.note).toBe("written offline");
  });

  it("holds a changes request until someone edits, and answers at once when they do", async () => {
    const since = serverDb().fields.lastSeq();
    const started = Date.now();
    setTimeout(() => serverDb().setPlayerNote("Epic|someone|0", "hello"), 300);
    const res = await call(`/sync/changes?since=${since}&wait=10`, { headers: { authorization: `Bearer ${sync.token}` } });
    const body = (await res.json()) as { changes: { key: string }[] };
    expect(body.changes.map((c) => c.key)).toEqual(["player:Epic|someone|0:note"]);
    expect(Date.now() - started).toBeLessThan(3_000);
    // Nothing new: answers empty after the wait instead of hanging.
    const empty = (await (await call(`/sync/changes?since=${body.changes.length ? serverDb().fields.lastSeq() : 0}&wait=1`, { headers: { authorization: `Bearer ${sync.token}` } })).json()) as { changes: unknown[] };
    expect(empty.changes).toEqual([]);
  });

  it("sends a match recorded since, and says clearly when the token is no good", async () => {
    const { sessions } = await ingestRecording(fixture("ranked-1s"), { myPrimaryIds: [ME], knownTeammates: [] });
    for (const s of sessions) pc.saveSession(s);
    agent.dataChanged();
    await agent.syncNow();
    const total = pc.listSessionIds({ kinds: ["match"] }).length;
    expect(serverDb().listSessionIds({ kinds: ["match"] }).length).toBe(total);

    const bad = new SyncAgent({ db: pc, settings: () => ({ url: BASE, token: "whiff_nope" }), fetch: fetchTo });
    const s = await bad.syncNow();
    expect(s.state).toBe("error");
    expect(s.error).toMatch(/didn't accept the token/);
    expect(new SyncAgent({ db: pc, settings: () => null, fetch: fetchTo }).status().state).toBe("off");
  });
});
