import { describe, expect, it } from "vitest";
import { speedPercent, warmupSplit, type WarmupEntry } from "../src/index.ts";

const fp = (minutes: number): WarmupEntry => ({ kind: "freeplay", activeSeconds: minutes * 60 });
const m = (outcome: "win" | "loss" | "abandoned", score: number | null = 300, counted = true): WarmupEntry => ({ kind: "match", counted, outcome, score });

describe("speedPercent", () => {
  it("rounds to steps of 5", () => {
    expect(speedPercent(0.849)).toBe(85);
    expect(speedPercent(1.02)).toBe(100);
    expect(speedPercent(null)).toBeNull();
  });
});

describe("warmupSplit", () => {
  it("splits play sessions on freeplay before the first match, counting ranked wins and losses", () => {
    const r = warmupSplit([
      // Warm: 3 + 3 minutes before the first match.
      [fp(3), fp(3), m("win", 400), m("loss", 200), fp(10), m("win", null)],
      // Freeplay only after the first match: cold.
      [m("loss", 100), fp(20), m("win", 300)],
      // Under 5 minutes first: cold. Abandoned and casual matches don't count.
      [fp(4), m("abandoned"), m("win", 500, false), m("loss", 250)],
      // No ranked decided match: left out.
      [fp(30), m("win", 300, false)],
      // Practice only: left out.
      [fp(15)],
    ]);
    expect(r.warm).toEqual({ playSessions: 1, matches: 3, wins: 2, losses: 1, avgScore: 300 });
    expect(r.cold).toEqual({ playSessions: 2, matches: 3, wins: 1, losses: 2, avgScore: (100 + 300 + 250) / 3 });
  });

  it("has no average score without scores", () => {
    expect(warmupSplit([]).warm).toEqual({ playSessions: 0, matches: 0, wins: 0, losses: 0, avgScore: null });
  });
});
