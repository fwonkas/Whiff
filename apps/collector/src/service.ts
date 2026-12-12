import type { z } from "zod";
import type {
  SessionReplay,
  DetailGoal,
  DetailTouch,
  FreeplayItem,
  FreeplayQuery,
  FreeplayResponse,
  PlayerListItem,
  PlayerResponse,
  PlayersResponse,
  Pack,
  PlaySessionItem,
  PlaySessionsQuery,
  PlaySessionsResponse,
  PracticeItem,
  ReviewResponse,
  Record3,
  SessionDetailResponse,
  SessionListItem,
  SessionsQuery,
  SummaryQuery,
  TrendsResponse,
  TrendsQuery,
} from "@rl/api-contract";
import type { Session } from "@rl/domain";
import {
  matchSetStats,
  replaySetStats,
  wasMvp,
  attackUp,
  groupPlaySessions,
  matchMetrics,
  type PlaySessionGroup,
  practiceSpeed,
  practiceSummary,
  SHORT_FREEPLAY_SECONDS,
  speedPercent,
  WARMUP_SECONDS,
  warmupSplit,
  type FreeplaySummary,
  type WarmupEntry,
  type MatchMetrics,
  type PlayerReplayMetrics,
  statSeries,
  TREND_STAT_KEYS,
  TREND_STATS,
  trendSplits,
  type TrendMatch,
  type TrendStat,
  winsVsLosses,
} from "@rl/metrics";
import { nonStandardPlaylists, isNonStandard, PLAYLISTS } from "@rl/schema";

/** Online Freeplay: freeplay with others in the lobby. */
const ONLINE_FREEPLAY = 73;
/** Local hour and weekday (0 Monday) of a time, in a time zone (the server's when none or unknown). */
function localTime(tz: string | undefined): (at: number) => { hour: number; weekday: number } {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23", weekday: "short" });
  } catch {
    fmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", weekday: "short" });
  }
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return (at) => {
    const parts = fmt.formatToParts(at);
    return { hour: Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24, weekday: days.indexOf(parts.find((p) => p.type === "weekday")?.value ?? "Mon") };
  };
}

/** Ranked 1s, 2s and 3s: not the ranked extra modes. */
const isRankedStandard = (playlistId: number | null) => playlistId !== null && PLAYLISTS[playlistId]?.ranked === true && !PLAYLISTS[playlistId]?.nonStandard;

/** The Tournament playlist: kept out of team-size filters, with a chip of its own. */
const TOURNAMENT = 34;
import type { SessionFilter, StatsDb } from "./db.ts";
import { listSavedReplays, MATCH_HISTORY_DAYS, MATCH_HISTORY_SIZE, matchHistoryRisk } from "./replay-files.ts";
import { readReplayHeader } from "./replay-header.ts";
import { enrichFromReplay } from "./replays.ts";

/**
 * Reads for the API. Sessions never change after they're saved (only the
 * pack code and note, which live on the row and are read fresh), so whole
 * sessions and their metrics are cached in memory.
 */
export class StatsService {
  private cache = new Map<string, { session: Session; metrics: MatchMetrics | null }>();
  private listeners = new Set<() => void>();

  constructor(
    readonly db: StatsDb,
    private readonly options: {
      practiceGameSpeed?: number | null;
      replayDirs?: string[];
      matchHistoryWarn?: number;
      /** This is a Whiff service: the replay files it lists are on the service. */
      hostedReplays?: boolean;
      /** The desktop app's view of the replay files the service holds; null when no service is set up. */
      serviceReplays?: () => ReadonlyMap<string, number> | null;
  /** The service's replay file for each match GUID, when there is a service. */
  serviceGuids?: () => ReadonlyMap<string, string> | null;
    } = {},
  ) {}

  /**
   * Call after saving a session so the next read sees it. A saved replay also
   * changes the match it belongs to (enriched, or rebuilt from the replay).
   */
  /** Settings changed: the practice speed fallback or the replay folders. Cached results are dropped. */
  configure(options: {
      practiceGameSpeed?: number | null;
      replayDirs?: string[];
      matchHistoryWarn?: number;
      /** This is a Whiff service: the replay files it lists are on the service. */
      hostedReplays?: boolean;
      /** The desktop app's view of the replay files the service holds; null when no service is set up. */
      serviceReplays?: () => ReadonlyMap<string, number> | null;
    }): void {
    Object.assign(this.options, options);
    this.invalidateAll();
  }

  invalidateAll(): void {
    this.cache.clear();
    this.replayCache = null;
    this.myReplayCache = null;
    this.changed();
  }

  /** Replay files changed (downloaded, deleted, analyzed) or ballchasing was asked. */
  invalidateReplayStatus(): void {
    this.replayCache = null;
    this.myReplayCache = null;
    this.changed();
  }

