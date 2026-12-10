import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { describeReport, pushDatabase } from "./push.ts";

const USAGE = `Usage: npm run server:push -- [--db <stats.db>] --server <https://...> [--dry-run]
  Sends a copy of the desktop app's game data to a Whiff service.
  The token (from the service's Devices page, scope "sync") is read from WHIFF_TOKEN.
  --db        the app's database (default: the app's own data folder)
  --dry-run   measure what would be sent (sizes and time); no server or token needed
  Quit nothing: the database is copied with SQLite's backup, never changed.`;

const defaultDb = () =>
  process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Whiff", "stats.db") : join(homedir(), ".local", "share", "whiff", "stats.db");

const { values } = parseArgs({ options: { db: { type: "string" }, server: { type: "string" }, "dry-run": { type: "boolean" }, help: { type: "boolean" } } });
if (values.help) {
  console.log(USAGE);
} else if (!values["dry-run"] && (!values.server || !process.env.WHIFF_TOKEN)) {
  console.error(USAGE);
  process.exitCode = 1;
} else {
  const dryRun = values["dry-run"] ?? false;
  const report = await pushDatabase({ statsDb: values.db ?? defaultDb(), server: values.server, token: process.env.WHIFF_TOKEN, dryRun, log: console.log });
  console.log(describeReport(report, dryRun));
  if (report.sessions.failed.length) process.exitCode = 1;
}
