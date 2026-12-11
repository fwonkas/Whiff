import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApiClient, UiSettings, type ConfigResponse } from "@rl/api-contract";
import { startCollector, type RunningCollector } from "../src/collector.ts";
import { ingestRecording } from "../src/ingest.ts";
import { StatsDb } from "../src/db.ts";
import { fixture, ME, TEAMMATE } from "./fixtures.ts";

let running: RunningCollector | null = null;
afterEach(async () => {
  await running?.stop();
  running = null;
});

async function start(file: Record<string, unknown>, me = ME) {
  const dir = mkdtempSync(join(tmpdir(), "rl-settings-"));
  const settingsFile = join(dir, "whiff.config.json");
  writeFileSync(settingsFile, JSON.stringify({ ...file, dataDir: dir, port: 0 }));
  // A database with ranked 2s played with the teammate, before they're known.
  const dbPath = join(dir, "stats.db");
  const db = new StatsDb(dbPath);
  for (const s of (await ingestRecording(fixture("ranked-2s-party"), { myPrimaryIds: [me], knownTeammates: [] })).sessions) db.saveSession(s);
  db.db.close();
  running = await startCollector({
    myPrimaryIds: [me],
    knownTeammates: [],
    gameUrl: "ws://127.0.0.1:9", // nothing there; the collector keeps retrying quietly
    dbPath,
    rawDir: join(dir, "raw"),
    port: 0,
    log: () => {},
    settingsFile,
  });
  const api = createApiClient(`http://127.0.0.1:${running.port}`);
  return { api, settingsFile, dbPath };
}

