import type { Outcome } from "@rl/domain";
import type { MatchMetrics } from "./match.ts";
import type { PlayerReplayMetrics } from "./replay-analysis.ts";
import { mean, rollingMean } from "./stats.ts";

/** Which way is good for a stat, when one is (more saves isn't clearly better: it means more pressure). */
export type Better = "higher" | "lower" | null;

export interface TrendStat {
  label: string;
  /** "%", "km/h" or "" (a count per match). */
  unit: string;
  /** Multiply for display (0.55 → 55 %). */
  scale: number;
  /** "game": from the live recording, every match. "replay": from the replay's analysis, matches with one. */
  source: "game" | "replay";
  better: Better;
  /** Part of the scoreboard (goals, shots…): they differ in wins almost by definition, so they're shown apart. */
  scoreboard?: boolean;
  get: (m: MatchMetrics, r: PlayerReplayMetrics | undefined) => number | null;
}

const share = (a: number, b: number) => (a + b > 0 ? a / (a + b) : null);

/** Every per-match number Trends can compare, plot or split. */
export const TREND_STATS = {
  score: { label: "Score", unit: "", scale: 1, source: "game", better: "higher", scoreboard: true, get: (m) => m.me.score },
  goals: { label: "Goals", unit: "", scale: 1, source: "game", better: "higher", scoreboard: true, get: (m) => m.me.goals },
  assists: { label: "Assists", unit: "", scale: 1, source: "game", better: "higher", scoreboard: true, get: (m) => m.me.assists },
  saves: { label: "Saves", unit: "", scale: 1, source: "game", better: null, scoreboard: true, get: (m) => m.me.saves },
  shots: { label: "Shots", unit: "", scale: 1, source: "game", better: "higher", scoreboard: true, get: (m) => m.me.shots },
  touchShare: { label: "Touch share", unit: "%", scale: 100, source: "game", better: null, get: (m) => m.touchShare },
  touches: { label: "Touches", unit: "", scale: 1, source: "game", better: null, get: (m) => m.contacts },
  medianTouchSpeed: { label: "Median touch speed", unit: "km/h", scale: 1, source: "game", better: "higher", get: (m) => m.medianTouchSpeed },
  hardTouches: { label: "Hard touches", unit: "", scale: 1, source: "game", better: "higher", get: (m) => m.hardTouches },
  aerialTouches: { label: "Aerial touches", unit: "", scale: 1, source: "game", better: null, get: (m) => m.aerialTouches },
  contestedTouches: { label: "Contested touches", unit: "", scale: 1, source: "game", better: null, get: (m) => m.contestedTouches },
  possessionRuns: { label: "Possession runs", unit: "", scale: 1, source: "game", better: "higher", get: (m) => m.possessionRuns },
  air: { label: "Time in the air", unit: "%", scale: 100, source: "game", better: null, get: (m) => m.car?.air ?? null },
  supersonic: { label: "Time supersonic", unit: "%", scale: 100, source: "game", better: null, get: (m) => m.car?.supersonic ?? null },
  boostAverage: { label: "Average boost", unit: "", scale: 1, source: "replay", better: null, get: (_m, r) => r?.boost.average ?? null },
  boostEmpty: { label: "Time with no boost", unit: "%", scale: 100, source: "replay", better: "lower", get: (_m, r) => r?.boost.empty ?? null },
  boostOverfill: { label: "Boost wasted (over 100)", unit: "", scale: 1, source: "replay", better: "lower", get: (_m, r) => r?.boost.overfill ?? null },
  boostSteals: { label: "Pads taken on their side", unit: "", scale: 1, source: "replay", better: null, get: (_m, r) => r?.boost.steals ?? null },
  lastBack: { label: "Last back", unit: "%", scale: 100, source: "replay", better: null, get: (_m, r) => r?.positioning.lastBack ?? null },
  firstMan: { label: "First man", unit: "%", scale: 100, source: "replay", better: null, get: (_m, r) => r?.positioning.firstMan ?? null },
  mostForward: { label: "Most forward", unit: "%", scale: 100, source: "replay", better: null, get: (_m, r) => r?.positioning.mostForward ?? null },
  fiftiesWon: {
    label: "50/50s won",
    unit: "%",
    scale: 100,
    source: "replay",
    better: "higher",
    get: (_m, r) => (r ? share(r.challenges.fifties.won, r.challenges.fifties.lost) : null),
  },
  kickoffsWon: {
    label: "Kickoffs won",
    unit: "%",
    scale: 100,
    source: "replay",
    better: "higher",
    get: (_m, r) => (r ? share(r.challenges.kickoffs.won, r.challenges.kickoffs.lost) : null),
  },
  racesWon: {
    label: "Races to the ball won",
    unit: "%",
    scale: 100,
    source: "replay",
    better: "higher",
    get: (_m, r) => (r ? share(r.challenges.wonRace, r.challenges.beatenToBall) : null),
  },
  whiffs: { label: "Whiffs", unit: "", scale: 1, source: "replay", better: "lower", get: (_m, r) => r?.challenges.whiffs ?? null },
  demosInflicted: { label: "Demos", unit: "", scale: 1, source: "replay", better: null, get: (_m, r) => r?.demos.inflicted ?? null },
  demosTaken: { label: "Demoed", unit: "", scale: 1, source: "replay", better: "lower", get: (_m, r) => r?.demos.taken ?? null },
  concededAsLastBack: {
    label: "Goals conceded as last back",
    unit: "",
    scale: 1,
    source: "replay",
    better: "lower",
    scoreboard: true,
    get: (_m, r) => r?.concededAsLastBack ?? null,
  },
} as const satisfies Record<string, TrendStat>;
export type TrendStatKey = keyof typeof TREND_STATS;
export const TREND_STAT_KEYS = Object.keys(TREND_STATS) as TrendStatKey[];

