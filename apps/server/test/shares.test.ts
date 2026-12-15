import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ingestRecording } from "@rl/collector";
import { parseWhiffOpenLink, whiffOpenLink, type ReplayAnalysisResponse, type ShareInfo, type SharedMatch } from "@rl/api-contract";
import { HeaderWriter } from "../../collector/test/replay-header-writer.ts";
import { adoptReplay } from "../src/replays.ts";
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
  const config: ServerConfig = { dataDir: join(dir, "data"), port: 0, host: "127.0.0.1", webRoot: join(dir, "none"), storageDir: null, trustProxy: false, ssoHeader: null, ssoAdmin: null };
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

describe("replay on a share link", () => {
  const REPLAY_ID = "C3".repeat(16);
  /** A file with a real replay header for this match, then the analysis the desktop app would have pushed (with the real Epic IDs in it). */
  const addReplay = () => {
    const data = registry.get(aliceId);
    const guid = data.service.session(matchId)!.matchGuid!;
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
    mkdirSync(join(data.dir, "replays"), { recursive: true });
    writeFileSync(join(data.dir, "replays", `${REPLAY_ID}.replay`), out);
    adoptReplay(data, REPLAY_ID, () => clock);
    const players = data.service.detail(matchId)!.players;
    const metrics = (p: (typeof players)[number]) => ({
      primaryId: p.key,
      name: p.name,
      team: (p.team === 1 ? 1 : 0) as 0 | 1,
      liveSeconds: 200,
      positioning: { firstMan: 0.3, secondMan: 0.3, lastBack: 0.4, mostForward: 0.2, shadowSeconds: 4 },
      boost: { average: 40, empty: 0.1, full: 0.1, collected: 900, overfill: 10, stolen: 50, used: 800, bigPads: 12, smallPads: 40, steals: 5 },
      challenges: { fifties: { won: 1, lost: 1, even: 0 }, kickoffs: { won: 1, lost: 0, even: 0 }, beatenToBall: 3, wonRace: 4, whiffs: 2, touches: 20 },
      demos: { inflicted: 0, taken: 0 },
      concededAsLastBack: 0,
    });
    const me = players.find((p) => p.isMe)!;
    const other = players.find((p) => !p.isMe)!;
    data.db.saveReplayAnalysis(REPLAY_ID, "test", {
      analysis: {
        analyzer: "test",
        replayId: REPLAY_ID,
        matchGuid: guid,
        mapName: null,
        teamSize: 2,
        score: null,
        players: players.map(metrics),
        moments: [{ kind: "beaten", frame: 900, time: 30, matchTime: 30, player: me.key, other: other.key }],
      },
    });
    return { me, other, players };
  };

  it("shows the analysis with made-up labels in place of every player ID", async () => {
    const { players } = addReplay();
    const share = await make();
    const res = await call(`/api/shared/${share.token}/analysis`);
    expect(res.status).toBe(200);
    const text = await res.text();
    const r = JSON.parse(text) as ReplayAnalysisResponse;
    expect(r.state).toBe("ready");
    if (r.state !== "ready") return;
    for (const p of players) expect(text).not.toContain(p.key);
    expect(text).not.toContain("Epic|");
    expect(text).not.toContain(REPLAY_ID);
    expect(r.analysis.players.map((p) => p.primaryId)).toEqual(players.map((_, i) => `p${i + 1}`));
    expect(r.analysis.moments[0]!.player).toMatch(/^p\d+$/);
    const match = (await (await call(`/api/shared/${share.token}`)).json()) as SharedMatch;
    // The same labels as the scoreboard, so the page can match them up.
    expect(match.players.map((p) => p.key)).toEqual(r.analysis.players.map((p) => p.primaryId));
    expect((await call(`/api/shared/${"A".repeat(22)}/analysis`)).status).toBe(404);
  });

  it("hands out the replay file only when the link allows it, and says so in the match", async () => {
    addReplay();
    const closed = await make();
    expect(closed.allowReplay).toBe(false);
    expect(((await (await call(`/api/shared/${closed.token}`)).json()) as SharedMatch).replay).toBeNull();
    expect((await call(`/api/shared/${closed.token}/replay`)).status).toBe(404);

    const open = await make({ sessionId: matchId, allowReplay: true });
    expect(open.allowReplay).toBe(true);
    const view = (await (await call(`/api/shared/${open.token}`)).json()) as SharedMatch;
    expect(view.replay).not.toBeNull();
    expect(view.moments.length).toBeGreaterThan(0);
    const file = await call(`/api/shared/${open.token}/replay`);
    expect(file.status).toBe(200);
    expect(file.headers.get("x-whiff-replay-id")).toBe(REPLAY_ID);
    const bytes = new Uint8Array(await file.arrayBuffer());
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.headers.get("x-whiff-sha256"));
    // Revoked: gone.
    await as(aliceCookie, `/api/shares/${open.token}`, "DELETE");
    expect((await call(`/api/shared/${open.token}/replay`)).status).toBe(404);
  });

  it("offers no replay when the service doesn't hold the file", async () => {
    const open = await make({ sessionId: matchId, allowReplay: true });
    expect(((await (await call(`/api/shared/${open.token}`)).json()) as SharedMatch).replay).toBeNull();
    expect((await call(`/api/shared/${open.token}/replay`)).status).toBe(404);
  });
});

describe("whiff:// links", () => {
  const token = "T".repeat(22);
  it("round-trips and refuses anything malformed", () => {
    const link = whiffOpenLink({ service: "https://whiff.example.com", token, frame: 1200, leadSeconds: 5 });
    expect(parseWhiffOpenLink(link)).toEqual({ service: "https://whiff.example.com", token, frame: 1200, leadSeconds: 5 });
    expect(parseWhiffOpenLink(whiffOpenLink({ service: "http://127.0.0.1:8080", token }))).toEqual({ service: "http://127.0.0.1:8080", token });
    for (const bad of [
      "https://whiff.example.com/?token=" + token,
      `whiff://other?service=https://x.test&token=${token}`,
      `whiff://open?service=file:///etc/passwd&token=${token}`,
      `whiff://open?service=https://user:pw@x.test&token=${token}`,
      `whiff://open?service=https://x.test&token=short`,
      `whiff://open?service=https://x.test&token=${token}&frame=-1`,
      `whiff://open?service=https://x.test&token=${token}&frame=1.5`,
      `whiff://open?service=https://x.test&token=${token}&lead=999`,
      "whiff://open",
      "not a url",
    ])
      expect(parseWhiffOpenLink(bad), bad).toBeNull();
  });
});
