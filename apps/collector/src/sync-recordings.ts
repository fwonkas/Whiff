import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_RECORDING_BYTES, RECORDING_NAME, type SyncClient } from "@rl/api-contract";

export interface RecordingsReport {
  sent: number;
  /** Already on the other side with the same size. */
  unchanged: number;
  /** Same name, different size: left alone on both sides. */
  differing: string[];
  failed: { name: string; reason: string }[];
}

export interface RecordingsOptions {
  /** The folder of raw recordings. */
  dir: string;
  client: SyncClient;
  log?: (message: string) => void;
  /** Called after each file: done of total files to transfer. */
  progress?: (done: number, total: number) => void;
  /** Return true to stop between files. */
  cancelled?: () => boolean;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The finished recordings in a folder: never the one being written (`.ndjson`) or a half-made `.tmp`. */
export function localRecordings(dir: string): { name: string; size: number }[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => RECORDING_NAME.test(n))
    .sort()
    .map((name) => ({ name, size: statSync(join(dir, name)).size }));
}

/**
 * Backs up the finished recordings the service doesn't have, one at a time,
 * oldest first. The PC keeps every file; a recording is never changed or
 * removed on either side.
 */
export async function pushRecordings(o: RecordingsOptions): Promise<RecordingsReport> {
  const report: RecordingsReport = { sent: 0, unchanged: 0, differing: [], failed: [] };
  const there = new Map((await o.client.recordings()).recordings.map((r) => [r.name, r]));
  const todo: string[] = [];
  for (const f of localRecordings(o.dir)) {
    const theirs = there.get(f.name);
    if (!theirs) todo.push(f.name);
    else if (theirs.size === f.size) report.unchanged++;
    else report.differing.push(f.name);
  }
  if (report.differing.length) o.log?.(`recordings: ${report.differing.length} differ in size from the service's copy and were left alone`);
  let done = 0;
  o.progress?.(0, todo.length);
  for (const name of todo) {
    if (o.cancelled?.()) break;
    try {
      const path = join(o.dir, name);
      if (statSync(path).size > MAX_RECORDING_BYTES) throw new Error("larger than the service accepts");
      const bytes = new Uint8Array(readFileSync(path));
      await o.client.putRecording(name, bytes, sha256(bytes));
      report.sent++;
    } catch (e) {
      report.failed.push({ name, reason: e instanceof Error ? e.message : String(e) });
      // A broken connection fails every file the same way: stop and let the next round retry.
      if (/fetch failed|ECONN|ENOTFOUND|401|403/.test(String(e))) break;
    }
    o.progress?.(++done, todo.length);
  }
  return report;
}

/**
 * Brings back the recordings the service has and this folder doesn't (for a
 * new PC or a lost disk). Each file is checked against its checksum before it
 * is put in place, and nothing already in the folder is touched.
 */
export async function restoreRecordings(o: RecordingsOptions): Promise<RecordingsReport> {
  const report: RecordingsReport = { sent: 0, unchanged: 0, differing: [], failed: [] };
  mkdirSync(o.dir, { recursive: true });
  const todo: string[] = [];
  const listed = new Map<string, { sha256: string }>();
  for (const r of (await o.client.recordings()).recordings) {
    listed.set(r.name, r);
    const path = join(o.dir, r.name);
    // Not yet gzipped copies (`.ndjson`) of the same recording count as having it.
    if (existsSync(path) || existsSync(path.slice(0, -3))) {
      if (existsSync(path) && statSync(path).size !== r.size) report.differing.push(r.name);
      else report.unchanged++;
    } else todo.push(r.name);
  }
  let done = 0;
  o.progress?.(0, todo.length);
  for (const name of todo) {
    if (o.cancelled?.()) break;
    try {
      const { bytes, sha256: stored } = await o.client.getRecording(name);
      const actual = sha256(bytes);
      if (actual !== listed.get(name)?.sha256 || (stored && actual !== stored)) throw new Error("the download didn't match its checksum");
      const tmp = join(o.dir, `${name}.tmp`);
      writeFileSync(tmp, bytes);
      renameSync(tmp, join(o.dir, name));
      report.sent++;
    } catch (e) {
      try {
        unlinkSync(join(o.dir, `${name}.tmp`));
      } catch {
        // none made
      }
      report.failed.push({ name, reason: e instanceof Error ? e.message : String(e) });
    }
    o.progress?.(++done, todo.length);
  }
  return report;
}
