import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ingestRecording } from "@rl/collector";
import type { CreatedDevice, ServiceBallchasing } from "@rl/api-contract";
import { fixture, ME } from "../../collector/test/fixtures.ts";
import { HeaderWriter } from "../../collector/test/replay-header-writer.ts";
import { createServerApp, type ServerApp } from "../src/app.ts";
import { BallchasingJob } from "../src/ballchasing-job.ts";
import type { ServerConfig } from "../src/config.ts";
import { Devices } from "../src/devices.ts";
import { UserRegistry } from "../src/registry.ts";
import { replayDir } from "../src/replays.ts";
import { BallchasingTokens, SecretBox } from "../src/secrets.ts";
import { ServerDb } from "../src/serverdb.ts";
import { Users } from "../src/users.ts";

const BASE = "http://svc.test";
const TOKEN = "bc-secret-token-123";
const REPLAY_ID = "AB".repeat(16);
let dir: string;

const replayBytes = (guid: string) => {
  const body = new HeaderWriter()
    .u32(868).u32(34).u32(12)
    .str("TAGame.Replay_Soccar_TA")
    .prop("NumFrames", "IntProperty", (w) => w.u32(5210))
    .prop("MatchGUID", "StrProperty", (w) => w.str(guid))
    .prop("Date", "StrProperty", (w) => w.str("2026-11-02 06-39-12"))
    .prop("MatchType", "NameProperty", (w) => w.str("Online"))
    .str("None")
    .bytes();
  const out = new Uint8Array(8 + body.length + 16);
  new DataView(out.buffer).setUint32(0, body.length, true);
  out.set(body, 8);
  return out;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "whiff-bc-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("SecretBox", () => {
  it("seals so the text isn't readable, opens it again, and refuses tampering or another key", () => {
    const box = new SecretBox(join(dir, "secret.key"));
    const sealed = box.seal(TOKEN);
    expect(sealed).not.toContain(TOKEN);
    expect(box.seal(TOKEN)).not.toBe(sealed); // a fresh nonce each time
    expect(box.open(sealed)).toBe(TOKEN);
    expect(new SecretBox(join(dir, "secret.key")).open(sealed)).toBe(TOKEN); // the key persists
    const parts = sealed.split(".");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(box.open(parts.join("."))).toBeNull();
    expect(new SecretBox(join(dir, "other.key")).open(sealed)).toBeNull();
    expect(box.open("not sealed")).toBeNull();
    if (process.platform !== "win32") expect(statSync(join(dir, "secret.key")).mode & 0o077).toBe(0);
  });
});