  /**
   * Called whenever what the API returns may have changed (every invalidate
   * does): the collector tells open dashboards to fetch again.
   */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Something outside the cached sessions changed (a player's note or tags): tell open dashboards. */
  notifyChanged(): void {
    this.changed();
  }

  private changed(): void {
    for (const l of this.listeners) l();
  }

  private myReplayCache: Map<string, PlayerReplayMetrics> | null = null;
  private myReplayMetrics(): Map<string, PlayerReplayMetrics> {
    return (this.myReplayCache ??= this.db.myReplayMetrics());
  }

  private replayCache: { at: number; byId: Map<string, SessionReplay> } | null = null;

  /**
   * Every match's replay status: the file in the replays folder (by the
   * header's match GUID), else the game's Match History (the 20 newest online
   * matches of the last 30 days), else missing. Cached for a few seconds,
   * because it reads every replay file's header.
   */
  replayStatus(): Map<string, SessionReplay> {
    const now = Date.now();
    if (this.replayCache && now - this.replayCache.at < 5_000) return this.replayCache.byId;
    const saved = new Map(listSavedReplays(this.options.replayDirs ?? []).flatMap((r) => (r.matchGuid ? [[r.matchGuid, r.replayId] as const] : [])));
    const played = this.db.playedMatches();
    const fast = this.db.fastPlaybackGuids();
    const live = this.db.liveMatchGuids();
    const noUpload = this.db.notOnBallchasing();
    const held = this.options.serviceReplays?.();
    const serviceFiles = held ? Object.fromEntries(held) : null;
    const serviceByGuid = held ? this.options.serviceGuids?.() : null;
    const dayMs = 86_400_000;
    const online = this.db.liveOnlineMatches();
    const history = online
      .filter((m) => now - m.endedAt <= MATCH_HISTORY_DAYS * dayMs)
      .sort((a, b) => b.endedAt - a.endedAt)
      .slice(0, MATCH_HISTORY_SIZE);
    const position = new Map(history.map((m, i) => [m.id, { i: i + 1, endedAt: m.endedAt }]));
    const risk = new Set(matchHistoryRisk(online, new Set(saved.keys()), now, this.options.matchHistoryWarn).atRisk.map((m) => m.id));
    const byId = new Map<string, SessionReplay>();
    for (const [id, guid] of this.db.matchGuids()) {
      const file = saved.get(guid) ?? null;
      const pos = position.get(id);
      const state = file ? "saved" : pos ? "in-history" : "missing";
      byId.set(id, {
        state,
        replayId: file ?? (played.get(guid) || null),
        played: played.has(guid),
        playedFast: fast.has(guid) && !live.has(guid),
        history: state === "in-history" && pos ? { position: pos.i, daysLeft: Math.max(0, Math.ceil(MATCH_HISTORY_DAYS - (now - pos.endedAt) / dayMs)), atRisk: risk.has(id) } : null,
        notOnBallchasing: noUpload.has(guid),
        onService: this.options.hostedReplays ? !!file : serviceFiles ? (file ?? played.get(guid) ?? "").toUpperCase() in serviceFiles || !!serviceByGuid?.has(guid) : null,
        keep: this.db.keepOnService(guid) ?? null,
        matchGuid: guid,
      });
    }
    this.replayCache = { at: now, byId };
    return byId;
  }

  invalidate(id: string, matchGuid?: string | null): void {
    this.changed();
    this.cache.delete(id);
    // A new or replaced match can bring my numbers from an analysis already there.
    this.myReplayCache = null;
    if (matchGuid) {
      for (const [key, hit] of this.cache) if (hit.session.matchGuid === matchGuid) this.cache.delete(key);
    }
  }

  /** My replay-analysis numbers over the won or lost matches here, from those with an analyzed replay. */
  private replayStats(all: MatchMetrics[]) {
    const decided = all.filter((m) => m.outcome === "win" || m.outcome === "loss");
    const mine = this.myReplayMetrics();
    return replaySetStats(
      decided.map((m) => mine.get(m.sessionId)).filter((p) => p !== undefined),
      decided.length,
    );
  }

  /** A recorded session, as the metrics see it. */
  session(id: string): Session | null {
    return this.get(id)?.session ?? null;
  }

  /**
   * Load every session into the cache a few at a time, yielding between
   * batches, so the first page load finds them ready instead of loading them
   * all at once (the desktop app's server shares its process with the tray
   * and windows, which can't respond meanwhile). Newest first.
   */
  async warm(batch = 20): Promise<number> {
    const ids = this.db.listSessionIds({}).map((r) => r.id);
    for (let i = 0; i < ids.length; i += batch) {
      for (const id of ids.slice(i, i + batch)) this.get(id);
      await new Promise((r) => setImmediate(r));
    }
    return ids.length;
  }

  private get(id: string) {
    let hit = this.cache.get(id);
    if (!hit) {
      let session = this.db.loadSession(id);
      if (!session) return null;
      if (session.kind === "match" && session.source === "live" && session.matchGuid) {
        const replay = this.db.bestReplay(session.matchGuid);
        if (replay) session = enrichFromReplay(session, replay);
      }
      hit = { session, metrics: matchMetrics(session) };
      this.cache.set(id, hit);
    }
    return hit;
  }

  private filter(q: Partial<SessionsQuery>): SessionFilter {
    const kinds: SessionFilter["kinds"] =
      q.with !== undefined || q.teamSize !== undefined || q.kind === "match"
        ? ["match"]
        : q.kind === "practice"
          ? ["freeplay", "training"]
          : undefined;
    const playlistIds = q.playlist !== undefined ? [q.playlist] : undefined;
    return {
      kinds,
      playlistIds,
      // A team-size filter means standard play: extra modes and tournaments have chips of their own.
      excludePlaylistIds: q.teamSize !== undefined && q.playlist === undefined ? [...nonStandardPlaylists(), TOURNAMENT] : undefined,
      outcome: q.result === "win" || q.result === "loss" ? q.result : undefined,
      teamSize: q.teamSize,
      partied: q.with === undefined ? undefined : q.with === "party",
      starred: q.starred || undefined,
      since: q.since,
      until: q.until,
      before: q.before,
      limit: q.limit,
    };
  }

  private pack(code: string | null): Pack | null {
    if (!code) return null;
    return this.db.packs().find((p) => p.code === code) ?? { code, name: code, type: "offense" };
  }

  /**
   * Play sessions, oldest first, with each session's group and each match's
   * place in it. Recomputed per request: a few hundred rows, and new sessions
   * and game quits both change the grouping.
   */
  private playSessionIndex() {
    const times = this.db.sessionTimes();
    const groups = groupPlaySessions(times, this.db.quitTimes());
    const groupOf = new Map<string, PlaySessionGroup>();
    const position = new Map<string, number>();
    const kindOf = new Map(times.map((t) => [t.id, t.kind]));
    for (const g of groups) {
      let n = 0;
      for (const id of g.sessionIds) {
        groupOf.set(id, g);
        if (kindOf.get(id) === "match") position.set(id, ++n);
      }
    }
    return { groups, groupOf, position };
  }

  listItem(id: string, index = this.playSessionIndex()): SessionListItem | null {
    const hit = this.get(id);
    const row = this.db.sessionRow(id);
    if (!hit || !row || hit.session.kind === "replay") return null;
    const s = hit.session;
    const me = s.players.find((p) => p.isMe);
    const m = hit.metrics;
    return {
      id: s.id,
      kind: s.kind as SessionListItem["kind"],
      startedAt: s.startedAt,
      durationSeconds: (s.endedAt - s.startedAt) / 1000,
      playlistId: s.playlistId,
      playlistName: s.playlistId !== null ? (PLAYLISTS[s.playlistId]?.name ?? null) : null,
      arena: s.arena,
      outcome: s.outcome,
      goalsFor: m?.goalsFor ?? null,
      goalsAgainst: m?.goalsAgainst ?? null,
      overtime: s.overtime,
      forfeit: s.forfeit,
      leftSettled: s.leftSettled ?? false,
      teammatesLeft: s.teammatesLeft ?? false,
      starred: !!row.starred,
      source: s.source,
      partied: s.partied,
      queueWarmup: s.queueWarmup,
      ...(s.kind === "match" ? { gameSpeed: null, gameSpeedSource: null } : practiceSpeed(s, this.options.practiceGameSpeed)),
      me: me ? { ...me.stats, team: me.team } : null,
      touchShare: m?.touchShare ?? null,
      mvp: wasMvp(s),
      replay: s.kind === "match" ? (this.replayStatus().get(s.id) ?? { state: "missing", replayId: null, played: false, history: null, notOnBallchasing: false, onService: null, keep: null }) : null,
      teammates: s.players.filter((p) => p.isKnownTeammate && !p.isMe && p.team === s.myTeam).map((p) => p.name),
      tags: this.db.tagsFor(id),
      pack: this.pack(row.pack_code),
      playSessionId: index.groupOf.get(s.id)?.id ?? null,
    };
  }

  /**
   * The filters that aren't columns: MVP (from the match's stats) and the
   * replay's state (from the replay folders and Match History). Null when
   * neither is asked for.
   */
  private postFilter(q: Partial<SessionsQuery>): ((id: string) => boolean) | null {
    if (q.result !== "mvp" && !q.replay && !q.tag) return null;
    const index = this.playSessionIndex();
    const replays = q.replay ? this.replayStatus() : null;
    const tag = q.tag?.toLowerCase();
    const tagged = tag ? this.db.allSessionTags() : null;
    return (id) => {
      if (q.result === "mvp" && !this.listItem(id, index)?.mvp) return false;
      if (tag) {
        const mine = tagged!.get(id)?.some((t) => t.toLowerCase() === tag) ?? false;
        if (!mine && !this.listItem(id, index)?.teammates.some((n) => n.toLowerCase() === tag)) return false;
      }
      if (replays) {
        const saved = replays.get(id)?.state === "saved";
        if ((q.replay === "saved") !== saved) return false;
      }
      return true;
    };
  }

  sessions(q: SessionsQuery) {
    const index = this.playSessionIndex();
    // MVP and replay state aren't columns: filter the items, then page.
    const keep = this.postFilter(q);
    let rows = this.db.listSessionIds(this.filter({ ...q, kind: keep ? "match" : q.kind, limit: keep ? undefined : q.limit + 1 }));
    if (keep) rows = rows.filter((r) => keep(r.id)).slice(0, q.limit + 1);
    const page = rows.slice(0, q.limit);
    return {
      items: page.map((r) => this.listItem(r.id, index)).filter((x): x is SessionListItem => x !== null),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.startedAt ?? null) : null,
    };
  }

