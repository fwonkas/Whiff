import { z } from "zod";
import type { DetailGoal, DetailPlayer, DetailTouch, ReviewMoment, SessionListItem } from "./responses.ts";

/** Share links: one match, readable without signing in, by whoever has the link. */

export const CreateShareBody = z.object({
  sessionId: z.string().min(1).max(100),
  /** Days until the link stops working; absent or null: until revoked. */
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  /** Let whoever has the link watch the replay in their own Whiff app. That hands out the replay file, which holds every player's Epic ID. Default off. */
  allowReplay: z.boolean().optional(),
});
export type CreateShareBody = z.infer<typeof CreateShareBody>;

export interface ShareInfo {
  /** The secret in the link (`/s/<token>`). Only its owner is ever shown it. */
  token: string;
  sessionId: string;
  createdAt: number;
  expiresAt: number | null;
  allowReplay: boolean;
}

export interface SharesResponse {
  shares: ShareInfo[];
}

/**
 * What a share link shows: the match as played (score, goals, touches, the
 * scoreboard with player names) and nothing of the owner's own: no notes,
 * tags, stars, other matches, replay files or Epic IDs. Player keys are
 * made-up labels that mean nothing outside this one match.
 */
export interface SharedMatch {
  session: {
    startedAt: number;
    durationSeconds: number;
    playlistId: number | null;
    playlistName: string | null;
    arena: string | null;
    outcome: SessionListItem["outcome"];
    goalsFor: number | null;
    goalsAgainst: number | null;
    overtime: boolean;
    forfeit: boolean;
    mvp: boolean | null;
    /** The owner's team (0 or 1), so "your team" reads as the sharer's. */
    myTeam: number | null;
  };
  players: DetailPlayer[];
  goals: DetailGoal[];
  touches: DetailTouch[];
  teamSize: number | null;
  /** Who was named MVP, by the made-up key. */
  mvpKey: string | null;
  /** My goals and the goals against, with their replay frames, for the Watch buttons. */
  moments: ReviewMoment[];
  /** Set only when the link allows watching and the service holds the replay file. */
  replay: { replayId: string } | null;
}

// --- opening a shared replay in the Whiff desktop app ---------------------------

/** Where a replay file comes from: `GET /api/shared/:token/replay`, with these headers. */
export const SHARED_REPLAY_ID_HEADER = "x-whiff-replay-id";

export interface OpenSharedReplay {
  /** The service's address (origin only). */
  service: string;
  token: string;
  /** A replay frame to jump to; absent: just open the replay. */
  frame?: number;
  /** Start this many seconds before the frame. */
  leadSeconds?: number;
}

/** `whiff://open?service=<origin>&token=<token>[&frame=<n>][&lead=<seconds>]`: what a Watch button on a shared page opens. */
export function whiffOpenLink(o: OpenSharedReplay): string {
  const q = new URLSearchParams({ service: o.service, token: o.token });
  if (o.frame !== undefined) q.set("frame", String(o.frame));
  if (o.leadSeconds !== undefined) q.set("lead", String(o.leadSeconds));
  return `whiff://open?${q.toString()}`;
}

/** The parts of a `whiff://open` link, or null when it isn't a well-formed one (anything else is ignored, never acted on). */
export function parseWhiffOpenLink(link: string): OpenSharedReplay | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "whiff:" || url.hostname !== "open") return null;
  let service: string;
  try {
    const s = new URL(url.searchParams.get("service") ?? "");
    if (s.protocol !== "https:" && s.protocol !== "http:") return null;
    if (s.username || s.password) return null;
    service = s.origin;
  } catch {
    return null;
  }
  const token = url.searchParams.get("token") ?? "";
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
  const num = (name: string) => {
    const v = url.searchParams.get(name);
    return v === null ? undefined : /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
  };
  const frame = num("frame");
  const lead = num("lead");
  if ((frame !== undefined && (!Number.isInteger(frame) || frame > 10_000_000)) || (lead !== undefined && (Number.isNaN(lead) || lead > 60))) return null;
  return { service, token, ...(frame !== undefined ? { frame } : {}), ...(lead !== undefined ? { leadSeconds: lead } : {}) };
}