describe("settings", () => {
  it("shows the settings file without the ballchasing key", async () => {
    const { api } = await start({ ballchasingToken: "secret", replayLeadSeconds: 7, custom: "kept" });
    const view: ConfigResponse = await api.config();
    expect(view).toMatchObject({ editable: true, desktop: false, replayLeadSeconds: 7, ballchasingTokenSet: true, shortcuts: null, restartPending: [] });
    expect(JSON.stringify(view)).not.toContain("secret");
  });

  it("keeps the sync token out of the view, reports the sync status and stops when the token is removed", async () => {
    const { api, settingsFile } = await start({ syncUrl: "http://127.0.0.1:9", syncToken: "whiff_secret" });
    const view = await api.config();
    expect(view).toMatchObject({ syncUrl: "http://127.0.0.1:9", syncTokenSet: true });
    expect(JSON.stringify(view)).not.toContain("whiff_secret");
    // Nothing answers at that address: the agent says so, and says it will retry.
    await expect.poll(async () => (await api.syncStatus()).state, { timeout: 5_000 }).toBe("error");
    expect((await api.syncStatus()).error).toMatch(/couldn't reach/);
    expect(await api.testSync()).toMatchObject({ ok: false, reason: expect.stringMatching(/couldn't reach/) });
    await api.patchConfig({ syncToken: null });
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).not.toHaveProperty("syncToken");
    await expect.poll(async () => (await api.syncStatus()).state, { timeout: 5_000 }).toBe("off");
    expect(await api.testSync()).toMatchObject({ ok: false });
  });

  it("writes changes into the file, keeping what it doesn't know, and applies them", async () => {
    const { api, settingsFile } = await start({ custom: "kept" });
    const r = await api.patchConfig({ replayLeadSeconds: 4, ui: { theme: "light" }, ballchasingToken: "k" });
    expect(r.ok && r.config.replayLeadSeconds).toBe(4);
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toMatchObject({ custom: "kept", replayLeadSeconds: 4, ui: { theme: "light" }, ballchasingToken: "k" });
    expect((await api.settings()).replayLeadSeconds).toBe(4);
    await api.patchConfig({ ballchasingToken: null });
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).not.toHaveProperty("ballchasingToken");
  });

  it("saving one ui or notification setting leaves the others as they were (2026-11-30: the tray icon reverted)", async () => {
    const { api, settingsFile } = await start({ ui: { trayIcon: "white", theme: "dark" }, notifications: { stars: false } });
    await api.patchConfig({ ui: { quitAfterReplays: true } });
    await api.patchConfig({ notifications: { launch: false } });
    const file = JSON.parse(readFileSync(settingsFile, "utf8"));
    expect(file.ui).toEqual({ trayIcon: "white", theme: "dark", quitAfterReplays: true });
    expect(file.notifications).toEqual({ stars: false, launch: false });
    const view = await api.config();
    expect(view.ui).toMatchObject({ trayIcon: "white", theme: "dark", quitAfterReplays: true });
  });

  it("keeps ballchasing upload settings per kind of match, merging changes and reading group links", async () => {
    const { api, settingsFile } = await start({});
    const view = await api.config();
    expect(view.ballchasingUpload).toBe(true);
    expect(view.ballchasingUploads).toEqual({
      ranked: { enabled: true, visibility: "public", group: null },
      casual: { enabled: false, visibility: "public", group: null },
      tournament: { enabled: true, visibility: "public", group: null },
      private: { enabled: true, visibility: "private", group: null },
    });
    await api.patchConfig({ ballchasingUploads: { ranked: { enabled: false } } });
    const r = await api.patchConfig({ ballchasingUploads: { ranked: { group: "https://ballchasing.com/group/joe-ranked-x1y2" } } });
    expect(r.ok && r.config.ballchasingUploads.ranked).toEqual({ enabled: false, visibility: "public", group: "joe-ranked-x1y2" });
    expect(JSON.parse(readFileSync(settingsFile, "utf8")).ballchasingUploads).toEqual({ ranked: { enabled: false, group: "joe-ranked-x1y2" } });
    await expect(api.patchConfig({ ballchasingUploads: { ranked: { group: "not a group" } } })).rejects.toThrow();
    await expect(api.patchConfig({ ballchasingUploads: { online: { enabled: true } } } as never)).rejects.toThrow();
  });

  it("splits the old Ranked & casual rule: ranked keeps it, casual keeps its visibility and group but starts off", async () => {
    const { api } = await start({ ballchasingUploads: { online: { visibility: "unlisted", group: "mine" }, private: { enabled: false } } });
    expect((await api.config()).ballchasingUploads).toMatchObject({
      ranked: { enabled: true, visibility: "unlisted", group: "mine" },
      casual: { enabled: false, visibility: "unlisted", group: "mine" },
      private: { enabled: false },
    });
    // Once casual is turned on, that sticks even with the old rule still in the file.
    const r = await api.patchConfig({ ballchasingUploads: { casual: { enabled: true } } });
    expect(r.ok && r.config.ballchasingUploads.casual).toEqual({ enabled: true, visibility: "unlisted", group: "mine" });
    expect((await api.config()).ballchasingUploads.casual.enabled).toBe(true);
  });

  it("has no app update to offer outside the desktop app", async () => {
    const { api } = await start({});
    expect(await api.appUpdate()).toEqual({ update: null, canInstall: false });
    await expect(api.installUpdate()).rejects.toThrow();
  });

  it("moves past matches into With teammates when a teammate is added", async () => {
    const { api } = await start({});
    expect((await api.summary({})).partied.wins + (await api.summary({})).partied.losses).toBe(0);
    const suggestions = await api.teammateSuggestions();
    expect(suggestions[0]).toMatchObject({ primaryId: TEAMMATE, known: false });
    await api.patchConfig({ knownTeammates: [{ primaryId: TEAMMATE, name: "Teammate" }] });
    const after = await api.summary({});
    expect(after.partied.wins + after.partied.losses).toBeGreaterThan(0);
    expect((await api.teammateSuggestions())[0]).toMatchObject({ primaryId: TEAMMATE, known: true });
  });

  it("asks to confirm a guessed player, and moves its sessions to the one picked instead", async () => {
    // The app guessed the teammate (say, a friend playing on this PC).
    const { api, settingsFile, dbPath } = await start({ myPrimaryIds: [TEAMMATE], meConfirmed: false }, TEAMMATE);
    const view = await api.config();
    expect(view.meConfirmed).toBe(false);
    expect(view.me).toEqual([{ primaryId: TEAMMATE, name: expect.any(String) }]);
    const candidates = await api.meCandidates();
    expect(candidates.map((c) => c.primaryId)).toContain(ME);
    expect(candidates.map((c) => c.primaryId)).not.toContain(TEAMMATE);

    const r = await api.patchConfig({ myPrimaryIds: [ME], meConfirmed: true });
    expect(r.ok && r.config.meConfirmed).toBe(true);
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toMatchObject({ myPrimaryIds: [ME], meConfirmed: true });
    const db = new StatsDb(dbPath);
    const mine = db.db.prepare("SELECT primary_id AS id, COUNT(*) AS n FROM session_players WHERE is_me = 1 GROUP BY primary_id").all();
    db.close();
    expect(mine).toEqual([{ id: ME, n: expect.any(Number) }]);
  });

  it("sets how early the Match History warning comes (5 matches by default)", async () => {
    const { api, settingsFile } = await start({ myPrimaryIds: [ME] });
    expect((await api.config()).matchHistoryWarn).toBe(5);
    const r = await api.patchConfig({ matchHistoryWarn: 8 });
    expect(r.ok && r.config.matchHistoryWarn).toBe(8);
    expect(JSON.parse(readFileSync(settingsFile, "utf8")).matchHistoryWarn).toBe(8);
    await expect(api.patchConfig({ matchHistoryWarn: 0 })).rejects.toThrow(/matchHistoryWarn/);
  });

  it("leaves past sessions alone when a confirmed player ID is changed", async () => {
    const { api, dbPath } = await start({ myPrimaryIds: [ME] });
    expect((await api.config()).meConfirmed).toBe(true);
    await api.patchConfig({ myPrimaryIds: [TEAMMATE] });
    const db = new StatsDb(dbPath);
    const mine = db.db.prepare("SELECT DISTINCT primary_id AS id FROM session_players WHERE is_me = 1").all();
    db.close();
    expect(mine).toEqual([{ id: ME }]);
  });

  it("says which changes need a restart and rejects bad values", async () => {
    const { api } = await start({});
    const r = await api.patchConfig({ port: 49555 });
    expect(r.ok && r.config.restartPending).toEqual(["port"]);
    await expect(api.patchConfig({ shortcuts: { pause: "P" } })).rejects.toThrow(/modifier/);
    await expect(api.patchConfig({ nonsense: 1 } as never)).rejects.toThrow();
  });
});

describe("dashboard addresses", () => {
  it("lists this PC's name and its real network addresses, private ones first, only with network access", async () => {
    const { dashboardAddresses } = await import("../src/settings.ts");
    const ip = (address: string, internal = false) => ({ address, family: "IPv4" as const, internal, netmask: "", mac: "", cidr: null });
    const net = {
      Ethernet: [ip("203.0.113.5"), ip("192.168.1.20")],
      "vEthernet (WSL)": [ip("172.27.16.1")],
      "Loopback Pseudo-Interface 1": [ip("127.0.0.1", true)],
      "Wi-Fi": [ip("169.254.3.4")],
    };
    expect(dashboardAddresses(49200, true, net, "RocketLeague")).toEqual({
      thisPc: "http://localhost:49200",
      network: ["http://rocketleague.local:49200", "http://192.168.1.20:49200", "http://203.0.113.5:49200"],
    });
    expect(dashboardAddresses(49200, false, net, "RocketLeague")).toEqual({ thisPc: "http://localhost:49200", network: [] });
  });
});

describe("the Sessions columns setting", () => {
  it("reads an unknown tray icon as the default", () => {
    expect(UiSettings.parse({}).trayIcon).toBe("default");
    expect(UiSettings.parse({ trayIcon: "black" }).trayIcon).toBe("black");
    expect(UiSettings.parse({ trayIcon: "purple" }).trayIcon).toBe("default");
  });

  it("reads the old Notes column as Tags", () => {
    expect(UiSettings.parse({ sessionsColumns: ["result", "notes", "tags"] }).sessionsColumns).toEqual(["result", "tags"]);
    expect(UiSettings.parse({}).sessionsColumns).toBeNull();
  });
});
