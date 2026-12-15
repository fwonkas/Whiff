import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestRecording, StatsDb, StatsService } from "@rl/collector";
import { SYNC_SCHEMA_VERSION, type CreatedDevice, type DevicesResponse, type SessionsResponse, type SummaryResponse, type ReplayAnalysisResponse } from "@rl/api-contract";
import { fixture, ME } from "../../collector/test/fixtures.ts";
import { createServerApp, type ServerApp } from "../src/app.ts";
import { BodyTooLarge, readJsonBody } from "../src/body.ts";
import type { ServerConfig } from "../src/config.ts";
import { Devices, MAX_DEVICES_PER_USER } from "../src/devices.ts";
import { describeReport, pushDatabase } from "../src/push.ts";
import { UserRegistry } from "../src/registry.ts";
import { ServerDb } from "../src/serverdb.ts";
import { Users } from "../src/users.ts";

const PASSWORD = "correct horse battery";
const BASE = "http://svc.test";
let dir: string;
let sourcePath: string;
let source: StatsDb;
let db: ServerDb;
let users: Users;
let devices: Devices;
let registry: UserRegistry;
let server: ServerApp;
let alice: { id: string; cookie: string; sync: CreatedDevice; api: CreatedDevice };
let bob: { id: string; sync: CreatedDevice };

const call = (path: string, init: RequestInit = {}) => server.app.request(`${BASE}${path}`, init);
const fetchTo = (url: string | URL | Request, init?: RequestInit) => Promise.resolve(server.app.request(String(url), init));
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const asJson = async <T>(res: Response) => (await res.json()) as T;
const push = (token: string, extra: { dryRun?: boolean } = {}) => pushDatabase({ statsDb: sourcePath, server: BASE, token, fetch: fetchTo, ...extra });

async function signIn(name: string) {
  const res = await call("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: name, password: PASSWORD }) });
  return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
}
async function newDevice(cookie: string, name: string, scope: "sync" | "api") {
  const res = await call("/api/devices", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ name, scope }) });
  expect(res.status).toBe(201);
  return asJson<CreatedDevice>(res);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "whiff-sync-"));
  const config: ServerConfig = { dataDir: join(dir, "data"), port: 0, host: "127.0.0.1", webRoot: join(dir, "none"), storageDir: null, trustProxy: false, ssoHeader: null, ssoAdmin: null };
  db = new ServerDb(":memory:");
  users = new Users(db);
  devices = new Devices(db);
  registry = new UserRegistry(config.dataDir);
  server = createServerApp({ config, users, devices, registry });
  const a = await users.add("alice", PASSWORD, true);
  const b = await users.add("bob", PASSWORD);
  const cookie = await signIn("alice");
  alice = { id: a.id, cookie, sync: await newDevice(cookie, "PC", "sync"), api: await newDevice(cookie, "phone", "api") };
  bob = { id: b.id, sync: await newDevice(await signIn("bob"), "PC", "sync") };

  // The desktop app's database, as a file: a few recordings, an analysis, a ballchasing upload and a deleted match.
  sourcePath = join(dir, "stats.db");
  source = new StatsDb(sourcePath);
  for (const name of ["ranked-3s-2s", "ranked-2s-party", "ranked-1s", "ranked-1s-win", "freeplay", "training-defense-and-shots", "replay-ot-seeks"]) {
    for (const s of (await ingestRecording(fixture(name), { myPrimaryIds: [ME], knownTeammates: [], recordCasual: true })).sessions) source.saveSession(s);
  }
  const guid = [...source.matchGuids().values()][0]!;
  source.db.prepare("INSERT INTO replay_analysis (replay_id, match_guid, analyzer, analyzed_at, error, data) VALUES (?, ?, ?, ?, NULL, ?)").run("AAAA0000AAAA0000AAAA0000AAAA0000", guid, "test-analyzer", 1_700_000_000_000, JSON.stringify({ matchGuid: guid, players: [] }));
  source.recordBallchasingUpload("AAAA0000AAAA0000AAAA0000AAAA0000", "bc-123", "uploaded");
  source.recordBallchasingCheck(guid, true);
});

