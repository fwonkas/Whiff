import { z } from "zod";
import type { DetailGoal, DetailPlayer, DetailTouch, SessionListItem } from "./responses.ts";

/** Share links: one match, readable without signing in, by whoever has the link. */

export const CreateShareBody = z.object({
  sessionId: z.string().min(1).max(100),
  /** Days until the link stops working; absent or null: until revoked. */
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});
export type CreateShareBody = z.infer<typeof CreateShareBody>;

export interface ShareInfo {
  /** The secret in the link (`/s/<token>`). Only its owner is ever shown it. */
  token: string;
  sessionId: string;
  createdAt: number;
  expiresAt: number | null;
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
}
