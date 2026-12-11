import { ApiError, createSyncClient, SYNC_SCHEMA_VERSION, type SyncClient, type SyncStatus, type SyncTestResponse } from "@rl/api-contract";
import type { StatsDb } from "./db.ts";
import { pushGameData } from "./sync-push.ts";
import type { SavedReplay } from "./replay-files.ts";
import { pushRecordings } from "./sync-recordings.ts";
import { syncReplays } from "./sync-replays.ts";

export type { SyncStatus } from "@rl/api-contract";

export interface SyncSettings {
  /** The service's address, e.g. https://whiff.example.com */
  url: string;
  /** A device token with the sync scope. */
  token: string;
}

export interface SyncAgentOptions {
  db: StatsDb;
  /** Read at each round, so a changed address or token applies without a restart. Null: sync is off. */
  settings: () => SyncSettings | null;
  /** The known teammates in the settings, sent once with the first sync (later changes go as edits). */
  knownTeammates?: () => string[];
  /** The folder of raw recordings to back up; null (or `enabled: false`) leaves them alone. */
  recordings?: () => { dir: string; enabled: boolean } | null;
  /** The saved replays on this PC, and whether to send them all (the switch); a match marked "keep" is sent either way. */
  replays?: () => { saved: SavedReplay[]; all: boolean } | null;
  /** What the service holds of the replays changed: refresh the status the dashboard shows. */
  onReplaysChanged?: () => void;
  /** Edits from the service were written: refresh what the app shows. */
  onRemoteChange?: () => void;
  fetch?: typeof fetch;
  log?: (message: string) => void;
  now?: () => number;
  /** How often to ask the service for edits (default 30 s). */
  pullEvery?: number;
}

const RETRY_MIN = 15_000;
const RETRY_MAX = 10 * 60_000;
/** After a change, wait this long (so one edit's burst of changes goes in one round). */
const EDIT_DELAY = 500;
const DATA_DELAY = 20_000;

/**
 * Keeps the desktop app and a Whiff service in step: game data goes up (new
 * and changed matches, replay analyses, deleted matches), edits to notes,
 * tags and stars go both ways. Calls to the service happen one round at a
 * time; a failed round is retried with a growing wait, and nothing is lost
 * meanwhile (queued edits stay queued, and the next round sends what changed).
 */
/** The list of replays the service holds is re-read at least this often. */
const REPLAY_REFRESH_MS = 5 * 60_000;

export class SyncAgent {
  private readonly db: StatsDb;
  private readonly log: (m: string) => void;
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private again = false;
  private dueAt = 0;
  /** `<address>|<user>` of the last successful round: names the cursor the listener follows. */
  private server: string | null = null;
  private listening = false;
  private recordingsDirty = true;
  private replaysDirty = true;
  private sendingReplays = false;
  private replaysRefreshedAt = 0;
  private uploading = false;
  private stopped = true;
  /** stop() was called: transfers in flight end between files. (An agent used only through syncNow never starts.) */
  private cancelled = false;
  private failures = 0;
  private dataDirty = true;
  private current: SyncStatus = { state: "off", queued: 0 };
  private listeners = new Set<(s: SyncStatus) => void>();

  constructor(private readonly opts: SyncAgentOptions) {
    this.db = opts.db;
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
    const fields = this.db.fields;
    let id = fields.state("device");
    if (!id) {
      id = `pc-${Math.random().toString(16).slice(2, 10)}`;
      fields.setState("device", id);
    }
    fields.device = id;
  }

  status(): SyncStatus {
    return { ...this.current, queued: this.db.fields.pending(1000).length };
  }

