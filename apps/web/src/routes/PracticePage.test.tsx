import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_UI, type ApiClient, type FreeplayItem, type FreeplayResponse } from "@rl/api-contract";
import { ApiProvider } from "../lib/api.tsx";
import { makeRouter } from "../router.tsx";
import { formatDuration, recentDays, recentWeeks } from "./PracticePage.tsx";

const at = (d: string) => new Date(d).getTime();

const fp = (over: Partial<FreeplayItem>): FreeplayItem => ({
  kind: "freeplay",
  sessionId: "f1",
  startedAt: at("2026-11-30T19:00:00"),
  durationSeconds: 1300,
  activeSeconds: 1200,
  gameSpeed: 0.85,
  gameSpeedSource: "measured",
  queueWarmup: false,
  touches: 340,
  goals: 12,
  touchesPerGameMinute: 20,
  medianTouchSpeed: 54.4,
  aerialTouches: 68,
  air: 0.2,
  arena: "Stadium_P",
  online: false,
  tags: [],
  speedPercent: 85,
  ...over,
});

const items = [
  fp({ sessionId: "f3", startedAt: at("2026-11-30T21:00:00"), queueWarmup: true, tags: ["Dribbling"], touchesPerGameMinute: 24 }),
  fp({ sessionId: "f2", startedAt: at("2026-11-30T19:00:00"), touchesPerGameMinute: 22 }),
  fp({ sessionId: "f1", startedAt: at("2026-11-28T19:00:00"), gameSpeed: 1, speedPercent: 100, touchesPerGameMinute: 18 }),
];

const response: FreeplayResponse = {
  items,
  hiddenShort: 2,
  shortSeconds: 300,
  speeds: [
    { percent: 85, count: 2 },
    { percent: 100, count: 1 },
  ],
  totals: { sessions: 3, activeSeconds: 3600, touches: 1020 },
  warmup: {
    minSeconds: 300,
    warm: { playSessions: 2, matches: 8, wins: 5, losses: 3, avgScore: 412.4 },
    cold: { playSessions: 3, matches: 9, wins: 4, losses: 5, avgScore: 380 },
  },
  recent: { freeplay: [], matches: [] },
};

function renderAt(url: string, r: FreeplayResponse = response) {
  const api = { freeplay: vi.fn(async () => r) } as unknown as ApiClient;
  return renderWith(api, url);
}

