import { describe, expect, it } from "vitest";
import { StatsDb } from "../src/db.ts";
import { ingestRecording } from "../src/ingest.ts";
import { fixture, ME, TEAMMATE } from "./fixtures.ts";

const config = { myPrimaryIds: [ME], knownTeammates: [{ primaryId: TEAMMATE }] };

async function match() {
  const { sessions } = await ingestRecording(fixture("ranked-1s-win"), config);
  return sessions.find((s) => s.kind === "match")!;
}

/** Two databases: the desktop's and the service's, each with its own device id and clock. */
function pair() {
  const pc = new StatsDb(":memory:");
  const web = new StatsDb(":memory:");
  pc.fields.device = "pc-1";
  web.fields.device = "web";
  return { pc, web };
}

/** What the desktop pushes and the service applies, then what the desktop pulls back. */
function sync(pc: StatsDb, web: StatsDb) {
  const sent = pc.fields.pending();
  web.applyRemote(sent);
  pc.fields.markSent(sent);
  pc.applyRemote(web.fields.since(Number(pc.fields.state("cursor") ?? 0)));
  pc.fields.setState("cursor", String(web.fields.lastSeq()));
}

describe("field versions", () => {
  it("stamp each edit and queue it once, however many times a field changes", async () => {
    const db = new StatsDb(":memory:");
    db.fields.device = "pc-1";
    const m = await match();
    db.saveSession(m);
    db.updateSession(m.id, { starred: true, note: "a" });
    db.updateSession(m.id, { note: "ab" });
    db.setTags(m.id, ["Kickoff", "kickoff", "boost"]);
    db.setTags(m.id, ["Kickoff", "boost"]); // the same tags again: no new edit
    const pending = db.fields.pending();
    expect(pending.map((p) => p.key).sort()).toEqual([`session:${m.id}:note`, `session:${m.id}:starred`, `session:${m.id}:tags`]);
    expect(pending.find((p) => p.key.endsWith(":note"))).toMatchObject({ value: "ab", device: "pc-1" });
    expect(pending.find((p) => p.key.endsWith(":tags"))?.value).toEqual(["boost", "Kickoff"]);
    // The first note went to the history when it was replaced.
    expect(db.fields.history(`session:${m.id}:note`).map((h) => h.value)).toEqual(["a"]);
    // An edit that changes nothing isn't an edit.
    db.updateSession(m.id, { note: "ab", starred: true });
    expect(db.fields.pending()).toHaveLength(3);
    db.close();
  });

  it("travel both ways: a star on the service shows on the desktop, and the other way round", async () => {
    const { pc, web } = pair();
    const m = await match();
    pc.saveSession(m);
    web.saveSession(m);
    web.updateSession(m.id, { starred: true });
    pc.updateSession(m.id, { note: "from the PC" });
    sync(pc, web);
    expect(pc.sessionRow(m.id)?.starred).toBe(1);
    expect(web.sessionRow(m.id)?.note).toBe("from the PC");
    // Nothing left to send, and a second round changes nothing.
    expect(pc.fields.pending()).toEqual([]);
    sync(pc, web);
    expect(pc.sessionRow(m.id)?.starred).toBe(1);
    pc.close();
    web.close();
  });

  it("let the latest edit win and keep the other in the history", async () => {
    let clock = 1_000;
    const pc = new StatsDb(":memory:");
    const web = new StatsDb(":memory:");
    pc.fields.device = "pc-1";
    web.fields.device = "web";
    // @ts-expect-error: tests set the clock
    pc.fields.now = () => clock;
    // @ts-expect-error: tests set the clock
    web.fields.now = () => clock + 500;
    const m = await match();
    pc.saveSession(m);
    web.saveSession(m);
    pc.updateSession(m.id, { note: "pc wrote this first" });
    web.updateSession(m.id, { note: "web wrote this later" });
    sync(pc, web);
    for (const db of [pc, web]) expect(db.sessionRow(m.id)?.note).toBe("web wrote this later");
    expect(web.fields.history(`session:${m.id}:note`).map((h) => h.value)).toEqual(["pc wrote this first"]);
    expect(pc.fields.history(`session:${m.id}:note`).map((h) => h.value)).toEqual(["pc wrote this first"]);
    // The PC's lost edit is no longer waiting to be sent.
    expect(pc.fields.pending()).toEqual([]);
    pc.close();
    web.close();
  });

  it("break a tie the same way on both sides", () => {
    const a = new StatsDb(":memory:");
    const b = new StatsDb(":memory:");
    const x = { key: "player:Epic|me|0:note", updatedAt: 5, device: "pc-1", value: "x" };
    const y = { key: x.key, updatedAt: 5, device: "web", value: "y" };
    a.applyRemote([x, y]);
    b.applyRemote([y, x]);
    expect(a.playerNote("Epic|me|0")).toBe("y");
    expect(b.playerNote("Epic|me|0")).toBe("y");
  });

  it("hold an edit for a match that hasn't arrived and write it when it does", async () => {
    const { pc, web } = pair();
    const m = await match();
    pc.saveSession(m);
    pc.updateSession(m.id, { starred: true, note: "n" });
    pc.setTags(m.id, ["t"]);
    sync(pc, web); // the service has no such match yet
    expect(web.sessionRow(m.id)).toBeNull();
    web.saveSession(m);
    expect(web.sessionRow(m.id)).toMatchObject({ starred: 1, note: "n" });
    expect(web.tagsFor(m.id)).toEqual(["t"]);
    pc.close();
    web.close();
  });

  it("give data from before sync existed an old first version, so a real edit beats it", async () => {
    const { pc, web } = pair();
    const m = await match();
    pc.saveSession(m);
    web.saveSession(m);
    pc.updateSession(m.id, { note: "old note", starred: true });
    pc.setPlayerNote("Epic|teammate|0", "plays wide");
    pc.putPack("AAAA-BBBB", "Saves", "defense");
    // Same data, as if it were written before versions existed.
    pc.db.exec("DELETE FROM field_versions; DELETE FROM field_outbox; DELETE FROM field_log; DELETE FROM field_history");
    expect(pc.fields.seed(pc.userFields())).toBe(4);
    expect(pc.fields.seed(pc.userFields())).toBe(0);
    web.updateSession(m.id, { note: "newer note" });
    sync(pc, web);
    expect(web.sessionRow(m.id)).toMatchObject({ note: "newer note", starred: 1 });
    expect(web.playerNote("Epic|teammate|0")).toBe("plays wide");
    expect(web.packs()).toEqual([{ code: "AAAA-BBBB", name: "Saves", type: "defense" }]);
    expect(pc.sessionRow(m.id)?.note).toBe("newer note");
    pc.close();
    web.close();
  });

  it("re-mark known teammates from the other side and tell the app", () => {
    const { pc, web } = pair();
    let told: string[] | null = null;
    pc.onRemoteTeammates = (ids) => (told = ids);
    web.setKnownTeammates(["Epic|teammate|0"]);
    sync(pc, web);
    expect(told).toEqual(["Epic|teammate|0"]);
    // Applying it is not an edit made here.
    expect(pc.fields.pending()).toEqual([]);
    pc.close();
    web.close();
  });

  it("log only a field's latest change, numbered", () => {
    const db = new StatsDb(":memory:");
    db.setPlayerNote("a", "1");
    db.setPlayerNote("b", "1");
    db.setPlayerNote("a", "2");
    const log = db.fields.since(0);
    expect(log.map((c) => [c.key, c.value])).toEqual([
      ["player:b:note", "1"],
      ["player:a:note", "2"],
    ]);
    expect(db.fields.since(log[0]!.seq).map((c) => c.key)).toEqual(["player:a:note"]);
  });
});