/** A match as Trends sees it: its metrics, my replay numbers if analyzed, and its place in time. */
export interface TrendMatch {
  m: MatchMetrics;
  r: PlayerReplayMetrics | undefined;
  /** Its place in its play session, 1 for the first match of the night. 0 when unknown. */
  position: number;
  /** The result of the match before it in the same play session (null for the first, or after one left early). */
  previous: "win" | "loss" | null;
  /** Local hour (0–23) and weekday (0 Monday … 6 Sunday) it started. */
  hour: number;
  weekday: number;
}

const decided = (o: Outcome | null): o is "win" | "loss" => o === "win" || o === "loss";

/** A stat's display value for a match (scaled), or null. */
export function statValue(key: TrendStatKey, t: Pick<TrendMatch, "m" | "r">): number | null {
  const s: TrendStat = TREND_STATS[key];
  const v = s.get(t.m, t.r);
  return v === null || !Number.isFinite(v) ? null : v * s.scale;
}

// --- Statistics -------------------------------------------------------------

const variance = (xs: readonly number[], mu: number) => xs.reduce((a, x) => a + (x - mu) ** 2, 0) / (xs.length - 1);

/** ln Γ(x), Lanczos approximation. */
function lnGamma(x: number): number {
  const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const t = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let s = 1.000000000190015;
  for (const c of g) s += c / ++y;
  return -t + Math.log((2.5066282746310005 * s) / x);
}

