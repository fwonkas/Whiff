import { TREND_STAT_KEYS, type TrendStatKey } from "@rl/metrics";
import { z } from "zod";

/**
 * Query and body schemas, shared by the server (to validate) and the web app
 * (to build URLs and typed search params). Values arrive as strings from URLs,
 * so numbers are coerced.
 */

export const TeamSize = z.coerce.number().int().min(1).max(3);
export const WithFilter = z.enum(["solo", "party"]);
/** Wins, losses, or matches I was MVP in. */
export const ResultFilter = z.enum(["win", "loss", "mvp"]);
export type ResultFilter = z.infer<typeof ResultFilter>;
/** Matches whose replay isn't saved yet ("attention": in Match History or gone), or is saved. */
export const ReplayFilter = z.enum(["attention", "saved"]);
export type ReplayFilter = z.infer<typeof ReplayFilter>;

/** The longest tag, in characters. */
export const TAG_MAX = 40;

export const SessionsQuery = z.object({
  /** "practice" = freeplay and training. Replays are never listed. */
  kind: z.enum(["all", "match", "practice"]).default("all"),
  teamSize: TeamSize.optional(),
  playlist: z.coerce.number().int().optional(),
  with: WithFilter.optional(),
  result: ResultFilter.optional(),
  replay: ReplayFilter.optional(),
  /** Only matches I starred ("true"; anything else, or none, lists all). */
  starred: z.preprocess((v) => v === true || v === "true", z.boolean()).optional(),
  /** Only matches with this tag: one of mine, or a known teammate's name (case doesn't matter). */
  tag: z.string().trim().min(1).max(TAG_MAX).optional(),
  /** Cursor: only sessions that started before this time (ms). */
  before: z.coerce.number().int().optional(),
  /** Date range (ms): sessions that started at or after `since` and before `until`. */
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type SessionsQuery = z.infer<typeof SessionsQuery>;

export const PlaySessionsQuery = z.object({
  /** Cursor: only play sessions that started before this time (ms). */
  before: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(30),
});
export type PlaySessionsQuery = z.infer<typeof PlaySessionsQuery>;

/** The Practice page's freeplay list and cards. */
export const FreeplayQuery = z.object({
  /** Date range (ms) for the list, the totals and the warm-up card. */
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  /** Game speed as a whole percent (85, 100); "unknown" for sessions whose speed couldn't be measured. */
  speed: z.union([z.literal("unknown"), z.coerce.number().int().min(5).max(200)]).optional(),
  /** Include short freeplay (under `shortSeconds`). */
  short: z.preprocess((v) => v === true || v === "true", z.boolean()).optional(),
  /** Which matches the cards count: ranked 1s, 2s and 3s (default) or every decided match. */
  matches: z.enum(["ranked", "all"]).optional(),
  /** Start of the recent days and weeks (ms): freeplay and ranked matches since then, whatever the dates and speed. */
  recentSince: z.coerce.number().int().optional(),
});
export type FreeplayQuery = z.infer<typeof FreeplayQuery>;

export const SummaryQuery = SessionsQuery.pick({ teamSize: true, playlist: true, with: true, result: true, replay: true, starred: true, tag: true, since: true, until: true });
export type SummaryQuery = z.infer<typeof SummaryQuery>;


/** The Trends page. */
export const TrendsQuery = z.object({
  /** Comma-separated team sizes, "2" or "2,3". Default 2s. */
  modes: z
    .string()
    .default("2")
    .transform((s) => [...new Set(s.split(",").filter(Boolean).map(Number))].sort())
    .pipe(z.array(z.number().int().min(1).max(3)).min(1)),
  with: WithFilter.optional(),
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  /** Every standard match (casual, tournaments, private too), not only ranked. */
  all: z.preprocess((v) => v === true || v === "true", z.boolean()).optional(),
  /** The stat over time. */
  stat: z.enum(TREND_STAT_KEYS as [TrendStatKey, ...TrendStatKey[]]).catch("score").default("score"),
  window: z.coerce.number().int().min(1).max(50).default(10),
  /** The page's time zone (IANA), for time of day and weekday. */
  tz: z.string().max(64).optional(),
});
export type TrendsQuery = z.input<typeof TrendsQuery>;

export const PackType = z.enum(["offense", "defense"]);

export const PatchSessionBody = z.object({
  packCode: z.string().trim().min(1).max(40).nullable().optional(),
  /** Markdown. */
  note: z.string().max(20_000).nullable().optional(),
  /** Replace my tags on the match (a known teammate's tag is automatic, not one of these). */
  tags: z.array(z.string().trim().min(1).max(TAG_MAX)).max(30).optional(),
  /** A match I left early whose result was settled anyway: count it as its score shows (true) or as left early (false). */
  leftSettled: z.boolean().optional(),
  /** Star or unstar a match. */
  starred: z.boolean().optional(),
});
export type PatchSessionBody = z.infer<typeof PatchSessionBody>;

/** My note (Markdown) and tags on a player. */
export const PatchPlayerBody = z.object({
  note: z.string().max(20_000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(TAG_MAX)).max(30).optional(),
});
export type PatchPlayerBody = z.infer<typeof PatchPlayerBody>;

export const ReplayGotoBody = z.object({
  replayId: z.string().regex(/^[0-9A-Fa-f]{32}$/),
  frame: z.number().int().nonnegative(),
  /** Start this many seconds before the frame, to see the play leading up to it. Default: the replayLeadSeconds setting. */
  leadSeconds: z.number().min(0).max(60).optional(),
  /** mine: my car from my view; director: the game's director camera; keep: leave it. */
  camera: z.enum(["mine", "director", "keep"]).default("mine"),
  /** Start Rocket League first if it isn't running. */
  launch: z.boolean().optional(),
});
export type ReplayGotoBody = z.infer<typeof ReplayGotoBody>;

/** Open a replay from a share link: fetch its file, then watch it or jump to a frame. */
export const OpenSharedBody = z.object({
  service: z.string().max(200),
  token: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  frame: z.number().int().nonnegative().optional(),
  leadSeconds: z.number().min(0).max(60).optional(),
});
export type OpenSharedBody = z.infer<typeof OpenSharedBody>;

export const PutPackBody = z.object({
  name: z.string().trim().min(1).max(80),
  type: PackType,
});
export type PutPackBody = z.infer<typeof PutPackBody>;
