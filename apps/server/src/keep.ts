import { listSavedReplays } from "@rl/collector";
import { removeReplay, replayDir } from "./replays.ts";
import type { UserData } from "./registry.ts";

/**
 * "Keep replay on server" was ticked or unticked for a match. Unticking removes
 * the service's copy (the page asks first); ticking needs nothing here when the
 * file is already on the service, and otherwise waits for the desktop app to
 * send it (it sees the choice at its next sync).
 */
export function applyKeep(data: UserData, matchGuid: string, keep: boolean): void {
  if (keep) return;
  for (const r of listSavedReplays([replayDir(data)])) if (r.matchGuid?.toUpperCase() === matchGuid.toUpperCase()) removeReplay(data, r.replayId);
  data.service.invalidateReplayStatus();
}
