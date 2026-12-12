import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type ApiClient, type CreatedDevice, type DeviceInfo } from "@rl/api-contract";
import { ApiProvider } from "../lib/api.tsx";
import { makeRouter } from "../router.tsx";

vi.mock("../lib/live.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/live.ts")>()),
  useLiveStatus: () => ({ connected: true, gameConnected: false, activity: null }),
}));

const PC: DeviceInfo = { id: "d1", name: "Gaming PC", scope: "sync", prefix: "whiff_AbCd", createdAt: Date.parse("2026-12-01T18:00:00Z"), lastUsedAt: Date.parse("2026-12-10T18:00:00Z") };

function renderDevices(initial: DeviceInfo[] = [PC], overrides: Partial<Record<keyof ApiClient, unknown>> = {}) {
  let devices = [...initial];
  let bcSet = false;
  const api = {
    settings: vi.fn(async () => ({ replayLeadSeconds: 10, canLaunchGame: false, canQuitGame: false, replayAgainShortcut: null, ballchasing: false, server: true })),
    me: vi.fn(async () => ({ user: { id: "u1", username: "alice", isAdmin: false } })),
    logout: vi.fn(async () => null),
    devices: vi.fn(async () => ({ devices })),
    createDevice: vi.fn(async (b: { name: string; scope: "sync" | "api" }) => {
      const d: CreatedDevice = { id: "d2", name: b.name, scope: b.scope, prefix: "whiff_Zz9y", createdAt: Date.now(), lastUsedAt: null, token: "whiff_Zz9yTHE-WHOLE-TOKEN" };
      devices = [...devices, d];
      return d;
    }),
    revokeDevice: vi.fn(async (id: string) => {
      devices = devices.filter((d) => d.id !== id);
      return null;
    }),
    serviceBallchasing: vi.fn(async () => ({ set: bcSet, lastRunAt: null, lastFound: 0, lastError: null })),
    setServiceBallchasing: vi.fn(async () => {
      bcSet = true;
      return { set: true, lastRunAt: null, lastFound: 0, lastError: null };
    }),
    clearServiceBallchasing: vi.fn(async () => {
      bcSet = false;
      return { set: false, lastRunAt: null, lastFound: 0, lastError: null };
    }),
    ...overrides,
  } as unknown as ApiClient;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = makeRouter(queryClient, createMemoryHistory({ initialEntries: ["/devices"] }));
  render(
    <ApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { api };
}

describe("Devices", () => {
  it("lists the tokens with their start and when they were last used, never the token itself", async () => {
    renderDevices();
    const item = (await screen.findByText("Gaming PC")).closest("li")!;
    expect(within(item).getByText("whiff_AbCd…")).toBeInTheDocument();
    expect(within(item).getByText(/Desktop app \(sync\)/)).toBeInTheDocument();
    expect(within(item).getByText(/last used/)).toBeInTheDocument();
  });

  it("makes a token, shows it whole once, and lists it afterwards without it", async () => {
    const { api } = renderDevices([]);
    expect(await screen.findByText("No tokens yet.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Name"), "Phone");
    await userEvent.selectOptions(screen.getByLabelText("Use"), "api");
    await userEvent.click(screen.getByRole("button", { name: "Make a token" }));
    expect(api.createDevice).toHaveBeenCalledWith({ name: "Phone", scope: "api" });
    const fresh = await screen.findByRole("status", { name: "New token" });
    expect(within(fresh).getByText("whiff_Zz9yTHE-WHOLE-TOKEN")).toBeInTheDocument();
    await userEvent.click(within(fresh).getByRole("button", { name: "I’ve saved it" }));
    expect(screen.queryByText("whiff_Zz9yTHE-WHOLE-TOKEN")).not.toBeInTheDocument();
    expect(await screen.findByText("whiff_Zz9y…")).toBeInTheDocument();
  });

  it("asks before revoking, and revokes", async () => {
    const { api } = renderDevices();
    await userEvent.click(await screen.findByRole("button", { name: "Revoke Gaming PC" }));
    expect(api.revokeDevice).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(api.revokeDevice).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Revoke Gaming PC" }));
    await userEvent.click(screen.getByRole("button", { name: "Revoke Gaming PC" }));
    expect(api.revokeDevice).toHaveBeenCalledWith("d1");
    expect(await screen.findByText("No tokens yet.")).toBeInTheDocument();
  });

  it("says why a token couldn't be made", async () => {
    renderDevices([], { createDevice: vi.fn().mockRejectedValue(new ApiError(409, '{"error":"At most 20 tokens at a time. Revoke one you don\'t use."}')) });
    await userEvent.type(await screen.findByLabelText("Name"), "One more");
    await userEvent.click(screen.getByRole("button", { name: "Make a token" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("At most 20 tokens at a time");
  });

  it("saves the service's ballchasing key without showing it back, and removes it", async () => {
    const { api } = renderDevices();
    expect(await screen.findByText("No key saved.")).toBeTruthy();
    const field = screen.getByLabelText("API key") as HTMLInputElement;
    await userEvent.type(field, "bc-key-123");
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(api.setServiceBallchasing).toHaveBeenCalledWith("bc-key-123");
    expect(await screen.findByText(/A key is saved\./)).toBeTruthy();
    expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe("");
    await userEvent.click(screen.getByRole("button", { name: "Remove key" }));
    expect(api.clearServiceBallchasing).toHaveBeenCalled();
    expect(await screen.findByText("No key saved.")).toBeTruthy();
  });
});
