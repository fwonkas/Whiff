import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Finding Rocket League in the Epic Games launcher. Two launchers keep their
 * lists of installed games in different places:
 *
 * - The legacy launcher: one JSON `.item` manifest per game in
 *   %ProgramData%\Epic\EpicGamesLauncher\Data\Manifests (DisplayName,
 *   InstallLocation, CatalogNamespace, CatalogItemId, AppName).
 * - The rebuilt launcher (Epic's 2026 "Preview", which replaced the legacy
 *   one on Joe's PC on 2026-12-10, version 0.132.0): an append-only JSON Lines
 *   log, %LOCALAPPDATA%\com.epicgames.eglv2\installations.jsonl. A header
 *   line (`version`, `entries`), then a line per change to an install: `dir`,
 *   `namespace`, `itemId`, `artifactId` (the old AppName), `complete`. The
 *   latest line per `installationId` is its state: complete, or an update in
 *   progress (`complete: false` with `pendingVersion`) over a complete
 *   install, which still counts (launching lets the launcher finish it); a
 *   first install still downloading doesn't. No display name, so Rocket League is known by its AppName
 *   ("Sugar") or catalog namespace. The ProgramData folder is gone.
 *
 * Both launchers take the same launch URL (game-launch.ts).
 */

/** Rocket League's catalog namespace and AppName on Epic. */
export const RL_EPIC_NAMESPACE = "9773aa1aa54f4f7b80e44bef04986cea";
export const RL_EPIC_APP_NAME = "Sugar";

export interface EpicInstall {
  /** The install folder, when the launcher says. */
  dir?: string;
  namespace?: string;
  itemId?: string;
  appName?: string;
  displayName?: string;
}

const isRocketLeague = (i: EpicInstall) =>
  i.appName === RL_EPIC_APP_NAME || i.namespace === RL_EPIC_NAMESPACE || /rocket league/i.test(i.displayName ?? "");

/** Installs listed in the legacy launcher's manifests. */
export function legacyEpicInstalls(env: NodeJS.ProcessEnv): EpicInstall[] {
  const dir = join(env.ProgramData ?? "C:\\ProgramData", "Epic", "EpicGamesLauncher", "Data", "Manifests");
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".item"));
  } catch {
    return [];
  }
  const out: EpicInstall[] = [];
  for (const file of files) {
    try {
      const m = JSON.parse(readFileSync(join(dir, file), "utf8")) as Record<string, unknown>;
      const s = (k: string) => (typeof m[k] === "string" && m[k] ? (m[k] as string) : undefined);
      out.push({ dir: s("InstallLocation"), namespace: s("CatalogNamespace"), itemId: s("CatalogItemId"), appName: s("AppName"), displayName: s("DisplayName") });
    } catch {
      // Not a manifest we can read.
    }
  }
  return out;
}

/** Complete installs from the rebuilt launcher's installations.jsonl text. */
export function parseEpicInstallations(text: string): EpicInstall[] {
  const latest = new Map<string, Record<string, unknown>>();
  const wasComplete = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (typeof row.installationId !== "string") continue;
      latest.set(row.installationId, row);
      if (row.complete === true) wasComplete.add(row.installationId);
    } catch {
      // A line cut off mid-write.
    }
  }
  const out: EpicInstall[] = [];
  for (const [id, row] of latest) {
    const updating = row.complete === false && row.pendingVersion !== undefined && wasComplete.has(id);
    if (row.complete !== true && !updating) continue;
    const s = (k: string) => (typeof row[k] === "string" && row[k] ? (row[k] as string) : undefined);
    out.push({ dir: s("dir"), namespace: s("namespace"), itemId: s("itemId"), appName: s("artifactId") });
  }
  return out;
}

/** Installs listed by the rebuilt launcher. */
export function eglv2Installs(env: NodeJS.ProcessEnv): EpicInstall[] {
  const local = env.LOCALAPPDATA ?? (env.USERPROFILE ? join(env.USERPROFILE, "AppData", "Local") : undefined);
  if (!local) return [];
  try {
    return parseEpicInstallations(readFileSync(join(local, "com.epicgames.eglv2", "installations.jsonl"), "utf8"));
  } catch {
    return [];
  }
}

/** Rocket League as either Epic launcher lists it: the rebuilt one first, then the legacy one. */
export function epicRocketLeague(env: NodeJS.ProcessEnv = process.env): EpicInstall[] {
  return [...eglv2Installs(env), ...legacyEpicInstalls(env)].filter(isRocketLeague);
}
