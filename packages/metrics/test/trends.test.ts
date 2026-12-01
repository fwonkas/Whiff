import { describe, expect, it } from "vitest";
import type { MatchMetrics, PlayerReplayMetrics, TrendMatch } from "../src/index.ts";
import { compare, qValues, statSeries, trendSplits, tTestP, verdictOf, winsVsLosses } from "../src/index.ts";

const match = (i: number, outcome: "win" | "loss" | "abandoned", over: { score?: number; touchShare?: number; partied?: boolean } = {}): MatchMetrics =>
  ({
    sessionId: `m${i}`,
    startedAt: i * 1000,
    outcome,
    partied: over.partied ?? false,
    me: { score: over.score ?? 300, goals: 1, shots: 2, assists: 0, saves: 1, touches: 20, demos: 0 },
    touchShare: over.touchShare ?? 0.5,
    contacts: 20,
    medianTouchSpeed: 50,
    hardTouches: 3,
    aerialTouches: 2,
    contestedTouches: 4,
    possessionRuns: 2,
    car: null,
  }) as unknown as MatchMetrics;

const t = (m: MatchMetrics, extra: Partial<TrendMatch> = {}): TrendMatch => ({ m, r: undefined, position: 1, previous: null, hour: 20, weekday: 0, ...extra });

describe("t-test p-values", () => {
  it("match tables", () => {
    expect(tTestP(2, 10)).toBeCloseTo(0.0734, 3);
    expect(tTestP(2.228, 10)).toBeCloseTo(0.05, 3);
    expect(tTestP(1.96, 1e6)).toBeCloseTo(0.05, 3);
    expect(tTestP(0, 5)).toBeCloseTo(1, 6);
  });

  it("compare gives the difference, effect size and a two-sided p", () => {
    const c = compare([1, 2, 3, 4, 5], [3, 4, 5, 6, 7])!;
    expect(c.diff).toBe(-2);
    expect(c.effect).toBeCloseTo(-2 / Math.sqrt(2.5), 6);
    expect(c.p).toBeCloseTo(0.0805, 3); // Welch, t = -2, df = 8
    expect(compare([1], [2, 3])).toBeNull();
    expect(compare([2, 2], [2, 2])).toBeNull();
  });

  it("Benjamini–Hochberg q-values", () => {
    expect(qValues([0.01, 0.04, 0.03, 0.5]).map((q) => +q.toFixed(4))).toEqual([0.04, 0.0533, 0.0533, 0.5]);
    expect(verdictOf(0.001, 0.01)).toBe("likely");
    expect(verdictOf(0.03, 0.2)).toBe("maybe");
    expect(verdictOf(0.3, 0.6)).toBe("chance");
  });
});

describe("winsVsLosses", () => {
  it("ranks stats by effect size and says which way favors wins", () => {
    const ms = [
      ...Array.from({ length: 30 }, (_, i) => t(match(i, "win", { score: 400 + (i % 5) * 10, touchShare: 0.5 + (i % 3) * 0.01 }))),
      ...Array.from({ length: 30 }, (_, i) => t(match(100 + i, "loss", { score: 250 + (i % 5) * 10, touchShare: 0.5 + ((i + 1) % 3) * 0.01 }))),
      t(match(999, "abandoned", { score: 0 })),
    ];
    const rows = winsVsLosses(ms);
    expect(rows[0]).toMatchObject({ stat: "score", verdict: "likely", favorsWins: true });
    expect(rows[0]!.a).toEqual({ mean: 420, n: 30 });
    expect(rows[0]!.b.n).toBe(30); // the abandoned match isn't counted
    const share = rows.find((r) => r.stat === "touchShare")!;
    expect(share.verdict).toBe("chance");
    expect(share.favorsWins).toBeNull(); // no better way for touch share
    // Stats with no spread at all (every match the same) are left out.
    expect(rows.find((r) => r.stat === "goals")).toBeUndefined();
  });
});

describe("statSeries", () => {
  it("is oldest first with a rolling average, skipping matches without a value", () => {
    const r = { boost: { average: 40 } } as unknown as PlayerReplayMetrics;
    const pts = statSeries([t(match(3, "win")), t(match(1, "loss"), { r }), t(match(2, "win"), { r: { boost: { average: 50 } } as unknown as PlayerReplayMetrics })], "boostAverage", 2);
    expect(pts.map((p) => [p.sessionId, p.value, p.average])).toEqual([
      ["m1", 40, 40],
      ["m2", 50, 45],
    ]);
  });
});

describe("trendSplits", () => {
  it("groups decided matches by teammates, place in the night, time, the match before and weekday", () => {
    const rows = trendSplits([
      t(match(1, "win", { score: 400 }), { position: 1, hour: 21, weekday: 4 }),
      t(match(2, "loss", { score: 200, partied: true }), { position: 2, previous: "win", hour: 23, weekday: 4 }),
      t(match(3, "win", { score: 300 }), { position: 6, previous: "loss", hour: 2, weekday: 5 }),
      t(match(4, "abandoned"), { position: 7, previous: "win", hour: 2, weekday: 5 }),
    ]);
    const get = (label: string) => rows.find((r) => r.label === label);
    expect(get("Solo")).toMatchObject({ matches: 2, wins: 2, winRate: 1, score: 350 });
    expect(get("1st–2nd")).toMatchObject({ matches: 2, wins: 1, losses: 1 });
    expect(get("6th and later")).toMatchObject({ matches: 1 });
    expect(get("Late night (10 PM–5 AM)")).toMatchObject({ matches: 2 });
    expect(get("After a loss")).toMatchObject({ matches: 1, wins: 1 });
    expect(get("Friday")).toMatchObject({ matches: 2 });
    expect(get("Monday")).toBeUndefined();
  });
});