describe("the service's ballchasing download", () => {
  let registry: UserRegistry;
  let server: ServerApp;
  let tokens: BallchasingTokens;
  let job: BallchasingJob;
  let aliceId: string;
  let bobId: string;
  let cookie: string;
  let guid: string;
  let calls: string[];
  let ballchasing: (url: string) => Response;
  const sleeps: number[] = [];
  let clock = Date.now();

  const web = (path: string, method = "GET", body?: unknown) =>
    server.app.request(`${BASE}${path}`, { method, headers: { cookie, origin: BASE, host: "svc.test", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

  beforeEach(async () => {
    calls = [];
    sleeps.length = 0;
    const config: ServerConfig = { dataDir: join(dir, "data"), port: 0, host: "127.0.0.1", webRoot: join(dir, "none"), storageDir: null, trustProxy: false, ssoHeader: null, ssoAdmin: null };
    const sdb = new ServerDb(":memory:");
    const users = new Users(sdb);
    registry = new UserRegistry(config.dataDir);
    tokens = new BallchasingTokens(new SecretBox(join(config.dataDir, "secret.key")), (id) => registry.dirOf(id));
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(url)} ${(init?.headers as Record<string, string> | undefined)?.Authorization ?? ""}`);
      return ballchasing(String(url));
    }) as typeof fetch;
    job = new BallchasingJob(registry, tokens, { fetch: fetchImpl, sleep: async (ms) => void sleeps.push(ms), now: () => clock });
    registry.onKeep = (id) => job.schedule(id, 0);
    server = createServerApp({ config, users, devices: new Devices(sdb), registry, ballchasing: { tokens, job, fetch: fetchImpl } });
    aliceId = (await users.add("alice", "correct horse battery", true)).id;
    bobId = (await users.add("bob", "correct horse battery", false)).id;
    const login = await server.app.request(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "alice", password: "correct horse battery" }) });
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;

    const db = registry.get(aliceId).db;
    for (const s of (await ingestRecording(fixture("ranked-1s-win"), { myPrimaryIds: [ME], knownTeammates: [] })).sessions) db.saveSession(s);
    const m = db.liveMatchesForReplays()[0]!;
    guid = m.matchGuid;
    // ballchasing's side: one upload that matches arena, score and time.
    ballchasing = (url) => {
      const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
      if (url.endsWith("/api/") || url.endsWith("/api")) return json({ name: "alice-bc", type: "free" });
      if (url.includes("/replays?")) {
        return json({ list: [{ id: "bc-1", rocket_league_id: REPLAY_ID, date: new Date(m.endedAt).toISOString(), map_code: m.arena ?? undefined, blue: { goals: m.scoreBlue ?? 0 }, orange: { goals: m.scoreOrange ?? 0 } }] });
      }
      if (url.endsWith("/replays/bc-1")) return json({ match_guid: guid });
      if (url.endsWith("/replays/bc-1/file")) return new Response(replayBytes(guid), { status: 200 });
      return new Response("nope", { status: 404 });
    };
  });
  afterEach(() => registry.close());

  const hasFile = () => existsSync(join(replayDir(registry.get(aliceId)), `${REPLAY_ID}.replay`));

  it("keeps the token sealed on disk, checks it with ballchasing, never returns it, and keeps users apart", async () => {
    expect(((await (await web("/api/service/ballchasing")).json()) as ServiceBallchasing).set).toBe(false);
    const r = await web("/api/service/ballchasing", "PUT", { token: TOKEN });
    expect(r.status).toBe(200);
    const body = await r.text();
    expect(body).not.toContain(TOKEN);
    expect(JSON.parse(body)).toMatchObject({ set: true });
    expect(calls[0]).toContain(TOKEN); // the ping used it
    expect(readFileSync(join(registry.dirOf(aliceId), "ballchasing.token"), "utf8")).not.toContain(TOKEN);
    expect(tokens.get(aliceId)).toBe(TOKEN);
    expect(tokens.has(bobId)).toBe(false);
    expect(((await (await web("/api/service/ballchasing", "DELETE")).json()) as ServiceBallchasing).set).toBe(false);
    expect(tokens.get(aliceId)).toBeNull();
  });

  it("refuses a key ballchasing doesn't accept, and requires a login", async () => {
    ballchasing = () => new Response("no", { status: 401 });
    const r = await web("/api/service/ballchasing", "PUT", { token: "wrong" });
    expect(r.status).toBe(400);
    expect(tokens.has(aliceId)).toBe(false);
    expect((await server.app.request(`${BASE}/api/service/ballchasing`)).status).toBe(401);
  });

  it("downloads a kept replay that has no file, once, and the match then shows it on the service", async () => {
    tokens.set(aliceId, TOKEN);
    const data = registry.get(aliceId);
    // Not ticked: nothing is asked of ballchasing.
    await job.runFor(aliceId);
    expect(calls).toEqual([]);

    data.db.setKeepOnService(guid, true);
    await job.runFor(aliceId);
    expect(hasFile()).toBe(true);
    expect(calls.every((c) => c.endsWith(TOKEN))).toBe(true);
    expect(data.db.db.prepare("SELECT replay_id, size FROM sync_replays").all()).toEqual([{ replay_id: REPLAY_ID, size: replayBytes(guid).length }]);
    const status = data.service.replayStatus().get(data.db.matchIdByGuid(guid)!);
    expect(status).toMatchObject({ state: "saved", replayId: REPLAY_ID, onService: true, keep: true });
    expect(job.statusOf(aliceId)).toMatchObject({ set: true, lastFound: 1, lastError: null });

    // Already there: no second download.
    const before = calls.length;
    await job.runFor(aliceId);
    expect(calls.length).toBe(before);
  });

  it("doesn't download when the file arrived from the desktop app in the meantime", async () => {
    tokens.set(aliceId, TOKEN);
    const data = registry.get(aliceId);
    data.db.setKeepOnService(guid, true);
    const { storeReplay } = await import("../src/replays.ts");
    const up = await storeReplay(data, REPLAY_ID, replayBytes(guid), null, () => clock);
    expect(up).toMatchObject({ ok: true, saved: true });
    await job.runFor(aliceId);
    expect(calls).toEqual([]);
  });

  it("waits before asking again for a match ballchasing doesn't have, and says when it can't get through", async () => {
    tokens.set(aliceId, TOKEN);
    const data = registry.get(aliceId);
    data.db.setKeepOnService(guid, true);
    const real = ballchasing;
    ballchasing = (url) => (url.includes("/replays?") ? new Response(JSON.stringify({ list: [] }), { status: 200 }) : real(url));
    await job.runFor(aliceId);
    expect(hasFile()).toBe(false);
    expect(data.db.ballchasingCheck(guid)).toMatchObject({ found: false });
    const asked = calls.length;
    await job.runFor(aliceId);
    expect(calls.length).toBe(asked);
    // It says why it did nothing, and "look now" asks again regardless.
    expect(job.statusOf(aliceId).lastNote).toMatch(/1 replay\(s\) marked to keep.*not on ballchasing when last asked/);
    ballchasing = real;
    const now = await web("/api/service/ballchasing/run", "POST");
    expect(now.status).toBe(200);
    expect(hasFile()).toBe(true);
    const { removeReplay: drop } = await import("../src/replays.ts");
    drop(data, REPLAY_ID);
    ballchasing = (url) => (url.includes("/replays?") ? new Response(JSON.stringify({ list: [] }), { status: 200 }) : real(url));
    data.db.recordBallchasingCheck(guid, false);
    clock += 7 * 3_600_000;
    ballchasing = real;
    await job.runFor(aliceId);
    expect(hasFile()).toBe(true);

    // A refusal from ballchasing is reported, not thrown.
    data.db.setKeepOnService(guid, false);
    ballchasing = () => new Response("slow down", { status: 429 });
    const { removeReplay } = await import("../src/replays.ts");
    removeReplay(data, REPLAY_ID);
    data.db.setKeepOnService(guid, true);
    clock += 7 * 3_600_000;
    await job.runFor(aliceId);
    expect(job.statusOf(aliceId).lastError).toMatch(/rate limit/);
  });

  it("looks up a match whatever its source, and says when a kept replay is for a match it doesn't have", async () => {
    tokens.set(aliceId, TOKEN);
    const data = registry.get(aliceId);
    data.db.db.prepare("UPDATE sessions SET source = 'replay' WHERE match_guid IS NOT NULL").run();
    data.db.setKeepOnService(guid, true);
    data.db.setKeepOnService("0".repeat(32), true);
    await job.runFor(aliceId);
    expect(hasFile()).toBe(true);
    await job.runFor(aliceId);
    expect(job.statusOf(aliceId).lastNote).toBe("2 replay(s) marked to keep; 1 already on the service; 1 for a match not saved here");
  });

  it("ticking the box in the browser starts a download", async () => {
    tokens.set(aliceId, TOKEN);
    const r = await web(`/api/replays/${guid}/keep`, "POST", { keep: true });
    expect(r.status).toBe(200);
    await expect.poll(hasFile, { timeout: 5_000 }).toBe(true);
  });
});