  /** Matches for records, trends and splits. Private matches count only when asked for by playlist. */
  /**
   * The matches the Sessions list shows for these filters (extra modes
   * included when no mode is picked, result and dates applied), as metrics.
   */
  private matchMetricsFor(q: Partial<SessionsQuery>): MatchMetrics[] {
    const keep = this.postFilter(q);
    return this.db
      .listSessionIds(this.filter({ ...q, kind: "match", limit: undefined, before: undefined }))
      .filter((r) => !keep || keep(r.id))
      .map((r) => this.get(r.id)?.metrics ?? null)
      .filter((m): m is MatchMetrics => m !== null);
  }

  /**
   * The Sessions cards and filter chips. Everything describes the matches the
   * list shows for these filters, dates included; the chip counts cover each
   * chip's own choice within the same dates, so a chip is off exactly when
   * its list would be empty or the same as All.
   */
  /** Trends and splits compare like with like: standard play only unless a mode is named. */
  private standardMetricsFor(q: Partial<SessionsQuery>): MatchMetrics[] {
    return this.matchMetricsFor(q).filter((m) => q.playlist !== undefined || !isNonStandard(m.playlistId ?? null));
  }

  /** The tag chip's menu: tags on the matches listed with every filter but the tag, known teammates' first. */
  private tagCounts(q: SummaryQuery): { tag: string; count: number; teammate: boolean }[] {
    const noTag = { ...q, tag: undefined };
    const keep = this.postFilter(noTag);
    const ids = this.db
      .listSessionIds(this.filter({ ...noTag, kind: "match", limit: undefined, before: undefined }))
      .filter((r) => !keep || keep(r.id));
    const index = this.playSessionIndex();
    const tagged = this.db.allSessionTags();
    const counts = new Map<string, { tag: string; count: number; teammate: boolean }>();
    const add = (tag: string, teammate: boolean) => {
      const key = tag.toLowerCase();
      const hit = counts.get(key);
      if (hit) {
        hit.count++;
        hit.teammate ||= teammate;
      } else counts.set(key, { tag, count: 1, teammate });
    };
    for (const r of ids) {
      const teammates = this.listItem(r.id, index)?.teammates ?? [];
      const mine = (tagged.get(r.id) ?? []).filter((t) => !teammates.some((n) => n.toLowerCase() === t.toLowerCase()));
      for (const n of teammates) add(n, true);
      for (const t of mine) add(t, false);
    }
    return [...counts.values()].sort((a, b) => Number(b.teammate) - Number(a.teammate) || b.count - a.count || a.tag.localeCompare(b.tag));
  }

