import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type ApiClient, type MeResponse } from "@rl/api-contract";
import { ApiProvider } from "../lib/api.tsx";
import { AuthGate } from "./LoginPage.tsx";

const ME: MeResponse = { user: { id: "u1", username: "alice", isAdmin: false } };

function renderGate(api: Partial<ApiClient>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={api as ApiClient}>
      <QueryClientProvider client={queryClient}>
        <AuthGate>
          <p>The dashboard</p>
        </AuthGate>
      </QueryClientProvider>
    </ApiProvider>,
  );
}

describe("AuthGate", () => {
  it("offers the proxy's sign-in only when the service says it has one", async () => {
    renderGate({ me: vi.fn().mockRejectedValue(new ApiError(401, '{"error":"not signed in","sso":true}')) });
    expect(await screen.findByRole("link", { name: /Sign in with your YunoHost account/ })).toHaveAttribute("href", "/sso");
  });

  it("has no proxy link on a plain service", async () => {
    renderGate({ me: vi.fn().mockRejectedValue(new ApiError(401, '{"error":"not signed in"}')) });
    await screen.findByLabelText("Username");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("asks for a login when nobody is signed in, then shows the app", async () => {
    const login = vi.fn(async () => ME);
    renderGate({ me: vi.fn().mockRejectedValue(new ApiError(401, '{"error":"not signed in"}')), login });
    expect(screen.queryByText("The dashboard")).not.toBeInTheDocument();
    await userEvent.type(await screen.findByLabelText("Username"), "alice");
    await userEvent.type(screen.getByLabelText("Password"), "correct horse battery");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(login).toHaveBeenCalledWith({ username: "alice", password: "correct horse battery" });
    expect(await screen.findByText("The dashboard")).toBeInTheDocument();
  });

  it("says why a login was refused and stays on the form", async () => {
    const login = vi.fn().mockRejectedValue(new ApiError(401, '{"error":"wrong username or password"}'));
    renderGate({ me: vi.fn().mockRejectedValue(new ApiError(401, "")), login });
    await userEvent.type(await screen.findByLabelText("Username"), "alice");
    await userEvent.type(screen.getByLabelText("Password"), "nope");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong username or password.");
    expect(screen.queryByText("The dashboard")).not.toBeInTheDocument();
  });

  it("opens the app straight away when signed in", async () => {
    renderGate({ me: vi.fn(async () => ME) });
    expect(await screen.findByText("The dashboard")).toBeInTheDocument();
  });

  it("opens the app on the desktop, which has no accounts (404)", async () => {
    renderGate({ me: vi.fn().mockRejectedValue(new ApiError(404, '{"error":"not found"}')) });
    expect(await screen.findByText("The dashboard")).toBeInTheDocument();
    expect(screen.queryByLabelText("Username")).not.toBeInTheDocument();
  });
});
