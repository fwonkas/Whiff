import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_UI, type ApiClient, type TrendsResponse } from "@rl/api-contract";
import { ApiProvider } from "../lib/api.tsx";
import { makeRouter } from "../router.tsx";
import { formatDiff, formatStat, niceTicks } from "./TrendsPage.tsx";

const info = (label: string, unit = "", source: "game" | "replay" = "game", scoreboard = false) => ({ label, unit, source, better: null, scoreboard });
const row = (stat: string, verdict: "likely" | "maybe" | "chance", a: number, b: number, favorsWins: boolean | null = null) => ({
  stat,
  a: { mean: a, n: 120 },
  b: { mean: b, n: 100 },
  diff: a - b,
  effect: 0.5,
  p: 0.01,
  q: 0.02,
  verdict,
  favorsWins,
});

const response = {
  matches: 222,
  decided: 220,
  wins: 120,
  analyzed: 218,
  stats: { lastBack: info("Last back", "%", "replay"), whiffs: info("Whiffs", "", "replay"), touchShare: info("Touch share", "%"), score: info("Score", "", "game", true) },
  winsVsLosses: [row("lastBack", "likely", 46.4, 41.5), row("whiffs", "maybe", 6.26, 7.82, true), row("score", "likely", 448, 302, true), row("touchShare", "chance", 50, 49)],
  series: {
    stat: "score",
    points: [100, 300, 500, 400].map((v, i) => ({ sessionId: `m${i}`, startedAt: new Date(2026, 10, i + 1, 20).getTime(), outcome: i % 2 ? "loss" : "win", partied: false, value: v, average: v })),
  },
  splits: [
    { group: "Teammates", label: "Solo", matches: 150, wins: 84, losses: 66, winRate: 0.56, score: 367, touchShare: 45 },
    { group: "Teammates", label: "With a known teammate", matches: 7, wins: 3, losses: 4, winRate: 3 / 7, score: 413, touchShare: 55 },
  ],
} as unknown as TrendsResponse;