  /** Everyone who has been on my team, with our record together, my tags and whether there's a note. */
  players(): PlayersResponse {
    const tags = this.db.allPlayerTags();
    const notes = new Set((this.db.db.prepare("SELECT primary_id FROM player_notes").all() as { primary_id: string }[]).map((r) => r.primary_id));
    const decided = this.matchMetricsFor({}).filter((m) => m.outcome === "win" || m.outcome === "loss");
    return {
      players: this.db.teammates().map((p) => this.playerItem(p, tags.get(p.primaryId) ?? [], notes.has(p.primaryId))),
      overall: { wins: decided.filter((m) => m.outcome === "win").length, losses: decided.filter((m) => m.outcome === "loss").length },
      tagCounts: this.db.playerTagCounts(),
    };
  }

  private playerItem(p: ReturnType<StatsDb["teammates"]>[number], tags: string[], hasNote: boolean): PlayerListItem {
    return { ...p, winRate: p.wins + p.losses ? p.wins / (p.wins + p.losses) : null, tags, hasNote };
  }

  /**
   * One player who has been on my team: our record (by team size), my
   * averages with them against my other matches of the same team sizes,
   * theirs with me, and our matches. Null for someone never on my team.
   */
  player(primaryId: string): PlayerResponse | null {
    const row = this.db.teammates().find((p) => p.primaryId === primaryId);
    if (!row) return null;
    const note = this.db.playerNote(primaryId);
    const ids = this.db.matchesWith(primaryId);
    const together = new Set(ids);
    const all = this.matchMetricsFor({});
    const decided = all.filter((m) => m.outcome === "win" || m.outcome === "loss");
    const withThem = decided.filter((m) => together.has(m.sessionId));
    const sizes = new Set(withThem.map((m) => m.teamSize));
    const without = decided.filter((m) => !together.has(m.sessionId) && sizes.has(m.teamSize));
    const avg = (xs: (number | null | undefined)[]) => {
      const v = xs.filter((x): x is number => typeof x === "number");
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    };
    const mine = (ms: typeof decided) => ({
      matches: ms.length,
      score: avg(ms.map((m) => m.me.score)),
      goals: avg(ms.map((m) => m.me.goals)),
      assists: avg(ms.map((m) => m.me.assists)),
      saves: avg(ms.map((m) => m.me.saves)),
      shots: avg(ms.map((m) => m.me.shots)),
      touchShare: avg(ms.map((m) => m.touchShare)),
    });
    const theirs = withThem.map((m) => this.get(m.sessionId)?.session.players.find((p) => p.key === primaryId)?.stats);
    const byMode = new Map<number, { teamSize: number; matches: number; wins: number; losses: number }>();
    for (const m of all) {
      if (!together.has(m.sessionId) || m.teamSize === null) continue;
      const b = byMode.get(m.teamSize) ?? { teamSize: m.teamSize, matches: 0, wins: 0, losses: 0 };
      b.matches++;
      if (m.outcome === "win") b.wins++;
      if (m.outcome === "loss") b.losses++;
      byMode.set(m.teamSize, b);
    }
    const index = this.playSessionIndex();
    return {
      player: { ...this.playerItem(row, this.db.playerTags(primaryId), note !== null), names: this.db.playerNames(primaryId), note },
      byMode: [...byMode.values()].sort((a, b) => b.matches - a.matches),
      me: {
        withThem: mine(withThem),
        without: { ...mine(without), wins: without.filter((m) => m.outcome === "win").length, losses: without.filter((m) => m.outcome === "loss").length },
      },
      them: {
        matches: theirs.filter(Boolean).length,
        score: avg(theirs.map((t) => t?.score)),
        goals: avg(theirs.map((t) => t?.goals)),
        assists: avg(theirs.map((t) => t?.assists)),
        saves: avg(theirs.map((t) => t?.saves)),
        shots: avg(theirs.map((t) => t?.shots)),
      },
      matches: ids.map((id) => this.listItem(id, index)).filter((x): x is SessionListItem => x !== null),
    };
  }

