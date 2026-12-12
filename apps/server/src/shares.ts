import { randomBytes } from "node:crypto";
import type { DetailPlayer, DetailTouch, SessionDetailResponse, ShareInfo, SharedMatch } from "@rl/api-contract";
import type { ServerDb } from "./serverdb.ts";

/** A user can have this many live links at once. */
export const MAX_SHARES_PER_USER = 200;

interface Row {
  token: string;
  user_id: string;
  session_id: string;
  created_at: number;
  expires_at: number | null;
}

const info = (r: Row): ShareInfo => ({ token: r.token, sessionId: r.session_id, createdAt: r.created_at, expiresAt: r.expires_at });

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

  create(userId: string, sessionId: string, expiresInDays: number | null): ShareInfo | null {
    const live = this.db.db.prepare("SELECT COUNT(*) AS n FROM shares WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)").get(userId, this.now()) as { n: number };
    if (live.n >= MAX_SHARES_PER_USER) return null;
    const row: Row = {
      token: randomBytes(16).toString("base64url"),
      user_id: userId,
      session_id: sessionId,
      created_at: this.now(),
      expires_at: expiresInDays ? this.now() + expiresInDays * 86_400_000 : null,
    };
    this.db.db.prepare("INSERT INTO shares (token, user_id, session_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(row.token, row.user_id, row.session_id, row.created_at, row.expires_at);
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
  find(token: string): { userId: string; sessionId: string } | null {
    if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
    const r = this.db.db
      .prepare("SELECT s.user_id, s.session_id FROM shares s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?) AND u.disabled = 0")
      .get(token, this.now()) as { user_id: string; session_id: string } | undefined;
    return r ? { userId: r.user_id, sessionId: r.session_id } : null;
  }
}

/**
 * The part of a match that a share link shows. The session, goals and result
 * are picked field by field, so anything added to them later stays private
 * until it is added here; each player row is the scoreboard's own stats row.
 * Player keys (which are Epic IDs) become p1, p2, ... in
 * order. Null when the session isn't a match.
 */
export function sharedView(d: SessionDetailResponse): SharedMatch | null {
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
  };
}