afterAll(() => {
  source.close();
  registry.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("device tokens", () => {
  it("shows the whole token once, then only its start", async () => {
    expect(alice.sync.token).toMatch(/^whiff_[\w-]{40,}$/);
    const list = await asJson<DevicesResponse>(await call("/api/devices", { headers: { cookie: alice.cookie } }));
    expect(list.devices.map((d) => d.name)).toEqual(["PC", "phone"]);
    expect(JSON.stringify(list)).not.toContain(alice.sync.token);
    expect(list.devices[0]!.prefix).toBe(alice.sync.token.slice(0, 10));
  });

  it("is made and revoked from the browser only, never with a token", async () => {
    expect((await call("/api/devices")).status).toBe(401);
    expect((await call("/api/devices", { headers: bearer(alice.api.token) })).status).toBe(401);
    expect((await call("/api/devices", { method: "POST", headers: { ...bearer(alice.sync.token), "content-type": "application/json" }, body: JSON.stringify({ name: "x", scope: "sync" }) })).status).toBe(401);
  });

  it("stops working when revoked, and only its owner can revoke it", async () => {
    const t = await newDevice(alice.cookie, "old laptop", "sync");
    expect((await call("/sync/hello", { headers: bearer(t.token) })).status).toBe(200);
    const bobCookie = await signIn("bob");
    expect((await call(`/api/devices/${t.id}`, { method: "DELETE", headers: { cookie: bobCookie } })).status).toBe(404);
    expect((await call("/sync/hello", { headers: bearer(t.token) })).status).toBe(200);
    expect((await call(`/api/devices/${t.id}`, { method: "DELETE", headers: { cookie: alice.cookie } })).status).toBe(204);
    expect((await call("/sync/hello", { headers: bearer(t.token) })).status).toBe(401);
    expect((await asJson<DevicesResponse>(await call("/api/devices", { headers: { cookie: alice.cookie } }))).devices.map((d) => d.name)).not.toContain("old laptop");
  });

  it("limits how many a user keeps", async () => {
    const made: CreatedDevice[] = [];
    let refused = 0;
    for (let i = 0; i < MAX_DEVICES_PER_USER + 1; i++) {
      const res = await call("/api/devices", { method: "POST", headers: { cookie: alice.cookie, "content-type": "application/json" }, body: JSON.stringify({ name: `t${i}`, scope: "sync" }) });
      if (res.status === 201) made.push(await asJson<CreatedDevice>(res));
      else refused = res.status;
    }
    expect(refused).toBe(409);
    for (const t of made) await call(`/api/devices/${t.id}`, { method: "DELETE", headers: { cookie: alice.cookie } });
  });
});

describe("who may call what", () => {
  it("refuses /sync without a token, with a cookie, and with an app-API token", async () => {
    expect((await call("/sync/hello")).status).toBe(401);
    expect((await call("/sync/hello", { headers: { cookie: alice.cookie } })).status).toBe(401);
    expect((await call("/sync/hello", { headers: bearer("whiff_nonsense") })).status).toBe(401);
    expect((await call("/sync/hello", { headers: bearer(alice.api.token) })).status).toBe(403);
    expect((await call("/sync/nope", { headers: bearer(alice.sync.token) })).status).toBe(404);
  });

  it("keeps a sync token out of the app API, and lets an api token in like the browser", async () => {
    expect((await call("/api/sessions", { headers: bearer(alice.sync.token) })).status).toBe(403);
    expect((await call("/api/sessions", { headers: bearer(alice.api.token) })).status).toBe(200);
    // A bad token is not "fall back to the cookie".
    expect((await call("/api/sessions", { headers: { ...bearer("whiff_nonsense"), cookie: alice.cookie } })).status).toBe(401);
  });

  it("stops a disabled user's tokens", async () => {
    const carol = await users.add("carol", PASSWORD);
    const t = devices.create(carol.id, "PC", "sync");
    expect((await call("/sync/hello", { headers: bearer(t.token) })).status).toBe(200);
    users.setDisabled("carol", true);
    expect((await call("/sync/hello", { headers: bearer(t.token) })).status).toBe(401);
  });

  it("says who the token is for and which schema the service speaks", async () => {
    expect(await asJson(await call("/sync/hello", { headers: bearer(alice.sync.token) }))).toEqual({ schemaVersion: SYNC_SCHEMA_VERSION, username: "alice", sessions: 0, fieldSeq: 0, storage: { recordingsBytes: 0, replaysBytes: 0 } });
  });
});

describe("pushing a desktop database", () => {
  it("measures without a server: sizes by kind, gzip smaller than raw", async () => {
    const report = await pushDatabase({ statsDb: sourcePath, dryRun: true });
    expect(report.sessions.total).toBeGreaterThan(10);
    expect(report.bytes.gzip).toBeGreaterThan(0);
    expect(report.bytes.gzip).toBeLessThan(report.bytes.raw);
    expect(Object.keys(report.byKind)).toEqual(expect.arrayContaining(["match", "freeplay", "training"]));
    expect(describeReport(report, true)).toMatch(/gzipped/);
    // A dry run sends nothing.
    expect((await asJson<{ sessions: number }>(await call("/sync/hello", { headers: bearer(alice.sync.token) }))).sessions).toBe(0);
  });

  it("copies the database and leaves the original untouched", async () => {
    const before = readFileSync(sourcePath);
    await pushDatabase({ statsDb: sourcePath, dryRun: true });
    expect(readFileSync(sourcePath).equals(before)).toBe(true);
  });

  it("sends every session, and the dashboard then shows what the desktop shows", async () => {
    const report = await push(alice.sync.token);
    expect(report.sessions.failed).toEqual([]);
    expect(report.sessions.sent).toBe(report.sessions.total);
    expect(report.analysis.sent).toBe(1);
    const here = new StatsService(source);
    const theirs = await asJson<SessionsResponse>(await call("/api/sessions?limit=100", { headers: bearer(alice.api.token) }));
    expect(theirs.items.length).toBeGreaterThan(5);
    // The service knows whether a replay file is on it (false); a source with no service says null.
    const unhosted = (items: { replay?: object | null }[]) => items.map((i) => ({ ...i, replay: i.replay ? { ...i.replay, onService: null } : i.replay }));
    expect(unhosted(theirs.items)).toEqual(unhosted(JSON.parse(JSON.stringify(here.sessions({ limit: 100 } as never).items))));
    expect(await asJson<SummaryResponse>(await call("/api/summary", { headers: bearer(alice.api.token) }))).toEqual(JSON.parse(JSON.stringify(here.summary({} as never))));
  });

  it("shows a match's replay analysis and ballchasing state from what was pushed", async () => {
    const guid = [...source.matchGuids().entries()][0]!;
    const analysis = await asJson<ReplayAnalysisResponse>(await call(`/api/sessions/${encodeURIComponent(guid[0])}/analysis`, { headers: bearer(alice.api.token) }));
    expect(analysis.state).toBe("ready");
    const one = registry.get(alice.id).db;
    expect(one.onBallchasing().size).toBeGreaterThan(0);
  });

  it("sends only what changed the second time", async () => {
    const again = await push(alice.sync.token);
    expect(again.sessions.sent).toBe(0);
    expect(again.sessions.unchanged).toBe(again.sessions.total);
    expect(again.analysis.sent).toBe(0);
  });

  it("sends a session again when it changed on the desktop", async () => {
    const id = (source.db.prepare("SELECT id FROM sessions WHERE kind = 'match' LIMIT 1").get() as { id: string }).id;
    source.db.prepare("UPDATE sessions SET score_blue = score_blue + 1 WHERE id = ?").run(id);
    const again = await push(alice.sync.token);
    expect(again.sessions.sent).toBe(1);
  });

  it("keeps a deleted match deleted, even when an old copy is sent", async () => {
    const id = (source.db.prepare("SELECT id FROM sessions WHERE kind = 'match' AND source = 'live' LIMIT 1").get() as { id: string }).id;
    const bundle = registry.get(alice.id).db.loadSession(id)!;
    expect(source.deleteMatch(id)).toBe(true);
    const report = await push(alice.sync.token);
    expect(report.deleted).toBeGreaterThan(0);
    expect(registry.get(alice.id).db.loadSession(id)).toBeNull();
    // An old push (a second device, a retry) can't bring it back.
    const res = await call(`/sync/sessions/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { ...bearer(alice.sync.token), "content-encoding": "gzip" },
      body: gzipSync(JSON.stringify({ schemaVersion: SYNC_SCHEMA_VERSION, hash: "0".repeat(16), session: bundle })),
    });
    expect(await asJson(res)).toEqual({ saved: false });
    expect(registry.get(alice.id).db.loadSession(id)).toBeNull();
  });

  it("keeps each user's data apart", async () => {
    expect(registry.get(bob.id).db.countSessions()).toBe(0);
    const report = await push(bob.sync.token);
    expect(report.sessions.failed).toEqual([]);
    expect(registry.get(bob.id).db.countSessions()).toBeGreaterThan(0);
    expect(registry.dirOf(alice.id)).not.toBe(registry.dirOf(bob.id));
  });
});

describe("what the sync API refuses", () => {
  const put = (id: string, body: unknown, headers: Record<string, string> = {}) =>
    call(`/sync/sessions/${id}`, { method: "PUT", headers: { ...bearer(alice.sync.token), "content-encoding": "gzip", ...headers }, body: typeof body === "string" ? body : gzipSync(JSON.stringify(body)) });
  const session = () => registry.get(alice.id).db.loadSession((registry.get(alice.id).db.db.prepare("SELECT id FROM sessions LIMIT 1").get() as { id: string }).id)!;

  it("an app with another schema version: 409, nothing stored", async () => {
    const s = session();
    const res = await put(s.id, { schemaVersion: SYNC_SCHEMA_VERSION + 1, hash: "x".repeat(16), session: s });
    expect(res.status).toBe(409);
    expect(await asJson<{ error: string }>(res)).toMatchObject({ serverSchemaVersion: SYNC_SCHEMA_VERSION });
  });

  it("a session whose id isn't the URL's, a body that isn't gzip, and a malformed session", async () => {
    const s = session();
    expect((await put("someone-else", { schemaVersion: SYNC_SCHEMA_VERSION, hash: "x".repeat(16), session: s })).status).toBe(400);
    expect((await put(s.id, "not gzip at all")).status).toBe(400);
    expect((await put(s.id, { schemaVersion: SYNC_SCHEMA_VERSION, hash: "x".repeat(16), session: { id: s.id, kind: "match" } })).status).toBe(400);
  });

  it("a body that unpacks past the limit", async () => {
    const bomb = new Request(BASE, { method: "POST", headers: { "content-encoding": "gzip" }, body: gzipSync(JSON.stringify({ pad: "a".repeat(100_000) })) });
    await expect(readJsonBody(bomb, { compressed: 10_000, expanded: 5_000 })).rejects.toBeInstanceOf(BodyTooLarge);
    const ok = new Request(BASE, { method: "POST", headers: { "content-encoding": "gzip" }, body: gzipSync(JSON.stringify({ a: 1 })) });
    expect(await readJsonBody(ok, { compressed: 10_000, expanded: 5_000 })).toEqual({ a: 1 });
  });

  it("stores a session the database can't write as a 400, leaving the rest intact", async () => {
    const s = { ...session(), players: [{ nope: true }] };
    const before = registry.get(alice.id).db.countSessions();
    const res = await put(s.id, { schemaVersion: SYNC_SCHEMA_VERSION, hash: "y".repeat(16), session: s });
    expect(res.status).toBe(400);
    expect(registry.get(alice.id).db.countSessions()).toBe(before);
  });
});