  onStatus(fn: (s: SyncStatus) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  start(): void {
    this.stopped = false;
    this.cancelled = false;
    this.schedule(0);
    void this.listen();
  }

  stop(): void {
    this.stopped = true;
    this.cancelled = true;
    this.server = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** The settings changed (address, token, switched on or off): run a round now. */
  settingsChanged(): void {
    this.failures = 0;
    this.dataDirty = true;
    this.recordingsDirty = true;
    this.replaysDirty = true;
    if (!this.stopped) this.schedule(0);
  }

  /** Something I edit changed here: send it soon. */
  editsChanged(): void {
    if (!this.stopped) this.schedule(EDIT_DELAY);
  }

  /** A recording was finished (or the setting was switched on): back it up soon. */
  recordingsChanged(): void {
    this.recordingsDirty = true;
    if (!this.stopped) this.schedule(DATA_DELAY);
  }

  /** A replay was saved, or the choice of which to keep changed: look again soon. */
  replaysChanged(): void {
    this.replaysDirty = true;
    if (!this.stopped) this.schedule(DATA_DELAY);
  }

  /** Match data changed here (a session was saved): send it soon. */
  dataChanged(): void {
    this.dataDirty = true;
    if (!this.stopped) this.schedule(DATA_DELAY);
  }

  /** Run a round now and wait for it. */
  async syncNow(): Promise<SyncStatus> {
    this.failures = 0;
    await this.round();
    return this.status();
  }

  /**
   * Keeps a request open on the service that returns when someone else edits
   * something, and then runs a round, so a browser edit shows here in about a
   * second instead of at the next 30 s check.
   */
  private async listen(): Promise<void> {
    if (this.listening) return;
    this.listening = true;
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      while (!this.stopped) {
        let settings: SyncSettings | null = null;
        try {
          settings = this.opts.settings();
        } catch {
          // unreadable settings: wait
        }
        if (!settings?.url || !settings.token || !this.server || this.failures || this.running) {
          await pause(3_000);
          continue;
        }
        const key = `cursor:${this.server}`;
        const cursor = Number(this.db.fields.state(key) ?? 0);
        try {
          const page = await createSyncClient(settings.url, settings.token, this.opts.fetch).changes(cursor, 500, 25);
          if (this.stopped) break;
          if (page.changes.some((c) => c.device !== this.db.fields.device)) await this.round();
          else if (page.changes.length) this.db.fields.setState(key, String(page.last)); // only my own edits coming back
        } catch {
          await pause(10_000); // the regular rounds report the trouble
        }
      }
    } finally {
      this.listening = false;
    }
  }

  private schedule(ms: number): void {
    const due = this.now() + ms;
    if (this.timer && this.dueAt <= due) return; // a round is already due, as soon or sooner
    if (this.timer) clearTimeout(this.timer);
    this.dueAt = due;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.round().finally(() => {
        if (this.stopped) return;
        const wait = this.failures ? Math.min(RETRY_MAX, RETRY_MIN * 2 ** (this.failures - 1)) : (this.opts.pullEvery ?? 30_000);
        this.schedule(wait);
      });
    }, ms);
    this.timer.unref?.();
  }

  private set(s: Partial<SyncStatus>): void {
    this.current = { ...this.current, ...s };
    const full = this.status();
    for (const fn of this.listeners) fn(full);
  }

  private async round(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    let settings: SyncSettings | null = null;
    try {
      settings = this.opts.settings();
    } catch {
      // an unreadable settings file: treated as no sync until it is fixed
    }
    if (!settings?.url || !settings.token) {
      this.failures = 0;
      this.set({ state: "off", error: undefined, firstPush: undefined });
      return;
    }
    this.running = true;
    this.set({ state: "syncing", error: undefined });
    try {
      const client = createSyncClient(settings.url, settings.token, this.opts.fetch);
      await this.sync(client, settings);
      void this.backUpRecordings(client);
      void this.sendReplays(client);
      this.failures = 0;
      this.set({ state: "idle", error: undefined, lastSyncAt: this.now(), firstPush: undefined });
    } catch (e) {
      this.failures++;
      const error = describeError(e);
      this.log(`sync: ${error}`);
      this.set({ state: "error", error, firstPush: undefined });
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.schedule(0);
      }
    }
  }

  /** In the background like the recordings: refreshes what the service holds, then sends the replays it should have. */
  private async sendReplays(client: SyncClient): Promise<void> {
    const where = this.opts.replays?.();
    // Even with nothing new, what the service holds is looked at now and then: a copy removed in the browser must stop counting as a backup.
    if (!where || this.sendingReplays || (!this.replaysDirty && this.now() - this.replaysRefreshedAt < REPLAY_REFRESH_MS)) return;
    this.sendingReplays = true;
    this.replaysRefreshedAt = this.now();
    this.replaysDirty = false;
    try {
      const report = await syncReplays({
        db: this.db,
        client,
        saved: where.saved,
        all: where.all,
        log: this.log,
        progress: (done, total) => this.set({ replays: total ? { done, total } : undefined }),
        cancelled: () => this.cancelled,
      });
      if (report.sent) {
        this.log(`sync: sent ${report.sent} replay${report.sent === 1 ? "" : "s"}`);
      }
      if (report.failed.length) {
        this.log(`sync: ${report.failed.length} replay(s) didn't go up (${report.failed[0]!.reason}); trying again later`);
        this.replaysDirty = true;
      }
    } catch (e) {
      this.replaysDirty = true;
      this.log(`sync: replays: ${describeError(e)}`);
    } finally {
      this.sendingReplays = false;
      this.set({ replays: undefined });
      this.opts.onReplaysChanged?.(); // what the service holds may have changed
    }
  }

  /** In the background, so a long upload never holds up edits: finished recordings the service doesn't have yet. */
  private async backUpRecordings(client: SyncClient): Promise<void> {
    const where = this.opts.recordings?.();
    if (!where?.enabled || this.uploading || !this.recordingsDirty) return;
    this.uploading = true;
    this.recordingsDirty = false;
    try {
      const report = await pushRecordings({
        dir: where.dir,
        client,
        log: this.log,
        progress: (done, total) => this.set({ recordings: total ? { done, total } : undefined }),
        cancelled: () => this.cancelled,
      });
      if (report.sent) this.log(`sync: backed up ${report.sent} recording${report.sent === 1 ? "" : "s"}`);
      if (report.failed.length) {
        this.log(`sync: ${report.failed.length} recording(s) didn't go up (${report.failed[0]!.reason}); trying again later`);
        this.recordingsDirty = true;
      }
    } catch (e) {
      this.recordingsDirty = true;
      this.log(`sync: recordings: ${describeError(e)}`);
    } finally {
      this.uploading = false;
      this.set({ recordings: undefined });
    }
  }

  private async sync(client: SyncClient, settings: SyncSettings): Promise<void> {
    const fields = this.db.fields;
    const hello = await client.hello();
    if (hello.schemaVersion !== SYNC_SCHEMA_VERSION)
      throw new Error(`the service speaks sync version ${hello.schemaVersion} and this app ${SYNC_SCHEMA_VERSION}: update whichever is older`);
    const server = `${settings.url.replace(/\/+$/, "")}|${hello.username}`;
    this.server = server;
    this.set({ username: hello.username, storage: hello.storage });

    // The first time with this service: everything goes up, and what I've already edited is given its first versions.
    const firstKey = `first:${server}`;
    const first = fields.state(firstKey) === null;
    if (first) {
      const teammates = this.opts.knownTeammates?.() ?? [];
      fields.seed([...this.db.userFields(), ...(teammates.length ? [{ key: "setting:knownTeammates", value: [...new Set(teammates)].sort() }] : [])]);
    }

    // Game data, then edits (a note on a match needs the match there), then what the others edited.
    if (first || this.dataDirty) {
      const since = first ? undefined : Number(fields.state(`pushed:${server}`) ?? 0) - 10 * 60_000;
      const startedAt = this.now();
      const report = await pushGameData(this.db, {
        server: settings.url,
        token: settings.token,
        fetch: this.opts.fetch,
        since: since !== undefined && since > 0 ? since : undefined,
        log: this.log,
        progress: first ? (done, total) => this.set({ firstPush: { done, total } }) : undefined,
      });
      if (report.sessions.failed.length) throw new Error(`${report.sessions.failed.length} matches didn't go up: ${report.sessions.failed[0]!.reason}`);
      fields.setState(`pushed:${server}`, String(startedAt));
      fields.setState(firstKey, String(startedAt));
      this.dataDirty = false;
    }

    for (;;) {
      const batch = fields.pending(500);
      if (!batch.length) break;
      await client.putEdits({ changes: batch });
      fields.markSent(batch);
    }

    const cursorKey = `cursor:${server}`;
    let cursor = Number(fields.state(cursorKey) ?? 0);
    if (hello.fieldSeq !== undefined && cursor > hello.fieldSeq) cursor = 0; // the service started its log over
    let changed = false;
    for (;;) {
      const page = await client.changes(cursor);
      if (page.changes.length) {
        const r = this.db.applyRemote(page.changes);
        if (r.applied) changed = true;
      }
      cursor = page.last;
      fields.setState(cursorKey, String(cursor));
      if (!page.more) break;
    }
    if (changed) this.opts.onRemoteChange?.();
  }
}

function describeError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "the service didn't accept the token (revoked, or for another account?)";
    if (e.status === 403) return "the token isn't a sync token";
    return `the service answered ${e.status}: ${e.message.slice(0, 200)}`;
  }
  const msg = e instanceof Error ? e.message : String(e);
  return /fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|timed out|network/i.test(msg) ? `couldn't reach the service (${msg})` : msg;
}

/** "Test connection": who the token is for, without changing anything. */
export async function testSyncConnection(url: string, token: string, fetchImpl?: typeof fetch): Promise<SyncTestResponse> {
  try {
    const hello = await createSyncClient(url, token, fetchImpl).hello();
    if (hello.schemaVersion !== SYNC_SCHEMA_VERSION)
      return { ok: false, reason: `the service speaks sync version ${hello.schemaVersion} and this app ${SYNC_SCHEMA_VERSION}: update whichever is older` };
    return { ok: true, username: hello.username, sessions: hello.sessions };
  } catch (e) {
    return { ok: false, reason: describeError(e) };
  }
}
