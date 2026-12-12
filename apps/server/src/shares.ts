import { randomBytes } from "node:crypto";
import type { DetailPlayer, DetailTouch, ReplayAnalysisResponse, ReviewMoment, SessionDetailResponse, ShareInfo, SharedMatch } from "@rl/api-contract";
import type { ServerDb } from "./serverdb.ts";

/** A user can have this many live links at once. */
export const MAX_SHARES_PER_USER = 200;

interface Row {
  token: string;
  user_id: string;
  session_id: string;
  created_at: number;
  expires_at: number | null;
  allow_replay: number;
}

const info = (r: Row): ShareInfo => ({ token: r.token, sessionId: r.session_id, createdAt: r.created_at, expiresAt: r.expires_at, allowReplay: r.allow_replay === 1 });

/**
 * Unlisted links to one match each. The token is 128 random bits, kept as is
 * (the owner can copy a link again later; the link is already meant to be
 * passed around). A link stops working when revoked, when it expires, or when
 * its owner's account is disabled.
 */
export class Shares {
  constructor(
    private readonly db: ServerDb,
    private readonly now: () => number = Date.now,
  ) {}

  create(userId: string, sessionId: string, expiresInDays: number | null, allowReplay = false): ShareInfo | null {
    const live = this.db.db.prepare("SELECT COUNT(*) AS n FROM shares WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)").get(userId, this.now()) as { n: number };
    if (live.n >= MAX_SHARES_PER_USER) return null;
    const row: Row = {
      token: randomBytes(16).toString("base64url"),
      user_id: userId,
      session_id: sessionId,
      created_at: this.now(),
      expires_at: expiresInDays ? this.now() + expiresInDays * 86_400_000 : null,
      allow_replay: allowReplay ? 1 : 0,
    };
    this.db.db.prepare("INSERT INTO shares (token, user_id, session_id, created_at, expires_at, allow_replay) VALUES (?, ?, ?, ?, ?, ?)").run(row.token, row.user_id, row.session_id, row.created_at, row.expires_at, row.allow_replay);
    return info(row);
  }

  /** A user's working links, newest first, for one match or all of them. */
  list(userId: string, sessionId?: string): ShareInfo[] {
    const rows = this.db.db
      .prepare(`SELECT * FROM shares WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) ${sessionId ? "AND session_id = ?" : ""} ORDER BY created_at DESC`)
      .all(...(sessionId ? [userId, this.now(), sessionId] : [userId, this.now()])) as unknown as Row[];
    return rows.map(info);
  }

  /** True when the user had such a link. */
  revoke(userId: string, token: string): boolean {
    return this.db.db.prepare("UPDATE shares SET revoked_at = ? WHERE token = ? AND user_id = ? AND revoked_at IS NULL").run(this.now(), token, userId).changes > 0;
  }

  /** Whose match a working link points to, or null (unknown, revoked, expired, owner disabled: all the same to the caller). */
  find(token: string): { userId: string; sessionId: string; allowReplay: boolean } | null {
    if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
    const r = this.db.db
      .prepare("SELECT s.user_id, s.session_id, s.allow_replay FROM shares s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?) AND u.disabled = 0")
      .get(token, this.now()) as { user_id: string; session_id: string; allow_replay: number } | undefined;
    return r ? { userId: r.user_id, sessionId: r.session_id, allowReplay: r.allow_replay === 1 } : null;
  }
}

/**
 * The part of a match that a share link shows. The session, goals and result
 * are picked field by field, so anything added to them later stays private
 * until it is added here; each player row is the scoreboard's own stats row.
 * Player keys (which are Epic IDs) become p1, p2, ... in
 * order. Null when the session isn't a match.
 */
export function sharedView(d: SessionDetailResponse, extra: { moments?: ReviewMoment[]; replayId?: string | null } = {}): SharedMatch | null {
  const s = d.session;
  if (s.kind !== "match") return null;
  const label = new Map(d.players.map((p, i) => [p.key, `p${i + 1}`] as const));
  const players: DetailPlayer[] = d.players.map((p) => ({
    ...p,
    key: label.get(p.key)!,
    isKnownTeammate: false,
  }));
  const touches: DetailTouch[] = d.touches.flatMap((t) => {
    const key = label.get(t.playerKey);
    return key ? [{ ...t, playerKey: key }] : [];
  });
  const mvpName = d.statEvents.find((e) => e.eventName === "MVP")?.playerName;
  const mvp = mvpName ? d.players.find((p) => p.name === mvpName) : undefined;
  return {
    session: {
      startedAt: s.startedAt,
      durationSeconds: s.durationSeconds,
      playlistId: s.playlistId,
      playlistName: s.playlistName,
      arena: s.arena,
      outcome: s.outcome,
      goalsFor: s.goalsFor,
      goalsAgainst: s.goalsAgainst,
      overtime: s.overtime,
      forfeit: s.forfeit,
      mvp: s.mvp,
      myTeam: s.me?.team ?? null,
    },
    players,
    goals: d.goals.map((g) => ({ matchTime: g.matchTime, forUs: g.forUs, scorerName: g.scorerName, assisterName: g.assisterName, speedKmh: g.speedKmh, x: g.x, y: g.y, z: g.z, locationReliable: g.locationReliable })),
    touches,
    teamSize: d.metrics?.teamSize ?? null,
    mvpKey: mvp ? label.get(mvp.key)! : null,
    // Moments carry a scorer's name at most, never an ID.
    moments: (extra.moments ?? []).map((m) => ({ id: m.id, kind: m.kind, matchTime: m.matchTime, playerName: m.playerName, frame: m.frame })),
    replay: extra.replayId ? { replayId: extra.replayId } : null,
  };
}

/**
 * A match's replay analysis as a share link shows it: every player ID in it
 * (the metrics rows and the moments) becomes the same made-up p1, p2, ... as
 * the scoreboard, matched by the recording's keys; a player the recording
 * doesn't know gets the next free label. Names stay, as on the rest of the page.
 */
export function sharedAnalysis(r: ReplayAnalysisResponse, d: SessionDetailResponse): ReplayAnalysisResponse {
  if (r.state === "failed") return { state: "failed", replayId: "", error: r.error };
  if (r.state === "pending") return { state: "pending", replayId: "" };
  if (r.state !== "ready") return r;
  const label = new Map(d.players.map((p, i) => [p.key, `p${i + 1}`] as const));
  let next = d.players.length;
  const id = (key: string | null): string | null => {
    if (key === null) return null;
    let l = label.get(key);
    if (!l) {
      l = `p${++next}`;
      label.set(key, l);
    }
    return l;
  };
  const a = r.analysis;
  return {
    state: "ready",
    replayId: "",
    analysis: {
      analyzer: a.analyzer,
      replayId: null,
      matchGuid: null,
      mapName: a.mapName,
      teamSize: a.teamSize,
      score: a.score,
      players: a.players.map((p) => ({ ...p, primaryId: id(p.primaryId)! })),
      moments: a.moments.map((m) => ({ ...m, player: id(m.player)!, other: id(m.other) })),
    },
  };
}
