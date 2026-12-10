import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@rl/api-contract";
import { ApiProvider } from "../lib/api.tsx";
import { makeRouter } from "../router.tsx";

vi.mock("../lib/live.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/live.ts")>()),
  useLiveStatus: () => ({ connected: true, gameConnected: false, activity: null }),
}));

/** The dashboard as a Whiff service serves it: settings say `server`, there's a user. */
function renderServerShell() {
  const api = {
    settings: vi.fn(async () => ({ replayLeadSeconds: 10, canLaunchGame: false, canQuitGame: false, replayAgainShortcut: null, ballchasing: false, server: true })),
    me: vi.fn(async () => ({ user: { id: "u1", username: "alice", isAdmin: false } })),
    logout: vi.fn(async () => null),
    sessions: vi.fn(async () => ({ items: [], nextCursor: null })),
    summary: vi.fn(async () => ({ matches: 0, record: { wins: 0, losses: 0, abandoned: 0 }, solo: { wins: 0, losses: 0, abandoned: 0 }, partied: { wins: 0, losses: 0, abandoned: 0 }, byTeamSize: {}, practiceSeconds: 0, firstStartedAt: null, lastStartedAt: null })),
  } as unknown as ApiClient;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = makeRouter(queryClient, createMemoryHistory({ initialEntries: ["/sessions#settings/general"] }));
  render(
    <ApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { api };
}

describe("the header on a Whiff service", () => {
  it("shows who is signed in and signs out, with no game status or settings", async () => {
    const { api } = renderServerShell();
    expect(await screen.findByText("alice")).toBeInTheDocument();
    expect(screen.queryByText(/Game not running/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Settings" })).not.toBeInTheDocument();
    // The desktop's settings dialog can't be opened by a #settings link either.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(api.logout).toHaveBeenCalledOnce();
  });
});
