import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, LaunchGameResponse } from "@rl/api-contract";
import { ApiProvider } from "../lib/api.tsx";
import { makeRouter } from "../router.tsx";
import { formatElapsed } from "./AppShell.tsx";

// The live feed is a WebSocket; tests set its state directly.
const live = vi.hoisted(() => ({ state: { connected: true, gameConnected: false, activity: null as { kind: string; startedAt: number; pausedMs: number; pausedAt: number | null } | null } }));
vi.mock("../lib/live.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/live.ts")>()), useLiveStatus: () => live.state }));

function renderShell({ canLaunchGame = true, result = { ok: true, status: "launching" } as LaunchGameResponse } = {}) {
  const api = {
    settings: vi.fn(async () => ({ replayLeadSeconds: 10, canLaunchGame, replayAgainShortcut: null })),
    sessions: vi.fn(async () => ({ items: [], nextCursor: null })),
    summary: vi.fn(async () => ({ matches: 0, record: { wins: 0, losses: 0, abandoned: 0 }, solo: { wins: 0, losses: 0, abandoned: 0 }, partied: { wins: 0, losses: 0, abandoned: 0 }, byTeamSize: {}, practiceSeconds: 0, firstStartedAt: null, lastStartedAt: null })),
    launchGame: vi.fn(async () => result),
  } as unknown as ApiClient;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = makeRouter(queryClient, createMemoryHistory({ initialEntries: ["/sessions"] }));
  render(
    <ApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { api };
}

beforeEach(() => {
  live.state = { connected: true, gameConnected: false, activity: null };
});

describe("game status in the header", () => {
  it("launches the game from the desktop app when it isn't running", async () => {
    const { api } = renderShell();
    await userEvent.click(await screen.findByRole("button", { name: /Game not running.*Launch/ }));
    expect(api.launchGame).toHaveBeenCalledOnce();
    expect(await screen.findByText("Launching Rocket League…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Launch/ })).not.toBeInTheDocument();
  });

  it("is plain text outside the desktop app", async () => {
    const { api } = renderShell({ canLaunchGame: false });
    expect(await screen.findByText("Game not running")).toBeInTheDocument();
    await vi.waitFor(() => expect(api.settings).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /Launch/ })).not.toBeInTheDocument();
  });

  it("says why a launch failed and offers it again", async () => {
    renderShell({ result: { ok: false, reason: "Rocket League wasn't found in the Epic launcher or Steam" } });
    await userEvent.click(await screen.findByRole("button", { name: /Launch/ }));
    expect(await screen.findByText("Couldn’t launch: Rocket League wasn't found in the Epic launcher or Steam.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Launch/ })).toBeInTheDocument();
  });

  it("times freeplay, for hitting a practice target from across the desk (2026-12-08)", async () => {
    live.state = { connected: true, gameConnected: true, activity: { kind: "freeplay", startedAt: Date.now() - (14 * 60 + 34) * 1000, pausedMs: 120_000, pausedAt: null } };
    renderShell();
    const timer = await screen.findByRole("timer");
    expect(timer).toHaveTextContent(/^Freeplay 12:3[45]$/);
    // Inside the status region, but not announced every second.
    expect(timer).toHaveAttribute("aria-live", "off");
    await vi.waitFor(() => expect(timer).toHaveTextContent(/12:3[56]/), { timeout: 2500 });
  });

  it("stops while freeplay is paused, since Practice counts it without pauses", async () => {
    const now = Date.now();
    live.state = { connected: true, gameConnected: true, activity: { kind: "freeplay", startedAt: now - 10 * 60_000, pausedMs: 60_000, pausedAt: now - 3 * 60_000 } };
    renderShell();
    expect(await screen.findByRole("timer")).toHaveTextContent(/^Freeplay 6:00 · paused$/);
  });

  it("doesn't time matches", async () => {
    live.state = { connected: true, gameConnected: true, activity: { kind: "match", startedAt: Date.now(), pausedMs: 0, pausedAt: null } };
    renderShell();
    expect(await screen.findByText("Game connected")).toBeInTheDocument();
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
  });

  it("formats elapsed time as m:ss, then h:mm:ss", () => {
    expect(formatElapsed(5_000)).toBe("0:05");
    expect(formatElapsed(59 * 60_000 + 59_999)).toBe("59:59");
    expect(formatElapsed(3600_000 + 65_000)).toBe("1:01:05");
    expect(formatElapsed(-500)).toBe("0:00");
  });
});
