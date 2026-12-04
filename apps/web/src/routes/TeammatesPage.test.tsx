import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_UI, type ApiClient, type PlayerListItem, type PlayerResponse } from "@rl/api-contract";
import { ApiProvider } from "../lib/api.tsx";
import { makeRouter } from "../router.tsx";

const day = (d: number) => new Date(2026, 10, d, 20).getTime();
const item = (primaryId: string, name: string, matches: number, wins: number, extra: Partial<PlayerListItem> = {}): PlayerListItem => ({
  primaryId,
  name,
  known: false,
  matches,
  wins,
  losses: matches - wins,
  winRate: wins / matches,
  firstPlayedAt: day(1),
  lastPlayedAt: day(20),
  tags: [],
  hasNote: false,
  ...extra,
});

const players = [
  item("Epic|teammate|0", "Hankster", 30, 18, { known: true, tags: ["shotcaller"], hasNote: true }),
  item("Epic|regular|0", "Regular", 3, 1),
  item("Epic|once|0", "OneTimer", 1, 1),
];

const detail: PlayerResponse = {
  player: { ...players[0]!, names: ["Hankster", "HankOld"], note: "Rotates **well**." },
  byMode: [
    { teamSize: 2, matches: 20, wins: 13, losses: 7 },
    { teamSize: 3, matches: 10, wins: 5, losses: 5 },
  ],
  me: {
    withThem: { matches: 30, score: 410, goals: 1.2, assists: 0.8, saves: 1.5, shots: 3.1, touchShare: 0.48 },
    without: { matches: 100, score: 380, goals: 1, assists: 0.5, saves: 1.4, shots: 3, touchShare: 0.5, wins: 52, losses: 48 },
  },
  them: { matches: 30, score: 420, goals: 1.3, assists: 0.7, saves: 1.6, shots: 3.4 },
  matches: [{ id: "s1", startedAt: day(20), playlistId: 11, playlistName: "Ranked Doubles", outcome: "win", goalsFor: 3, goalsAgainst: 1 }],
} as unknown as PlayerResponse;

function renderAt(url: string) {
  let config = { ui: DEFAULT_UI, knownTeammates: [{ primaryId: "Epic|teammate|0", name: "Hank" }] };
  const api = {
    players: vi.fn(async () => ({ players, overall: { wins: 50, losses: 50 }, tagCounts: [{ tag: "shotcaller", count: 1 }] })),
    player: vi.fn(async () => detail),
    patchPlayer: vi.fn(async () => detail),
    config: vi.fn(async () => config),
    patchConfig: vi.fn(async (p: Partial<typeof config>) => {
      config = { ...config, ...p };
      return { ok: true, config };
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

describe("Teammates screen", () => {
  it("lists known teammates and regulars with our record; Everyone adds the rest", async () => {
    const { router } = renderAt("/teammates");
    const list = await screen.findByRole("region", { name: "Players" });
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(2));
    const [hank, regular] = within(list).getAllByRole("listitem");
    // The name from Settings, with the game's name beside it.
    expect(hank).toHaveTextContent("Hank (Hankster)");
    expect(hank).toHaveTextContent("30 matches");
    expect(hank).toHaveTextContent("60% 18–12");
    expect(hank).toHaveTextContent("+10 pts");
    expect(within(hank!).getByRole("button", { name: "Known teammate: Hankster" })).toHaveAttribute("aria-pressed", "true");
    expect(regular).toHaveTextContent("Regular");

    await userEvent.click(screen.getByRole("button", { name: /Everyone/ }));
    expect(router.state.location.search).toEqual({ all: true });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
  });

  it("stars a player as a known teammate", async () => {
    const { api } = renderAt("/teammates");
    await userEvent.click(await screen.findByRole("button", { name: "Known teammate: Regular" }));
    expect(api.patchConfig).toHaveBeenCalledWith({
      knownTeammates: [{ primaryId: "Epic|teammate|0", name: "Hank" }, { primaryId: "Epic|regular|0", name: "Regular" }],
    });
  });

  it("finds players by name, including ones played with once", async () => {
    renderAt("/teammates?q=one");
    const list = await screen.findByRole("region", { name: "Players" });
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
    expect(within(list).getByRole("link")).toHaveTextContent("OneTimer");
  });

  it("names open the player's page", async () => {
    const { router } = renderAt("/teammates");
    await userEvent.click(await screen.findByRole("link", { name: /Hank/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/players/Epic|teammate|0"));
  });
});

describe("Player page", () => {
  it("shows our record, my play with and without them, theirs, notes and matches", async () => {
    renderAt("/players/Epic%7Cteammate%7C0");
    expect(await screen.findByRole("heading", { level: 1, name: "Hank" })).toBeInTheDocument();
    expect(screen.getByText(/played as Hankster, HankOld/)).toBeInTheDocument();
    const together = screen.getByRole("region", { name: "Together" });
    expect(together).toHaveTextContent("60% won · 18–12");
    expect(together).toHaveTextContent("52% in your other matches");
    const you = screen.getByRole("region", { name: "You, with Hank" });
    expect(within(you).getByRole("row", { name: /Score/ })).toHaveTextContent("Score410380");
    expect(screen.getByRole("region", { name: "Hank, with you" })).toHaveTextContent("Per match, over 30");
    expect(screen.getByText("well").tagName).toBe("STRONG");
    const matches = screen.getByRole("region", { name: "Matches together" });
    expect(within(matches).getByRole("link")).toHaveAttribute("href", "/sessions/s1");
  });

  it("renames a known teammate", async () => {
    const { api } = renderAt("/players/Epic%7Cteammate%7C0");
    const field = await screen.findByRole("textbox", { name: "Your name for them" });
    await userEvent.clear(field);
    await userEvent.type(field, "Hank the Tank{Enter}");
    expect(api.patchConfig).toHaveBeenCalledWith({ knownTeammates: [{ primaryId: "Epic|teammate|0", name: "Hank the Tank" }] });
  });

  it("says so for someone who hasn't been on my team", async () => {
    const { api } = renderAt("/players/Epic%7Cnobody%7C0");
    vi.mocked(api.player).mockRejectedValueOnce(new Error("not found"));
    expect(await screen.findByRole("alert")).toHaveTextContent("hasn’t been on your team");
  });
});
