import { listSavedReplays, BallchasingClient, BallchasingError, fetchMissingReplays } from "@rl/collector";
import type { ServiceBallchasing } from "@rl/api-contract";
import { adoptReplay, replayDir } from "./replays.ts";
import type { UserRegistry } from "./registry.ts";
import type { BallchasingTokens } from "./secrets.ts";

/** A match ballchasing didn't have is asked about again after this long (they may upload it later). */
const RETRY_MS = 6 * 3_600_000;
/** After "Keep replay on server" is ticked, the desktop app gets this long to send its own file first. */
const GRACE_MS = 2 * 60_000;
const EVERY_MS = 30 * 60_000;

export interface JobOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  graceMs?: number;
  log?: (m: string) => void;
}

/**
 * Downloads, with the user's own ballchasing token, the replays they ticked
 * "Keep replay on server" for when no file is on the service. The desktop app
 * sends its own copy when it has one, so this waits a little after the tick and
 * only asks ballchasing for what is still missing. One run at a time per user.
 */
export class BallchasingJob {
  private running = new Map<string, Promise<void>>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private status = new Map<string, Omit<ServiceBallchasing, "set">>();
  private interval: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly registry: UserRegistry,
    private readonly tokens: BallchasingTokens,
    private readonly opts: JobOptions = {},
  ) {}

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  statusOf(userId: string): ServiceBallchasing {
    return { set: this.tokens.has(userId), ...(this.status.get(userId) ?? { lastRunAt: null, lastFound: 0, lastError: null }) };
  }

  /** Look for this user's kept replays soon (after the desktop app's grace period). */
  schedule(userId: string, delayMs = this.opts.graceMs ?? GRACE_MS): void {
    if (this.timers.has(userId) || !this.tokens.has(userId)) return;
    const t = setTimeout(() => {
      this.timers.delete(userId);
      void this.runFor(userId);
    }, delayMs);
    t.unref();
    this.timers.set(userId, t);
  }

  start(everyMs = EVERY_MS): void {
    this.interval ??= setInterval(() => void this.tick(), everyMs);
    this.interval.unref();
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  async tick(): Promise<void> {
    for (const id of this.registry.opened()) await this.runFor(id);
  }

  runFor(userId: string): Promise<void> {
    const prev = this.running.get(userId);
    if (prev) return prev;
    const p = this.run(userId).finally(() => this.running.delete(userId));
    this.running.set(userId, p);
    return p;
  }

  private async run(userId: string): Promise<void> {
    const token = this.tokens.get(userId);
    if (!token) return;
    const log = this.opts.log ?? (() => {});
    const data = this.registry.get(userId);
    const dir = replayDir(data);
    const have = new Set(listSavedReplays([dir]).flatMap((r) => (r.matchGuid ? [r.matchGuid.toUpperCase()] : [])));
    const now = this.now();
    const missing = data.db.liveMatchesForReplays().filter((m) => {
      if (data.db.keepOnService(m.matchGuid) !== true || have.has(m.matchGuid)) return false;
      const checked = data.db.ballchasingCheck(m.matchGuid);
      return !checked || checked.found || now - checked.checkedAt > RETRY_MS;
    });
    if (!missing.length) return;
    log(`ballchasing: looking for ${missing.length} kept replay(s)`);
    try {
      const outcomes = await fetchMissingReplays(new BallchasingClient(token, this.opts.fetch), missing, dir, { sleep: this.opts.sleep });
      const guidOf = new Map(missing.map((m) => [m.sessionId, m.matchGuid]));
      let found = 0;
      for (const o of outcomes) {
        const guid = guidOf.get(o.sessionId);
        if (guid) data.db.recordBallchasingCheck(guid, o.ok);
        if (o.ok) {
          found++;
          adoptReplay(data, o.replayId, () => this.now());
        }
      }
      this.status.set(userId, { lastRunAt: this.now(), lastFound: found, lastError: null });
      log(`ballchasing: downloaded ${found} of ${missing.length}`);
    } catch (e) {
      const error = e instanceof BallchasingError ? e.message : `couldn't reach ballchasing (${String(e)})`;
      this.status.set(userId, { lastRunAt: this.now(), lastFound: 0, lastError: error });
      log(`ballchasing: ${error}`);
    }
  }
}
