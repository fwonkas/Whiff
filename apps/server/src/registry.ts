import { join } from "node:path";
import { createApi, StatsDb, StatsService } from "@rl/collector";
import type { SettingsResponse } from "@rl/api-contract";

/** One user's data: their own database, and the API over it. Nothing here is shared between users. */
export interface UserData {
  dir: string;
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

/**
 * Opens each user's database the first time they need it. A user's data lives
 * in `<dataDir>/users/<id>/` (whiff.db, then recordings/ and replays/), so what
 * one user can see is limited by which database is opened, not by a filter.
 */
export class UserRegistry {
  private open = new Map<string, UserData>();
  private listeners = new Set<(userId: string) => void>();

  constructor(private readonly dataDir: string) {}

  dirOf(userId: string): string {
    return join(this.dataDir, "users", userId);
  }

  get(userId: string): UserData {
    let u = this.open.get(userId);
    if (!u) {
      const dir = this.dirOf(userId);
      const db = new StatsDb(join(dir, "whiff.db"));
      const service = new StatsService(db, { replayDirs: [join(dir, "replays")] });
      const api = createApi({ service, gameConnected: () => false, settings: () => SERVER_SETTINGS });
      this.open.set(userId, (u = { dir, db, service, api }));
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
