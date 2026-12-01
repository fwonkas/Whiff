import type { Outcome } from "@rl/domain";

/**
 * Freeplay shorter than this (not counting pauses) is left out of the list
 * unless asked for: mostly a few minutes while queueing, not practice
 * (Joe, 2026-12-01: 5 minutes, up from 1).
 */
export const SHORT_FREEPLAY_SECONDS = 5 * 60;

/** Freeplay before a play session's first match that counts as warming up. */
export const WARMUP_SECONDS = 5 * 60;

/** A session's game speed as a whole percent in steps of 5 (0.849 → 85), or null when unknown. */
export function speedPercent(gameSpeed: number | null): number | null {
  return gameSpeed === null ? null : Math.round(gameSpeed * 20) * 5;
}

/** What a play session holds, in order, for the warm-up comparison. */
export type WarmupEntry =
  | { kind: "freeplay"; activeSeconds: number }
  /** `counted`: a match to compare (ranked 1s, 2s and 3s, unless all matches count). */
  | { kind: "match"; counted: boolean; outcome: Outcome | null; score: number | null };

export interface WarmupSide {
  playSessions: number;
  matches: number;
  wins: number;
  losses: number;
  /** My score per match (counted matches with a score). Null with none. */
  avgScore: number | null;
}

/**
 * Play sessions that began with at least `WARMUP_SECONDS` of freeplay before
 * their first match, against those that didn't, on their counted matches.
 * Only play sessions with a counted win or loss count. Abandoned matches
 * aren't decided, so they're left out of the record and the score.
 */
export function warmupSplit(playSessions: WarmupEntry[][], minSeconds = WARMUP_SECONDS): { warm: WarmupSide; cold: WarmupSide } {
  const side = (): WarmupSide & { scoreSum: number; scored: number } => ({ playSessions: 0, matches: 0, wins: 0, losses: 0, avgScore: null, scoreSum: 0, scored: 0 });
  const warm = side();
  const cold = side();
  for (const entries of playSessions) {
    const first = entries.findIndex((e) => e.kind === "match");
    if (first < 0) continue;
    const decided = entries.filter((e): e is Extract<WarmupEntry, { kind: "match" }> => e.kind === "match" && e.counted && (e.outcome === "win" || e.outcome === "loss"));
    if (decided.length === 0) continue;
    const before = entries.slice(0, first).reduce((n, e) => n + (e.kind === "freeplay" ? e.activeSeconds : 0), 0);
    const s = before >= minSeconds ? warm : cold;
    s.playSessions++;
    for (const m of decided) {
      s.matches++;
      if (m.outcome === "win") s.wins++;
      else s.losses++;
      if (m.score !== null) {
        s.scoreSum += m.score;
        s.scored++;
      }
    }
  }
  const done = ({ scoreSum, scored, ...s }: ReturnType<typeof side>): WarmupSide => ({ ...s, avgScore: scored ? scoreSum / scored : null });
  return { warm: done(warm), cold: done(cold) };
}
