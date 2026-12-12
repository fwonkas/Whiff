import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient, ShareInfo } from "@rl/api-contract";
import { ApiProvider } from "../../lib/api.tsx";
import { ShareMatch } from "./ShareMatch.tsx";

const TOKEN = "abcdefghijklmnopqrstuv";

function renderShare(initial: ShareInfo[] = []) {
  let shares = [...initial];
  const api = {
    shares: vi.fn(async () => ({ shares })),
    createShare: vi.fn(async (sessionId: string, days: number | null, allowReplay = false) => {
      const s: ShareInfo = { token: TOKEN, sessionId, allowReplay, createdAt: Date.parse("2026-12-12T12:00:00Z"), expiresAt: days ? Date.parse("2026-12-12T12:00:00Z") + days * 86_400_000 : null };
      shares = [s, ...shares];
      return s;
    }),
    revokeShare: vi.fn(async (token: string) => {
      shares = shares.filter((s) => s.token !== token);
      return null;
    }),
  } as unknown as ApiClient;
  render(
    <ApiProvider client={api}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ShareMatch sessionId="m1" />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return api;
}

describe("Share this match", () => {
  it("says what a link shows and what it doesn't", () => {
    renderShare();
    expect(screen.getByText(/can’t see your notes, tags, other matches or anyone’s Epic ID/)).toBeTruthy();
  });

  it("makes a link with an expiry and shows the full address to copy", async () => {
    const api = renderShare();
    await userEvent.selectOptions(screen.getByLabelText("Works for"), "7");
    await userEvent.click(screen.getByRole("button", { name: "Make a link" }));
    expect(api.createShare).toHaveBeenCalledWith("m1", 7, false);
    const box = (await screen.findByRole("textbox")) as HTMLInputElement;
    expect(box.value).toBe(`${window.location.origin}/s/${TOKEN}`);
    expect(screen.getByText(/Works until/)).toBeTruthy();
  });

  it("turns a link off only after confirming", async () => {
    const api = renderShare([{ token: TOKEN, sessionId: "m1", createdAt: Date.parse("2026-12-12T12:00:00Z"), expiresAt: null, allowReplay: false }]);
    await userEvent.click(await screen.findByRole("button", { name: /Turn off the link/ }));
    expect(api.revokeShare).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Keep" }));
    await userEvent.click(screen.getByRole("button", { name: /Turn off the link/ }));
    await userEvent.click(screen.getByRole("button", { name: "Turn it off" }));
    expect(api.revokeShare).toHaveBeenCalledWith(TOKEN);
    await vi.waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  });
});
