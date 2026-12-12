import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readReplayHeader } from "./replay-header.ts";

/** A replay is a few MB; anything past this isn't one. */
const MAX_REPLAY_BYTES = 100 * 1024 * 1024;

export type SharedReplayResult = { ok: true; replayId: string; alreadyHad: boolean } | { ok: false; reason: string };

/**
 * Fetches the replay behind a share link into the replays folder. The link is
 * untrusted input, so: the file must match the checksum the service sent, must
 * parse as a Rocket League replay (its header is read before it is kept), and
 * never replaces a file that's already there.
 */
export async function fetchSharedReplay(o: { service: string; token: string; dir: string; fetch?: typeof fetch }): Promise<SharedReplayResult> {
  const f = o.fetch ?? fetch;
  let res: Response;
  try {
    res = await f(`${o.service}/api/shared/${encodeURIComponent(o.token)}/replay`, { redirect: "error", signal: AbortSignal.timeout(120_000) });
  } catch (e) {
    return { ok: false, reason: `couldn't reach ${new URL(o.service).host} (${e instanceof Error ? e.message : String(e)})` };
  }
  if (res.status === 404) return { ok: false, reason: "this link doesn't offer the replay (it may have been turned off, revoked or expired)" };
  if (!res.ok) return { ok: false, reason: `the service answered ${res.status}` };
  const replayId = (res.headers.get("x-whiff-replay-id") ?? "").toUpperCase();
  const stored = res.headers.get("x-whiff-sha256") ?? "";
  if (!/^[0-9A-F]{32}$/.test(replayId)) return { ok: false, reason: "the service sent no replay id" };
  const target = join(o.dir, `${replayId}.replay`);
  if (existsSync(target)) {
    await res.body?.cancel().catch(() => {});
    return { ok: true, replayId, alreadyHad: true };
  }
  const length = Number(res.headers.get("content-length") ?? "0");
  if (length > MAX_REPLAY_BYTES) return { ok: false, reason: "the file is too big to be a replay" };
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_REPLAY_BYTES) return { ok: false, reason: "the file is too big to be a replay" };
  if (!/^[0-9a-f]{64}$/.test(stored) || createHash("sha256").update(bytes).digest("hex") !== stored) return { ok: false, reason: "the download didn't match its checksum" };
  mkdirSync(o.dir, { recursive: true });
  const tmp = `${target}.tmp`;
  try {
    writeFileSync(tmp, bytes);
    readReplayHeader(tmp);
    renameSync(tmp, target);
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      // none made
    }
    return { ok: false, reason: "the file isn't a Rocket League replay" };
  }
  return { ok: true, replayId, alreadyHad: false };
}