  /** Every tag of mine in use (suggestions), and the known teammates' names (automatic tags). */
  tags(): { tags: { tag: string; count: number }[]; teammates: string[] } {
    return { tags: this.db.tagCounts(), teammates: this.db.knownTeammateNames() };
  }

  /** The star chip: of the matches listed with every other filter, how many are starred. */
  private starredCounts(q: SummaryQuery): { total: number; starred: number } {
    const keep = this.postFilter(q);
    const ids = this.db
      .listSessionIds(this.filter({ ...q, starred: undefined, kind: "match", limit: undefined, before: undefined }))
      .filter((r) => !keep || keep(r.id));
    return { total: ids.length, starred: ids.filter((r) => this.db.sessionRow(r.id)?.starred).length };
  }

  summary(q: SummaryQuery) {
    const all = this.matchMetricsFor(q);
    const record = (ms: MatchMetrics[]): Record3 => ({
      wins: ms.filter((m) => m.outcome === "win").length,
      losses: ms.filter((m) => m.outcome === "loss").length,
      abandoned: ms.filter((m) => m.outcome === "abandoned").length,
    });
    const byTeamSize: Partial<Record<"1" | "2" | "3", Record3>> = {};
    for (const size of [1, 2, 3] as const) {
      const ms = all.filter((m) => m.teamSize === size);
      if (ms.length) byTeamSize[String(size) as "1" | "2" | "3"] = record(ms);
    }
    const dates = { since: q.since, until: q.until, limit: undefined, before: undefined };
    const listed = (teamSize: 1 | 2 | 3 | undefined, w?: "solo" | "party") =>
      this.db.listSessionIds(this.filter({ kind: "match", teamSize, with: w, ...dates })).length;
    const counts = (size?: 1 | 2 | 3) => ({ total: listed(size), solo: listed(size, "solo"), party: listed(size, "party") });
    const filterCounts = { all: counts(), "1": counts(1), "2": counts(2), "3": counts(3) };
    const modes = [TOURNAMENT, ...nonStandardPlaylists()]
      .map((id) => ({
        playlistId: id,
        name: PLAYLISTS[id]?.name ?? `Playlist ${id}`,
        matches: this.db.listSessionIds(this.filter({ kind: "match", playlist: id, ...dates })).length,
      }))
      .filter((m) => m.matches > 0);
    const index = this.playSessionIndex();
    const base = { kind: "match" as const, teamSize: q.teamSize, playlist: q.playlist, with: q.with, starred: q.starred, ...dates };
    // Each filter's counts apply every other filter: results within the replay filter, and the other way round.
    const replays = this.replayStatus();
    const replayOk = (id: string) => !q.replay || (q.replay === "saved") === (replays.get(id)?.state === "saved");
    const listedIds = this.db.listSessionIds(this.filter(base)).filter((r) => replayOk(r.id));
    const count = (result: "win" | "loss") => this.db.listSessionIds(this.filter({ ...base, result })).filter((r) => replayOk(r.id)).length;
    const resultCounts = {
      total: listedIds.length,
      win: count("win"),
      loss: count("loss"),
      mvp: listedIds.filter((r) => this.listItem(r.id, index)?.mvp).length,
    };
    const resultOk = this.postFilter({ result: q.result === "mvp" ? "mvp" : undefined });
    const forReplays = this.db
      .listSessionIds(this.filter({ ...base, result: q.result }))
      .filter((r) => !resultOk || resultOk(r.id))
      .map((r) => replays.get(r.id)?.state === "saved");
    const replayCounts = { total: forReplays.length, saved: forReplays.filter(Boolean).length, attention: forReplays.filter((s) => !s).length };
    const mvps = this.db
      .listSessionIds(this.filter({ ...q, kind: "match", limit: undefined, before: undefined }))
      .filter((r) => replayOk(r.id) && this.listItem(r.id, index)?.mvp).length;
    const practice = this.db.listSessionIds(this.filter({ kind: "practice", ...dates })).map((r) => this.get(r.id)?.session);
    const starts = all.map((m) => m.startedAt);
    return {
      matches: all.length,
      record: record(all),
      mvps,
      mvpWins: (q.result ? this.matchMetricsFor({ ...q, result: undefined }) : all).filter((m) => m.outcome === "win" && m.teamSize !== 1).length,
      stats: matchSetStats(all),
      replayStats: this.replayStats(all),
      solo: record(all.filter((m) => !m.partied)),
      partied: record(all.filter((m) => m.partied)),
      byTeamSize,
      practiceSeconds: practice.reduce((n, s) => n + (s ? (s.endedAt - s.startedAt) / 1000 : 0), 0),
      firstStartedAt: starts.length ? Math.min(...starts) : null,
      lastStartedAt: starts.length ? Math.max(...starts) : null,
      filterCounts,
      modes,
      resultCounts,
      replayCounts,
      starredCounts: this.starredCounts(q),
      tagCounts: this.tagCounts(q),
    };
  }

