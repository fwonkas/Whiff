import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createSyncClient } from "@rl/api-contract";
import { restoreRecordings, restoreReplays } from "@rl/collector";

const USAGE = `Usage: npm run server:restore -- --server <https://...> [--dir <raw folder>] [--replays <replays folder>]
  Brings back the raw recordings a Whiff service has backed up and the folder doesn't have.
  The token (scope "sync") is read from WHIFF_TOKEN.
  --dir   where recordings go (default: the app's "raw" folder in its data folder)
  --replays   also bring back the replay files the service holds, into this folder (Rocket League's replays folder, e.g. DemosEpic)
  Files already in the folder are never replaced. Afterwards run: npm run ingest -- <file> to rebuild matches from them.`;

const defaultDir = () =>
  join(process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Whiff") : join(homedir(), ".local", "share", "whiff"), "raw");

const { values } = parseArgs({ options: { dir: { type: "string" }, server: { type: "string" }, replays: { type: "string" }, help: { type: "boolean" } } });
if (values.help || !values.server || !process.env.WHIFF_TOKEN) {
  console.log(USAGE);
  process.exitCode = values.help ? 0 : 1;
} else {
  const dir = values.dir ?? defaultDir();
  const report = await restoreRecordings({
    dir,
    client: createSyncClient(values.server, process.env.WHIFF_TOKEN),
    log: console.log,
    progress: (done, total) => total && console.log(`  ${done} of ${total}`),
  });
  console.log(`Restored ${report.sent} recordings into ${dir}; ${report.unchanged} were already there.`);
  if (report.differing.length) console.log(`${report.differing.length} have the same name but a different size and were left alone: ${report.differing.join(", ")}`);
  for (const f of report.failed) console.error(`Failed: ${f.name}: ${f.reason}`);
  if (report.failed.length) process.exitCode = 1;
  if (values.replays) {
    const r = await restoreReplays({
      dir: values.replays,
      client: createSyncClient(values.server, process.env.WHIFF_TOKEN),
      log: console.log,
      progress: (done, total) => total && console.log(`  replay ${done} of ${total}`),
    });
    console.log(`Restored ${r.restored.length} replays into ${values.replays}; ${r.unchanged} were already there.`);
    for (const f of r.failed) console.error(`Failed: ${f.replayId}: ${f.reason}`);
    if (r.failed.length) process.exitCode = 1;
  }
}
