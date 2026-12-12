import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient, SessionReplay } from "@rl/api-contract";
import { ApiProvider } from "../lib/api.tsx";
import { ReplayKeep } from "./ReplayKeep.tsx";

const replay = (over: Partial<SessionReplay>): SessionReplay =>
  ({ state: "saved", replayId: "A".repeat(32), played: true, history: null, notOnBallchasing: false, onService: false, keep: null, matchGuid: "G1", ...over }) as SessionReplay;

function renderKeep(r: SessionReplay | null) {
  const api = { settings: vi.fn(async () => ({ server: false })), keepReplay: vi.fn(async () => ({ ok: true })), serviceBallchasing: vi.fn(async () => ({ set: false, lastRunAt: null, lastFound: 0, lastError: null })) } as unknown as ApiClient;
  render(
    <ApiProvider client={api}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ReplayKeep replay={r} />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return api;
}

describe("Keep replay on server", () => {
  it("shows nothing when there's no service", () => {
    renderKeep(replay({ onService: null }));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("ticks without asking, and says where the file is", async () => {
    const api = renderKeep(replay({ onService: false }));
    expect(screen.getByText("On this PC")).toBeTruthy();
    await userEvent.click(screen.getByRole("checkbox", { name: "Keep replay on server" }));
    expect(api.keepReplay).toHaveBeenCalledWith("G1", true);
  });

  it("asks before removing the service's copy", async () => {
    const api = renderKeep(replay({ onService: true }));
    const box = screen.getByRole("checkbox", { name: "Keep replay on server" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    await userEvent.click(box);
    expect(api.keepReplay).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(api.keepReplay).not.toHaveBeenCalled();
    await userEvent.click(box);
    await userEvent.click(screen.getByRole("button", { name: "Remove it" }));
    expect(api.keepReplay).toHaveBeenCalledWith("G1", false);
  });
});