  detail(id: string): SessionDetailResponse | null {
    const hit = this.get(id);
    const row = this.db.sessionRow(id);
    const item = this.listItem(id);
    if (!hit || !row || !item) return null;
    const s = hit.session;
    const myTeam = s.myTeam ?? 0;
    const name = (key: string | null) => (key ? (s.players.find((p) => p.key === key)?.name ?? null) : null);
    const teamOf = new Map(s.players.map((p) => [p.key, p.team]));
    const meKey = s.players.find((p) => p.isMe)?.key;
    const touches: DetailTouch[] = s.touches.map((t) => {
      const v = attackUp(t.location, myTeam);
      return {
        at: t.at,
        matchTime: t.matchTime,
        owner: t.playerKey === meKey ? "me" : teamOf.get(t.playerKey) === myTeam ? "teammate" : "opponent",
        playerKey: t.playerKey,
        x: v.x,
        y: v.y,
        z: v.z,
        postSpeed: t.postSpeed,
      };
    });
    const goals: DetailGoal[] = s.goals.map((g) => {
      const v = attackUp(g.location, myTeam);
      return {
        matchTime: g.matchTime,
        forUs: g.team === myTeam,
        scorerName: name(g.scorerKey),
        assisterName: name(g.assisterKey),
        speedKmh: g.speedKmh,
        ...v,
        locationReliable: g.locationSource !== "goal",
      };
    });
    return {
      session: { ...item, note: row.note, endedAt: s.endedAt, pausedSeconds: s.pausedSeconds },
      players: s.players.map((p) => ({
        ...p.stats,
        key: p.key,
        name: p.name,
        team: p.team,
        isMe: p.isMe,
        isBot: p.isBot,
        isKnownTeammate: p.isKnownTeammate,
        joinedAt: p.joinedAt,
        leftAt: p.leftAt,
      })),
      goals,
      touches,
      statEvents: s.statEvents.map((e) => ({ matchTime: e.matchTime, eventName: e.eventName, label: e.label, playerName: name(e.mainKey) })),
      cars: s.carSummaries.map((c) => ({ ...c, name: name(c.playerKey) })),
      boostPickups: s.boostPickups.map((p) => ({
        matchTime: p.matchTime,
        playerKey: p.playerKey,
        playerName: name(p.playerKey),
        boostType: p.boostType,
        ...attackUp(p.location, myTeam),
      })),
      metrics: hit.metrics,
      practice: practiceSummary(s, { packType: item.pack?.type ?? null, defaultGameSpeed: this.options.practiceGameSpeed }),
      replay: this.db.replayFor(s.matchGuid),
      neighbors: this.neighbors(id),
    };
  }

  /**
   * The Trends page: matches of the modes picked (ranked unless `all`), each
   * stat in wins against losses, one stat over time, and splits. Local time
   * of day and weekday come from `tz`, the page's time zone.
   */
  trends(q: z.output<typeof TrendsQuery>): TrendsResponse {
    const modes = new Set(q.modes);
    const ms = this.matchMetricsFor({ with: q.with, since: q.since, until: q.until }).filter(
      (m) => m.teamSize !== null && modes.has(m.teamSize) && !isNonStandard(m.playlistId) && (q.all || isRankedStandard(m.playlistId)),
    );
    const index = this.playSessionIndex();
    // The result of the match before each one in its play session.
    const previous = new Map<string, "win" | "loss" | null>();
    for (const g of index.groups) {
      let last: "win" | "loss" | null = null;
      for (const id of g.sessionIds) {
        const s = this.get(id)?.session;
        if (s?.kind !== "match") continue;
        previous.set(id, last);
        last = s.outcome === "win" || s.outcome === "loss" ? s.outcome : null;
      }
    }
    const local = localTime(q.tz);
    const mine = this.myReplayMetrics();
    const rows: TrendMatch[] = ms.map((m) => ({
      m,
      r: mine.get(m.sessionId),
      position: index.position.get(m.sessionId) ?? 0,
      previous: previous.get(m.sessionId) ?? null,
      ...local(m.startedAt),
    }));
    const decided = rows.filter((t) => t.m.outcome === "win" || t.m.outcome === "loss");
    return {
      matches: rows.length,
      decided: decided.length,
      wins: decided.filter((t) => t.m.outcome === "win").length,
      analyzed: decided.filter((t) => t.r !== undefined).length,
      stats: Object.fromEntries(TREND_STAT_KEYS.map((k) => [k, ((s: TrendStat) => ({ label: s.label, unit: s.unit, source: s.source, better: s.better, scoreboard: !!s.scoreboard }))(TREND_STATS[k])])) as TrendsResponse["stats"],
      winsVsLosses: winsVsLosses(rows),
      series: { stat: q.stat, points: statSeries(rows, q.stat, q.window) },
      splits: trendSplits(rows),
    };
  }

