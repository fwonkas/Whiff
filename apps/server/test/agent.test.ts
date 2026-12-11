import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestRecording, pushRecordings, restoreRecordings, StatsDb, SyncAgent } from "@rl/collector";
import { createSyncClient } from "@rl/api-contract";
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

describe("recordings backup", () => {
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  const put = (name: string, bytes: Uint8Array, hash = sha(bytes)) =>
    call(`/sync/recordings/${name}`, { method: "PUT", headers: { authorization: `Bearer ${sync.token}`, "content-type": "application/gzip", "x-whiff-sha256": hash }, body: bytes as Uint8Array<ArrayBuffer> });
  const client = () => createSyncClient(BASE, sync.token, fetchTo);
  const make = (dirPath: string, name: string, text: string) => {
    mkdirSync(dirPath, { recursive: true });
    writeFileSync(join(dirPath, name), gzipSync(text));
  };

  it("takes a recording once, refuses a different one under the same name, and rejects what isn't a recording", async () => {
    const bytes = new Uint8Array(gzipSync('{"Event":"x"}\n'));
    const name = "2026-11-14T20-13-05.ndjson.gz";
    expect(await (await put(name, bytes)).json()).toEqual({ saved: true });
    expect(readFileSync(join(registry.dirOf(aliceId), "recordings", name))).toEqual(Buffer.from(bytes));
    expect(await (await put(name, bytes)).json()).toEqual({ saved: false });
    expect((await put(name, new Uint8Array(gzipSync("other")))).status).toBe(409);
    expect((await put("2026-11-14T20-13-06.ndjson.gz", bytes, "0".repeat(64))).status).toBe(400); // wrong checksum
    expect((await put("2026-11-14T20-13-07.ndjson.gz", new Uint8Array([1, 2, 3, 4]))).status).toBe(400); // not gzip
    expect((await put("../evil.ndjson.gz", bytes)).status).toBe(404);
    expect((await put("notes.txt", bytes)).status).toBe(400);
    // Nothing half-written is left behind, and a signed-in browser has no way in.
    expect(existsSync(join(registry.dirOf(aliceId), "recordings", "2026-11-14T20-13-06.ndjson.gz"))).toBe(false);
    expect((await call("/sync/recordings", { headers: { cookie } })).status).toBe(401);
  });

  it("backs up finished recordings only, skips what the service has, and restores them onto a new PC", async () => {
    const raw = join(dir, "raw");
    make(raw, "2026-12-01T10-00-00.ndjson.gz", "one\n");
    make(raw, "2026-12-02T10-00-00.ndjson.gz", "two\n");
    writeFileSync(join(raw, "2026-12-03T10-00-00.ndjson"), "still being written\n"); // the live log
    writeFileSync(join(raw, "2026-12-04T10-00-00.ndjson.gz.tmp"), "half");
    const first = await pushRecordings({ dir: raw, client: client() });
    expect(first).toMatchObject({ sent: 2, unchanged: 0, failed: [] });
    expect((await pushRecordings({ dir: raw, client: client() })).sent).toBe(0);
    const listed = (await client().recordings()).recordings.map((r) => r.name);
    expect(listed).toEqual(expect.arrayContaining(["2026-12-01T10-00-00.ndjson.gz", "2026-12-02T10-00-00.ndjson.gz"]));
    expect(listed).not.toContain("2026-12-03T10-00-00.ndjson");

    const fresh = join(dir, "new-pc");
    const back = await restoreRecordings({ dir: fresh, client: client() });
    expect(back.failed).toEqual([]);
    expect(back.sent).toBeGreaterThanOrEqual(3);
    expect(readFileSync(join(fresh, "2026-12-02T10-00-00.ndjson.gz"))).toEqual(readFileSync(join(raw, "2026-12-02T10-00-00.ndjson.gz")));
    // A second restore leaves everything as it is.
    expect(await restoreRecordings({ dir: fresh, client: client() })).toMatchObject({ sent: 0, failed: [] });
  });

  it("is done by the agent in the background, with its own switch", async () => {
    const raw = join(dir, "raw2");
    make(raw, "2026-12-05T10-00-00.ndjson.gz", "five\n");
    let on = false;
    const a = new SyncAgent({ db: pc, settings: () => ({ url: BASE, token: sync.token }), fetch: fetchTo, recordings: () => ({ dir: raw, enabled: on }) });
    await a.syncNow();
    await new Promise((r) => setTimeout(r, 200));
    expect((await client().recordings()).recordings.map((r) => r.name)).not.toContain("2026-12-05T10-00-00.ndjson.gz");
    on = true;
    a.recordingsChanged();
    await a.syncNow();
    await expect.poll(async () => (await client().recordings()).recordings.map((r) => r.name), { timeout: 5_000 }).toContain("2026-12-05T10-00-00.ndjson.gz");
  });
});
