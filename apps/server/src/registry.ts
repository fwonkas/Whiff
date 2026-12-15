import { join } from "node:path";
import { createApi, StatsDb, StatsService } from "@rl/collector";
import type { ReplayAnalysisResponse, SettingsResponse } from "@rl/api-contract";
import { applyKeep } from "./keep.ts";
import { ensureSyncTables } from "./sync.ts";

/** One user's data: their own database, and the API over it. Nothing here is shared between users. */
export interface UserData {
  dir: string;
  /** Where this user's finished raw recordings are kept. */
  recordingsDir: string;
  /** Where this user's replay files are kept (named <replayId>.replay). */
  replaysDir: string;
  db: StatsDb;
  service: StatsService;
  api: ReturnType<typeof createApi>;
}

/** What the dashboard needs to know about this server: it has no game and no settings file. */
export const SERVER_SETTINGS: SettingsResponse = {
  replayLeadSeconds: 10,
  canLaunchGame: false,
  canQuitGame: false,
  replayAgainShortcut: null,
  ballchasing: false,
  server: true,
};

/** A match's replay analysis, as the desktop app computed it and pushed it. The service has no replay files of its own to analyze yet. */
export function analysisFor(service: StatsService, db: StatsDb, sessionId: string): ReplayAnalysisResponse | null {
  const s = service.session(sessionId);
  if (!s) return null;
  const guid = s.matchGuid?.toUpperCase();
  if (s.kind !== "match" || !guid) return { state: "no-replay" };
  const row = db.replayAnalysis(guid);
  if (row?.analysis) return { state: "ready", replayId: row.replayId, analysis: row.analysis };
  if (row?.error) return { state: "failed", replayId: row.replayId, error: row.error };
  return { state: "no-replay" };
}

/**
 * Opens each user's database the first time they need it. A user's data lives
 * in `<dataDir>/users/<id>/` (whiff.db, then recordings/ and replays/), so what
 * one user can see is limited by which database is opened, not by a filter.
 */
export class UserRegistry {
  private open = new Map<string, UserData>();
  private listeners = new Set<(userId: string) => void>();
  /** Someone ticked "Keep replay on server" (here or on another device): the service may need to fetch it. */
  onKeep: ((userId: string) => void) | null = null;

  /**
   * `storageDir`, when given, holds the big files apart from the databases:
   * `<storageDir>/recordings/<userId>/` and `<storageDir>/replays/<userId>/`
   * (a bigger or network disk, say). Without it they sit in the user's own folder.
   */
  constructor(
    private readonly dataDir: string,
    private readonly storageDir: string | null = null,
  ) {}

  recordingsDirOf(userId: string): string {
    return this.storageDir ? join(this.storageDir, "recordings", userId) : join(this.dirOf(userId), "recordings");
  }

  replaysDirOf(userId: string): string {
    return this.storageDir ? join(this.storageDir, "replays", userId) : join(this.dirOf(userId), "replays");
  }

  dirOf(userId: string): string {
    return join(this.dataDir, "users", userId);
  }

  get(userId: string): UserData {
    let u = this.open.get(userId);
    if (!u) {
      const dir = this.dirOf(userId);
      const db = new StatsDb(join(dir, "whiff.db"));
      db.fields.device = "web";
      const service = new StatsService(db, { replayDirs: [this.replaysDirOf(userId)], hostedReplays: true });
      const api = createApi({ service, gameConnected: () => false, settings: () => SERVER_SETTINGS, analysis: (id) => analysisFor(service, db, id),
        replayKeep: (guid, keep) => {
          db.setKeepOnService(guid, keep);
          applyKeep(u!, guid, keep);
          if (keep) this.onKeep?.(userId);
        },
      });
      this.open.set(userId, (u = { dir, recordingsDir: this.recordingsDirOf(userId), replaysDir: this.replaysDirOf(userId), db, service, api }));
      ensureSyncTables(u);
      db.onRemoteKeep = (guid, keep) => {
        applyKeep(u!, guid, keep);
        if (keep) this.onKeep?.(userId);
      };
      service.onChange(() => this.listeners.forEach((fn) => fn(userId)));
      void service.warm();
    }
    return u;
  }

  /** Called when something a user's dashboard shows may have changed (a sync, an edit). */
  onChange(fn: (userId: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Users whose data is open right now (they have a dashboard or a device connected). */
  opened(): string[] {
    return [...this.open.keys()];
  }

  close(): void {
    for (const u of this.open.values()) u.db.close();
    this.open.clear();
  }
}