function renderAt(url: string, ui = DEFAULT_UI) {
  // Saving answers with the settings as saved, like the server.
  let saved = ui;
  const api = {
    trends: vi.fn(async () => response),
    config: vi.fn(async () => ({ ui: saved })),
    patchConfig: vi.fn(async (p: { ui?: Partial<typeof ui> }) => {
      saved = { ...saved, ...p.ui };
      return { ok: true, restartNeeded: false, config: { ui: saved } };
    }),
  } as unknown as ApiClient;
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

beforeEach(() => localStorage.clear());

describe("Trends screen", () => {
  it("asks for 2s by default, ranked, in the page's time zone", async () => {
    const { api } = renderAt("/trends");
    await screen.findByRole("region", { name: "What stands out in wins" });
    expect(vi.mocked(api.trends).mock.calls[0]![0]).toMatchObject({ modes: "2", tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
    expect(vi.mocked(api.trends).mock.calls[0]![0]!.all).toBeUndefined();
    expect(screen.getByRole("button", { name: "2s" })).toHaveAttribute("aria-pressed", "true");
  });

  it("opens with the modes Settings picks, and the chips combine modes and keep one", async () => {
    const { api, router } = renderAt("/trends", { ...DEFAULT_UI, trendsModes: [2, 3] });
    await waitFor(() => expect(vi.mocked(api.trends).mock.lastCall![0]).toMatchObject({ modes: "2,3" }));
    await userEvent.click(screen.getByRole("button", { name: "3s" }));
    expect(router.state.location.search).toEqual({ modes: "2" });
    await userEvent.click(screen.getByRole("button", { name: "2s" })); // the last one: stays
    expect(router.state.location.search).toEqual({ modes: "2" });
    await userEvent.click(screen.getByRole("button", { name: "1s" }));
    await userEvent.click(screen.getByRole("button", { name: "All matches" }));
    await userEvent.click(screen.getByRole("button", { name: "Solo" }));
    expect(router.state.location.search).toEqual({ modes: "1,2", all: true, with: "solo" });
    await waitFor(() => expect(vi.mocked(api.trends).mock.lastCall![0]).toMatchObject({ modes: "1,2", all: true, with: "solo" }));
  });

  it("shows what stands out, keeping chance and the scoreboard apart until asked", async () => {
    renderAt("/trends");
    const card = await screen.findByRole("region", { name: "What stands out in wins" });
    const play = within(card).getByRole("table", { name: "How you play" });
    const names = () => within(play).getAllByRole("rowheader").map((h) => within(h).getByRole("button").textContent);
    expect(names()).toEqual(["Last back", "Whiffs"]);
    const [lastBack, whiffs] = within(play).getAllByRole("row").slice(1);
    expect(lastBack).toHaveTextContent(/46%.*42%.*\+4\.9 pts.*Likely real/);
    expect(whiffs).toHaveTextContent(/6\.3.*7\.8.*−1\.6.*better in wins.*Maybe/);
    await userEvent.click(within(card).getByRole("button", { name: "Show 1 more that could be chance" }));
    expect(names()).toEqual(["Last back", "Whiffs", "Touch share"]);
    expect(within(card).queryByRole("table", { name: "Scoreboard" })).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: "Show 1 scoreboard stats" }));
    expect(within(card).getByRole("table", { name: "Scoreboard" })).toHaveTextContent("Score");
  });

  it("a stat's name picks it for Over time", async () => {
    const { router } = renderAt("/trends");
    const card = await screen.findByRole("region", { name: "What stands out in wins" });
    Element.prototype.scrollIntoView = vi.fn();
    await userEvent.click(within(card).getByRole("button", { name: "Whiffs" }));
    expect(router.state.location.search).toMatchObject({ stat: "whiffs" });
  });

  it("opens Over time with the stat and average Settings keep, and can keep new ones", async () => {
    const { api, router } = renderAt("/trends", { ...DEFAULT_UI, trendsStat: "lastBack", trendsWindow: 20 });
    await waitFor(() => expect(vi.mocked(api.trends).mock.lastCall![0]).toMatchObject({ stat: "lastBack", window: 20 }));
    const card = screen.getByRole("region", { name: "Over time" });
    const keep = within(card).getByRole("checkbox", { name: "Open Trends with these" });
    // Nothing to keep until something changes here.
    expect(keep).toBeDisabled();
    await userEvent.selectOptions(within(card).getByRole("combobox", { name: "Stat" }), "Whiffs");
    expect(router.state.location.search).toEqual({ stat: "whiffs" });
    expect(keep).toBeEnabled();
    expect(keep).not.toBeChecked();
    await userEvent.click(keep);
    expect(api.patchConfig).toHaveBeenLastCalledWith({ ui: { trendsStat: "whiffs", trendsWindow: 20 } });
    expect(keep).toBeChecked();
    // Another change unticks it; unticking after ticking puts the old default back.
    await userEvent.selectOptions(within(card).getByRole("combobox", { name: "Average of the last" }), "50 matches");
    expect(router.state.location.search).toEqual({ stat: "whiffs", window: 50 });
    expect(keep).not.toBeChecked();
    await userEvent.click(keep);
    expect(api.patchConfig).toHaveBeenLastCalledWith({ ui: { trendsStat: "whiffs", trendsWindow: 50 } });
    await userEvent.click(keep);
    expect(api.patchConfig).toHaveBeenLastCalledWith({ ui: { trendsStat: "whiffs", trendsWindow: 20 } });
    expect(keep).not.toBeChecked();
  });

  it("charts the stat over time, and dims small splits", async () => {
    renderAt("/trends");
    const chart = await screen.findByRole("img", { name: /^Score per match over 4 matches: average 325/ });
    expect(chart.querySelectorAll("circle")).toHaveLength(4);
    const splits = screen.getByRole("region", { name: "Splits" });
    const [solo, party] = within(within(splits).getByRole("table", { name: "Teammates" })).getAllByRole("row").slice(1);
    expect(solo).toHaveTextContent(/Solo150 matches56%84–66/);
    expect(party).toHaveAttribute("data-few");
    expect(party).toHaveTextContent("7 matches, few");
  });

  it("says when there aren't enough matches", async () => {
    const api = { trends: vi.fn(async () => ({ ...response, decided: 4 })), config: vi.fn(async () => ({ ui: DEFAULT_UI })) } as unknown as ApiClient;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <ApiProvider client={api}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={makeRouter(queryClient, createMemoryHistory({ initialEntries: ["/trends"] }))} />
        </QueryClientProvider>
      </ApiProvider>,
    );
    expect(await screen.findByText(/Not enough matches here yet: 4 won or lost/)).toBeInTheDocument();
  });
});

describe("formatting", () => {
  it("formats values and differences by unit", () => {
    expect(formatStat(46.44, { unit: "%" })).toBe("46%");
    expect(formatStat(4.94, { unit: "%" })).toBe("4.9%");
    expect(formatStat(448.1, { unit: "" }, "score")).toBe("448");
    expect(formatStat(0.32, { unit: "" })).toBe("0.32");
    expect(formatStat(null, { unit: "" })).toBe("—");
    expect(formatDiff(4.94, { unit: "%" })).toBe("+4.9 pts");
    expect(formatDiff(-1.56, { unit: "" })).toBe("−1.6");
  });

  it("picks round ticks", () => {
    expect(niceTicks(0, 1000, 4)).toEqual([0, 250, 500, 750, 1000]);
    expect(niceTicks(41, 47, 4)).toEqual([40, 42, 44, 46, 48]);
  });
});