  /** Moments to review in a match's replay, with replay frames where known. */
  private neighbors(id: string): SessionDetailResponse["neighbors"] {
    const ids = this.db.neighborIds(id);
    const brief = (nid: string | null) => {
      const item = nid ? this.listItem(nid) : null;
      return item
        ? { id: item.id, startedAt: item.startedAt, playlistId: item.playlistId, playlistName: item.playlistName, outcome: item.outcome, goalsFor: item.goalsFor, goalsAgainst: item.goalsAgainst }
        : null;
    };
    return { previous: brief(ids.previous), next: brief(ids.next) };
  }

  review(id: string): ReviewResponse | null {
    const hit = this.get(id);
    if (!hit || hit.session.kind !== "match") return null;
    const s = hit.session;
    const guid = s.matchGuid?.toUpperCase() ?? null;
    const saved = guid ? listSavedReplays(this.options.replayDirs ?? []).find((r) => r.matchGuid === guid) : undefined;
    const playback = guid ? this.db.bestReplay(guid) : null;
    let headerGoals: { frame: number; team: number | null }[] = [];
    if (saved) {
      try {
        const goals = readReplayHeader(saved.path).properties.Goals;
        if (Array.isArray(goals)) {
          headerGoals = goals.map((g) => {
            const o = g as Record<string, unknown>;
            return { frame: typeof o.frame === "number" ? o.frame : -1, team: typeof o.PlayerTeam === "number" ? o.PlayerTeam : null };
          });
        }
      } catch {
        // Unreadable header: fall back to a playback's frame index.
      }
    }
    // The header lists the same goals in the same order; trust it only when the counts agree.
    const byOrder = headerGoals.length === s.goals.length && headerGoals.every((h, i) => h.team === null || h.team === s.goals[i]!.team);
    const name = (key: string | null) => (key ? (s.players.find((p) => p.key === key)?.name ?? null) : null);
    const moments = s.goals.map((g, i) => {
      let frame: number | null = byOrder && headerGoals[i]!.frame >= 0 ? headerGoals[i]!.frame : null;
      if (frame === null && playback && g.matchTime !== null) frame = this.db.frameFor(playback.id, g.matchTime);
      return {
        id: `goal-${i + 1}`,
        kind: g.team === s.myTeam ? ("goal-for" as const) : ("goal-against" as const),
        matchTime: g.matchTime,
        playerName: name(g.scorerKey),
        frame,
      };
    });
    const replayId = saved?.replayId ?? playback?.replayId?.toUpperCase() ?? null;
    return {
      replay: replayId ? { replayId, saved: !!saved, played: !!playback, playedFast: this.replayStatus().get(id)?.playedFast ?? false } : null,
      moments,
    };
  }

  playSessions(q: PlaySessionsQuery): PlaySessionsResponse {
    const all = this.playSessionIndex().groups.filter((g) => q.before === undefined || g.startedAt < q.before).reverse();
    const page = all.slice(0, q.limit);
    return { items: page.map((g) => this.playSessionItem(g)), nextCursor: all.length > q.limit ? (page.at(-1)?.startedAt ?? null) : null };
  }

  private playSessionItem(g: PlaySessionGroup): PlaySessionItem {
    const sessions = g.sessionIds.map((id) => this.get(id)?.session).filter((s): s is Session => !!s);
    const matches = sessions.filter((s) => s.kind === "match");
    const standard = matches.filter((s) => !isNonStandard(s.playlistId));
    const count = (o: string) => standard.filter((s) => s.outcome === o).length;
    const playlists = new Map<number, number>();
    for (const s of matches) if (s.playlistId !== null) playlists.set(s.playlistId, (playlists.get(s.playlistId) ?? 0) + 1);
    return {
      id: g.id,
      startedAt: g.startedAt,
      endedAt: g.endedAt,
      durationSeconds: (g.endedAt - g.startedAt) / 1000,
      matches: matches.length,
      record: { wins: count("win"), losses: count("loss"), abandoned: count("abandoned") },
      practiceSeconds: sessions.filter((s) => s.kind !== "match").reduce((n, s) => n + (s.endedAt - s.startedAt) / 1000, 0),
      playlists: [...playlists]
        .map(([id, n]) => ({ id, name: PLAYLISTS[id]?.name ?? `Playlist ${id}`, count: n }))
        .sort((a, b) => b.count - a.count),
      sessionIds: g.sessionIds,
    };
  }