/** Continued fraction for the incomplete beta function (Numerical Recipes' betacf). */
function betacf(a: number, b: number, x: number): number {
  const EPS = 3e-12;
  const FPMIN = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a - 1 + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + 1 + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** The regularized incomplete beta function I_x(a, b). */
function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** Two-sided p-value for Student's t with `df` degrees of freedom. */
export function tTestP(t: number, df: number): number {
  return incompleteBeta(df / (df + t * t), df / 2, 0.5);
}

export interface Comparison {
  /** Means of each group, in display units. */
  a: { mean: number; n: number };
  b: { mean: number; n: number };
  /** a − b. */
  diff: number;
  /** Cohen's d: the difference in pooled standard deviations (0.2 small, 0.5 medium, 0.8 large). */
  effect: number;
  /** Welch's t-test, two-sided. */
  p: number;
}

/** Welch's t-test between two samples; null with fewer than 2 in either, or no spread at all. */
export function compare(a: readonly number[], b: readonly number[]): Comparison | null {
  if (a.length < 2 || b.length < 2) return null;
  const ma = mean(a)!;
  const mb = mean(b)!;
  const va = variance(a, ma);
  const vb = variance(b, mb);
  const se2 = va / a.length + vb / b.length;
  const pooled = Math.sqrt(((a.length - 1) * va + (b.length - 1) * vb) / (a.length + b.length - 2));
  if (se2 === 0 || pooled === 0) return null;
  const t = (ma - mb) / Math.sqrt(se2);
  const df = se2 ** 2 / ((va / a.length) ** 2 / (a.length - 1) + (vb / b.length) ** 2 / (b.length - 1));
  return { a: { mean: ma, n: a.length }, b: { mean: mb, n: b.length }, diff: ma - mb, effect: (ma - mb) / pooled, p: tTestP(t, df) };
}

/**
 * Benjamini–Hochberg: q-values for many p-values tested together, so that
 * among ~30 stats a few don't look "real" by chance alone.
 */
export function qValues(ps: readonly number[]): number[] {
  const order = ps.map((p, i) => [p, i] as const).sort((x, y) => x[0] - y[0]);
  const q = new Array<number>(ps.length);
  let min = 1;
  for (let k = order.length - 1; k >= 0; k--) {
    const [p, i] = order[k]!;
    min = Math.min(min, (p * order.length) / (k + 1));
    q[i] = min;
  }
  return q;
}

/** How sure a difference is, in words: after correcting for testing every stat at once. */
export type Verdict = "likely" | "maybe" | "chance";
export const verdictOf = (p: number, q: number): Verdict => (q < 0.05 ? "likely" : p < 0.05 ? "maybe" : "chance");

export interface WinLossRow extends Comparison {
  stat: TrendStatKey;
  q: number;
  verdict: Verdict;
  /** Whether wins have the better value, when the stat has a better way. */
  favorsWins: boolean | null;
}

/**
 * Every stat in wins against losses, the biggest differences (by effect
 * size) first. Only decided matches count; replay stats only from matches
 * with an analysis.
 */
export function winsVsLosses(matches: readonly TrendMatch[]): WinLossRow[] {
  const ms = matches.filter((t) => decided(t.m.outcome));
  const rows: Omit<WinLossRow, "q" | "verdict">[] = [];
  for (const stat of TREND_STAT_KEYS) {
    const wins: number[] = [];
    const losses: number[] = [];
    for (const t of ms) {
      const v = statValue(stat, t);
      if (v !== null) (t.m.outcome === "win" ? wins : losses).push(v);
    }
    const c = compare(wins, losses);
    if (!c) continue;
    const better: Better = TREND_STATS[stat].better;
    rows.push({ stat, ...c, favorsWins: better === null || c.diff === 0 ? null : (c.diff > 0) === (better === "higher") });
  }
  const q = qValues(rows.map((r) => r.p));
  return rows.map((r, i) => ({ ...r, q: q[i]!, verdict: verdictOf(r.p, q[i]!) })).sort((x, y) => Math.abs(y.effect) - Math.abs(x.effect));
}

export interface TrendPoint {
  sessionId: string;
  startedAt: number;
  outcome: Outcome | null;
  partied: boolean;
  value: number;
  /** Mean of the last `window` values, this one included. */
  average: number;
}

/** One stat per match, oldest first, matches without a value left out. */
export function statSeries(matches: readonly TrendMatch[], stat: TrendStatKey, window = 10): TrendPoint[] {
  const pts = [...matches]
    .sort((a, b) => a.m.startedAt - b.m.startedAt)
    .map((t) => ({ t, value: statValue(stat, t) }))
    .filter((x): x is { t: TrendMatch; value: number } => x.value !== null);
  const avg = rollingMean(
    pts.map((p) => p.value),
    window,
  );
  return pts.map(({ t, value }, i) => ({ sessionId: t.m.sessionId, startedAt: t.m.startedAt, outcome: t.m.outcome, partied: t.m.partied, value, average: avg[i]! }));
}

export interface SplitRow {
  group: string;
  label: string;
  matches: number;
  wins: number;
  losses: number;
  winRate: number | null;
  /** Means over its decided matches, in display units. */
  score: number | null;
  touchShare: number | null;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** Win rate and two key stats for matches grouped several ways. Groups with no decided match are left out. */
export function trendSplits(matches: readonly TrendMatch[]): SplitRow[] {
  const ms = matches.filter((t) => decided(t.m.outcome));
  const row = (group: string, label: string, f: (t: TrendMatch) => boolean): SplitRow => {
    const sel = ms.filter(f);
    const wins = sel.filter((t) => t.m.outcome === "win").length;
    const vals = (k: TrendStatKey) => sel.map((t) => statValue(k, t)).filter((v): v is number => v !== null);
    return {
      group,
      label,
      matches: sel.length,
      wins,
      losses: sel.length - wins,
      winRate: sel.length ? wins / sel.length : null,
      score: mean(vals("score")),
      touchShare: mean(vals("touchShare")),
    };
  };
  const rows = [
    row("Teammates", "Solo", (t) => !t.m.partied),
    row("Teammates", "With a known teammate", (t) => t.m.partied),
    row("Match of the night", "1st–2nd", (t) => t.position >= 1 && t.position <= 2),
    row("Match of the night", "3rd–5th", (t) => t.position >= 3 && t.position <= 5),
    row("Match of the night", "6th and later", (t) => t.position >= 6),
    row("Time of day", "Morning (5 AM–noon)", (t) => t.hour >= 5 && t.hour < 12),
    row("Time of day", "Afternoon (noon–5 PM)", (t) => t.hour >= 12 && t.hour < 17),
    row("Time of day", "Evening (5–10 PM)", (t) => t.hour >= 17 && t.hour < 22),
    row("Time of day", "Late night (10 PM–5 AM)", (t) => t.hour >= 22 || t.hour < 5),
    row("After the match before", "After a win", (t) => t.previous === "win"),
    row("After the match before", "After a loss", (t) => t.previous === "loss"),
    ...WEEKDAYS.map((d, i) => row("Day of the week", d, (t) => t.weekday === i)),
  ];
  return rows.filter((r) => r.matches > 0);
}
