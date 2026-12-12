import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchSharedReplay } from "../src/shared-replay.ts";
import { HeaderWriter } from "./replay-header-writer.ts";

const ID = "D4".repeat(16);
const TOKEN = "T".repeat(22);
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "whiff-shared-replay-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const replay = () => {
  const body = new HeaderWriter()
    .u32(868).u32(34).u32(12)
    .str("TAGame.Replay_Soccar_TA")
    .prop("NumFrames", "IntProperty", (w) => w.u32(100))
    .prop("MatchGUID", "StrProperty", (w) => w.str("AAAABBBBCCCCDDDDEEEEFFFF00001111"))
    .str("None")
    .bytes();
  const out = new Uint8Array(8 + body.length + 16);
  new DataView(out.buffer).setUint32(0, body.length, true);
  out.set(body, 8);
  return out;
};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const serve = (bytes: Uint8Array, headers: Record<string, string> = {}, status = 200): typeof fetch =>
  (async () => new Response(bytes as Uint8Array<ArrayBuffer>, { status, headers: { "x-whiff-replay-id": ID, "x-whiff-sha256": sha(bytes), ...headers } })) as typeof fetch;
const run = (f: typeof fetch) => fetchSharedReplay({ service: "https://whiff.example.com", token: TOKEN, dir, fetch: f });

describe("fetchSharedReplay", () => {
  it("keeps a good replay under its own id", async () => {
    const bytes = replay();
    expect(await run(serve(bytes))).toEqual({ ok: true, replayId: ID, alreadyHad: false });
    expect(readdirSync(dir)).toEqual([`${ID}.replay`]);
  });

  it("never replaces a file that's already there", async () => {
    writeFileSync(join(dir, `${ID}.replay`), "mine");
    expect(await run(serve(replay()))).toEqual({ ok: true, replayId: ID, alreadyHad: true });
    expect(readdirSync(dir)).toEqual([`${ID}.replay`]);
  });

  it("throws away a wrong checksum, a non-replay and a bad id, leaving nothing behind", async () => {
    const bytes = replay();
    expect((await run(serve(bytes, { "x-whiff-sha256": "0".repeat(64) }))).ok).toBe(false);
    const junk = new TextEncoder().encode("this is not a replay file at all".repeat(10));
    const notReplay = await run(serve(junk));
    expect(notReplay).toEqual({ ok: false, reason: "the file isn't a Rocket League replay" });
    expect((await run(serve(bytes, { "x-whiff-replay-id": "../../evil" }))).ok).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("says why when the link doesn't offer it or the service can't be reached", async () => {
    const off = await run(serve(new Uint8Array(), {}, 404));
    expect(off.ok).toBe(false);
    if (!off.ok) expect(off.reason).toMatch(/doesn’t offer|doesn't offer/);
    const down = await run((async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch);
    expect(down.ok).toBe(false);
    expect(existsSync(join(dir, `${ID}.replay.tmp`))).toBe(false);
  });
});