  /** A freeplay session's list item, or null if it isn't one. */
  private freeplayItem(id: string): FreeplayItem | null {
    const hit = this.get(id);
    if (!hit || hit.session.kind !== "freeplay") return null;
    const sum = practiceSummary(hit.session, { defaultGameSpeed: this.options.practiceGameSpeed }) as FreeplaySummary | null;
    if (!sum) return null;
    return { ...sum, arena: hit.session.arena, online: hit.session.playlistId === ONLINE_FREEPLAY, tags: this.db.tagsFor(id), speedPercent: speedPercent(sum.gameSpeed) };
  }

  /** The Practice page: freeplay in the date range (filtered by speed, short ones left out unless asked for) and its cards. */
  freeplay(q: FreeplayQuery): FreeplayResponse {
    const counted = (playlistId: number | null) => q.matches === "all" || isRankedStandard(playlistId);
    const inRange = (at: number) => (q.since === undefined || at >= q.since) && (q.until === undefined || at < q.until);
    const all = this.db
      .listSessionIds({ kinds: ["freeplay"] })
      .map((r) => this.freeplayItem(r.id))
      .filter((x): x is FreeplayItem => x !== null)
      .sort((a, b) => b.startedAt - a.startedAt);
    const dated = all.filter((f) => inRange(f.startedAt));
    const long = (f: FreeplayItem) => q.short || f.activeSeconds >= SHORT_FREEPLAY_SECONDS;
    const speeds = new Map<number | null, number>();
    for (const f of dated) if (long(f)) speeds.set(f.speedPercent, (speeds.get(f.speedPercent) ?? 0) + 1);
    const atSpeed = dated.filter((f) => q.speed === undefined || (q.speed === "unknown" ? f.speedPercent === null : f.speedPercent === q.speed));
    const items = atSpeed.filter(long);

    // Warm-up card: play sessions that started in the range.
    const index = this.playSessionIndex();
    const entries: WarmupEntry[][] = index.groups
      .filter((g) => inRange(g.startedAt))
      .map((g) =>
        g.sessionIds.flatMap((id): WarmupEntry[] => {
          const s = this.get(id)?.session;
          if (!s) return [];
          if (s.kind === "freeplay") {
            // Only dedicated freeplay counts as warming up, unless short sessions are asked for.
            const activeSeconds = Math.max(0, (s.endedAt - s.startedAt) / 1000 - s.pausedSeconds);
            return q.short || activeSeconds >= SHORT_FREEPLAY_SECONDS ? [{ kind: "freeplay", activeSeconds }] : [];
          }
          if (s.kind !== "match") return [];
          const me = s.players.find((p) => p.isMe);
          return [{ kind: "match", counted: counted(s.playlistId), outcome: s.outcome, score: me?.stats.score ?? null }];
        }),
      );

    // Recent days: all freeplay, and ranked wins and losses.
    const since = q.recentSince;
    const recentFreeplay = since === undefined ? [] : all.filter((f) => f.startedAt >= since && long(f)).map((f) => ({ startedAt: f.startedAt, activeSeconds: f.activeSeconds }));
    const recentMatches =
      since === undefined
        ? []
        : this.db
            .listSessionIds({ kinds: ["match"], since })
            .map((r) => this.get(r.id)?.session)
            .filter((s): s is Session => !!s && counted(s.playlistId) && (s.outcome === "win" || s.outcome === "loss"))
            .map((s) => ({ startedAt: s.startedAt, outcome: s.outcome as "win" | "loss" }));

    return {
      items,
      hiddenShort: q.short ? 0 : atSpeed.length - items.length,
      shortSeconds: SHORT_FREEPLAY_SECONDS,
      speeds: [...speeds].map(([percent, count]) => ({ percent, count })).sort((a, b) => (a.percent ?? 1e9) - (b.percent ?? 1e9)),
      totals: { sessions: items.length, activeSeconds: items.reduce((n, f) => n + f.activeSeconds, 0), touches: items.reduce((n, f) => n + f.touches, 0) },
      warmup: { minSeconds: WARMUP_SECONDS, ...warmupSplit(entries) },
      recent: { freeplay: recentFreeplay, matches: recentMatches },
    };
  }

  practice() {
    const items: PracticeItem[] = this.db
      .listSessionIds({ kinds: ["freeplay", "training"] })
      .map((r) => {
        const hit = this.get(r.id);
        const pack = this.pack(this.db.sessionRow(r.id)?.pack_code ?? null);
        const sum = hit ? practiceSummary(hit.session, { packType: pack?.type ?? null, defaultGameSpeed: this.options.practiceGameSpeed }) : null;
        return sum ? { ...sum, pack, arena: hit!.session.arena } : null;
      })
      .filter((x): x is PracticeItem => x !== null);
    return { items, packs: this.db.packs() };
  }
}