function renderWith(api: ApiClient, url: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = makeRouter(queryClient, createMemoryHistory({ initialEntries: [url] }));
  render(
    <ApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { api, router };
}

describe("Practice screen", () => {
  // The settings are cached in the browser; one test's must not reach the next.
  beforeEach(() => localStorage.clear());

  it("counts every match once Settings says so", async () => {
    const api = {
      freeplay: vi.fn(async () => response),
      config: vi.fn(async () => ({ ui: { ...DEFAULT_UI, practiceAllMatches: true } })),
    } as unknown as ApiClient;
    renderWith(api, "/practice");
    await vi.waitFor(() => expect(vi.mocked(api.freeplay).mock.lastCall?.[0]).toMatchObject({ matches: "all" }));
  });

  it("lists freeplay by day, each session linking to its page", async () => {
    renderAt("/practice");
    const list = await screen.findByRole("region", { name: "Freeplay" });
    const days = within(list).getAllByRole("heading", { level: 2 });
    expect(days).toHaveLength(2);
    expect(days[0]).toHaveTextContent("2 sessions · 40 min");
    const rows = within(list).getAllByRole("link");
    expect(rows.map((r) => r.getAttribute("href"))).toEqual(["/sessions/f3", "/sessions/f2", "/sessions/f1"]);
    expect(rows[0]).toHaveTextContent("Dribbling");
    expect(rows[0]).toHaveTextContent("85% speed");
    expect(rows[0]).toHaveTextContent("20% aerial");
    expect(rows[0]).toHaveTextContent("54 km/h");
  });

  it("asks the server with the filters in the URL, and recent results since the earlier of 13 days and 11 weeks ago", async () => {
    const { api } = renderAt("/practice?speed=85&short=true&from=2026-11-01");
    await screen.findByRole("region", { name: "Freeplay" });
    const q = vi.mocked(api.freeplay).mock.calls[0]![0]!;
    expect(q).toMatchObject({ speed: 85, short: true, since: new Date(2026, 10, 1).getTime() });
    // Ranked 1s, 2s and 3s by default: the server's default, so not sent.
    expect(q.matches).toBeUndefined();
    const today = new Date();
    // Monday 11 weeks before this week's: always before 13 days ago.
    expect(q.recentSince).toBe(new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7) - 77).getTime());
  });

  it("filters by speed and shows short sessions on request", async () => {
    const { router } = renderAt("/practice");
    await userEvent.click(await screen.findByRole("button", { name: /^Game speed:\s*Any speed$/ }));
    await userEvent.click(screen.getByRole("link", { name: /^100%\s*1$/, hidden: true }));
    expect(router.state.location.search).toEqual({ speed: 100 });
    await userEvent.click(screen.getByRole("button", { name: /Under 5 min/ }));
    expect(router.state.location.search).toEqual({ speed: 100, short: true });
  });

  it("compares play sessions with and without a warm-up", async () => {
    renderAt("/practice");
    const card = await screen.findByRole("region", { name: "Warming up" });
    const [, warm, cold] = within(card).getAllByRole("row");
    expect(warm).toHaveTextContent(/Warmed up\s*2\s*63%\s*5–3\s*412/);
    expect(cold).toHaveTextContent(/Not\s*3\s*44%\s*4–5\s*380/);
  });

  it("charts touches per minute over the sessions listed, oldest first", async () => {
    renderAt("/practice");
    const card = await screen.findByRole("region", { name: "Touches per minute" });
    expect(within(card).getByRole("img")).toHaveAccessibleName("Touches per game minute over 3 sessions: 21.3 on average.");
  });

  it("says when there's nothing", async () => {
    renderAt("/practice?speed=100", { ...response, items: [], speeds: [{ percent: 100, count: 0 }] });
    expect(await screen.findByText("No freeplay for these filters.")).toBeInTheDocument();
  });
});

describe("recentDays", () => {
  it("puts freeplay and ranked results into local days", () => {
    const since = new Date(2026, 10, 17).getTime();
    const days = recentDays(
      {
        freeplay: [
          { startedAt: new Date(2026, 10, 17, 23, 50).getTime(), activeSeconds: 600 },
          { startedAt: new Date(2026, 10, 18, 0, 10).getTime(), activeSeconds: 300 },
          { startedAt: new Date(2026, 10, 1).getTime(), activeSeconds: 999 },
        ],
        matches: [
          { startedAt: new Date(2026, 10, 30, 20).getTime(), outcome: "win" },
          { startedAt: new Date(2026, 10, 30, 21).getTime(), outcome: "loss" },
          { startedAt: new Date(2026, 10, 30, 22).getTime(), outcome: "win" },
        ],
      },
      since,
    );
    expect(days).toHaveLength(14);
    expect(days.map((d) => d.seconds).slice(0, 2)).toEqual([600, 300]);
    expect(days.at(-1)).toMatchObject({ wins: 2, losses: 1 });
  });
});

describe("recentWeeks", () => {
  it("puts freeplay and ranked results into weeks from Monday", () => {
    const since = new Date(2026, 8, 14).getTime(); // a Monday
    const weeks = recentWeeks(
      {
        freeplay: [
          { startedAt: new Date(2026, 8, 20, 23).getTime(), activeSeconds: 900 }, // Sunday: week 1
          { startedAt: new Date(2026, 8, 21, 1).getTime(), activeSeconds: 600 }, // Monday: week 2
        ],
        matches: [{ startedAt: new Date(2026, 11, 6, 20).getTime(), outcome: "loss" }],
      },
      since,
    );
    expect(weeks).toHaveLength(12);
    expect(weeks.slice(0, 2).map((w) => w.seconds)).toEqual([900, 600]);
    expect(weeks.at(-1)).toMatchObject({ wins: 0, losses: 1 });
  });
});

describe("formatDuration", () => {
  it("uses hours from an hour", () => {
    expect([formatDuration(1500), formatDuration(3600), formatDuration(5100)]).toEqual(["25 min", "1 h", "1 h 25 min"]);
  });
});
