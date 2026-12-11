import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pushGameData, StatsDb, type PushDataOptions } from "@rl/collector";

export { describeReport, type PushReport } from "@rl/collector";

export interface PushOptions extends PushDataOptions {
  /** The desktop app's database (stats.db). It is copied first and never changed. */
  statsDb: string;
}

/** A consistent copy of a live database (SQLite's backup, safe while the app writes), opened as a StatsDb. */
export async function snapshot(path: string): Promise<{ stats: StatsDb; close(): void }> {
  const source = new DatabaseSync(path, { readOnly: true });
  const dir = mkdtempSync(join(tmpdir(), "whiff-push-"));
  const copy = join(dir, "stats.db");
  try {
    await backup(source, copy);
  } finally {
    source.close();
  }
  const stats = new StatsDb(copy);
  return {
    stats,
    close() {
      stats.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Sends a copy of the desktop app's game data to a Whiff service. Notes, tags
 * and stars are not included: the desktop app syncs those both ways.
 */
export async function pushDatabase(opts: PushOptions) {
  const { stats, close } = await snapshot(opts.statsDb);
  try {
    return await pushGameData(stats, opts);
  } finally {
    close();
  }
}
