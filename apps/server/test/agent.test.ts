import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backedUpOnService, ingestRecording, pushRecordings, restoreRecordings, restoreReplays, StatsDb, StatsService, SyncAgent } from "@rl/collector";
import { createSyncClient } from "@rl/api-contract";
import type { CreatedDevice, SessionsResponse } from "@rl/api-contract";
import { fixture, ME } from "../../collector/test/fixtures.ts";
import { HeaderWriter } from "../../collector/test/replay-header-writer.ts";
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
  const config: ServerConfig = { dataDir: join(dir, "data"), port: 0, host: "127.0.0.1", webRoot: join(dir, "none"), storageDir: null, trustProxy: false, ssoHeader: null, ssoAdmin: null };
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
const client = () => createSyncClient(BASE, sync.token, fetchTo);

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

describe("replays on the service", () => {
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  /** A file with a real replay header (invented values) for the match with this GUID. */
  const replayFile = (guid: string, frames = 5210) => {
    const body = new HeaderWriter()
      .u32(868).u32(34).u32(12)
      .str("TAGame.Replay_Soccar_TA")
      .prop("NumFrames", "IntProperty", (w) => w.u32(frames))
      .prop("MatchGUID", "StrProperty", (w) => w.str(guid))
      .prop("Date", "StrProperty", (w) => w.str("2026-11-02 06-39-12"))
      .prop("MatchType", "NameProperty", (w) => w.str("Online"))
      .str("None")
      .bytes();
    // The file starts with the header's size and CRC, then the header.
    const out = new Uint8Array(8 + body.length + 16);
    new DataView(out.buffer).setUint32(0, body.length, true);
    out.set(body, 8);
    return out;
  };
  const putReplay = (id: string, bytes: Uint8Array, hash = sha(bytes)) =>
    call(`/sync/replays/${id}`, { method: "PUT", headers: { authorization: `Bearer ${sync.token}`, "x-whiff-sha256": hash }, body: bytes as Uint8Array<ArrayBuffer> });
  const guids = () => [...pc.matchGuids()];

  it("takes a replay once, and refuses what isn't a replay, a wrong checksum or a different file under the same id", async () => {
    const [, guid] = guids()[0]!;
    const id = "A1".repeat(16);
    const bytes = replayFile(guid);
    expect(await (await putReplay(id, bytes)).json()).toEqual({ saved: true });
    expect(await (await putReplay(id, bytes)).json()).toEqual({ saved: false });
    expect((await putReplay(id, replayFile(guid, 99))).status).toBe(409);
    expect((await putReplay("B2".repeat(16), bytes, "0".repeat(64))).status).toBe(400);
    expect((await putReplay("C3".repeat(16), new Uint8Array([1, 2, 3, 4]))).status).toBe(400);
    expect((await putReplay("not-an-id", bytes)).status).toBe(400);
    expect(existsSync(join(registry.dirOf(aliceId), "replays", `${"B2".repeat(16)}.replay`))).toBe(false);
    // The service's replay status for that match now says the file is there.
    const mine = [...serverDb().matchGuids()].find(([, g]) => g === guid)![0];
    expect(registry.get(aliceId).service.replayStatus().get(mine)).toMatchObject({ state: "saved", replayId: id, onService: true });
  });

  it("sends the replays a match is marked to keep, or all of them with the switch on, and drops the copy when unticked", async () => {
    const [[idA, guidA], [idB, guidB]] = guids() as [[string, string], [string, string]];
    const folder = join(dir, "game-replays");
    mkdirSync(folder, { recursive: true });
    const fileA = "D4".repeat(16);
    const fileB = "E5".repeat(16);
    writeFileSync(join(folder, `${fileA}.replay`), replayFile(guidA, 111));
    writeFileSync(join(folder, `${fileB}.replay`), replayFile(guidB, 222));
    const { listSavedReplays } = await import("@rl/collector");
    let all = false;
    const a = new SyncAgent({ db: pc, settings: () => ({ url: BASE, token: sync.token }), fetch: fetchTo, replays: () => ({ saved: listSavedReplays([folder]), all }) });
    const onServer = async () => (await client().replays()).replays.map((r) => r.replayId);

    await a.syncNow();
    await new Promise((r) => setTimeout(r, 200));
    expect(await onServer()).not.toContain(fileA);
    expect(await onServer()).not.toContain(fileB);

    // Ticked on the desktop: that one goes up.
    pc.setKeepOnService(guidA, true);
    a.replaysChanged();
    await a.syncNow();
    await expect.poll(onServer, { timeout: 5_000 }).toContain(fileA);
    expect(await onServer()).not.toContain(fileB);
    expect(pc.serviceReplays().get(fileA)).toBeGreaterThan(0);
    await a.syncNow();
    a.replaysChanged();
    await a.syncNow();
    await new Promise((r) => setTimeout(r, 300));
    expect(pc.serviceReplayGuids().get(guidA.toUpperCase())).toBe(fileA);
    // Backed up only once the service's own checksum for it has come back and matches the file here.
    a.replaysChanged();
    await a.syncNow();
    await new Promise((r) => setTimeout(r, 300));
    expect(backedUpOnService(pc, fileA, join(folder, `${fileA}.replay`))).toBe(true);
    expect(backedUpOnService(pc, fileB, join(folder, `${fileB}.replay`))).toBe(false);

    // The switch: everything nobody has decided about.
    all = true;
    a.replaysChanged();
    await a.syncNow();
    await expect.poll(onServer, { timeout: 5_000 }).toContain(fileB);

    // Unticked in the browser: the service drops its copy, and the PC doesn't send it again even with the switch on.
    const r = await web(`/api/replays/${guidB}/keep`, "POST", { keep: false });
    expect(r.status).toBe(200);
    expect(await onServer()).not.toContain(fileB);
    await a.syncNow();
    a.replaysChanged();
    await a.syncNow();
    await new Promise((r) => setTimeout(r, 300));
    expect(pc.keepOnService(guidB)).toBe(false);
    expect(await onServer()).not.toContain(fileB);
    expect(await onServer()).toContain(fileA);
    // The copy removed from the web is no longer counted as a backup.
    expect(backedUpOnService(pc, fileB, join(folder, `${fileB}.replay`))).toBe(false);
    expect(backedUpOnService(pc, fileA, join(folder, `${fileA}.replay`))).toBe(true);
    // A PC with no file for the match still knows the service has it (the "Get it from the service" case).
    const noFiles = new StatsService(pc, { replayDirs: [], serviceReplays: () => pc.serviceReplays(), serviceGuids: () => pc.serviceReplayGuids() });
    const st = noFiles.replayStatus();
    expect(st.get(idA)).toMatchObject({ state: expect.not.stringMatching(/^saved$/), onService: true });
    expect(st.get(idB)).toMatchObject({ onService: false });
    expect(idA).not.toBe(idB);
  });

  it("gives a replay back, with its checksum, and restores it into a folder without replacing anything", async () => {
    const [, guid] = guids()[0]!;
    const id = "F6".repeat(16);
    const bytes = replayFile(guid, 777);
    await putReplay(id, bytes);
    const list = await client().replays();
    expect(list.replays.find((r) => r.replayId === id)).toMatchObject({ matchGuid: guid.toUpperCase(), size: bytes.length, sha256: sha(bytes) });

    const res = await call(`/sync/replays/${id}`, { headers: { authorization: `Bearer ${sync.token}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-whiff-sha256")).toBe(sha(bytes));
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect((await call(`/sync/replays/${"0".repeat(32)}`, { headers: { authorization: `Bearer ${sync.token}` } })).status).toBe(404);
    expect((await call(`/sync/replays/nope`, { headers: { authorization: `Bearer ${sync.token}` } })).status).toBe(400);
    expect((await call(`/sync/replays/${id}`)).status).toBe(401);

    const folder = join(dir, "restored-replays");
    const only = await restoreReplays({ dir: folder, client: client(), only: [id] });
    expect(only).toMatchObject({ restored: [id], failed: [] });
    expect(readFileSync(join(folder, `${id}.replay`))).toEqual(Buffer.from(bytes));
    // Again: it's there, nothing is replaced. A file already in the folder is left alone.
    expect((await restoreReplays({ dir: folder, client: client(), only: [id] })).unchanged).toBe(1);
    const all = await restoreReplays({ dir: folder, client: client() });
    expect(all.failed).toEqual([]);
    expect(all.restored).not.toContain(id);

    // A download that doesn't match what the service stored is thrown away.
    const bad = { ...client(), getReplay: async () => ({ bytes: new Uint8Array([1, 2, 3]), sha256: "" }) };
    const other = join(dir, "restored-bad");
    const r = await restoreReplays({ dir: other, client: bad as never, only: [id] });
    expect(r.failed[0]?.reason).toMatch(/checksum/);
    expect(existsSync(join(other, `${id}.replay`))).toBe(false);
    expect(existsSync(join(other, `${id}.replay.tmp`))).toBe(false);
  });
});
