import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SharedMatch } from "@rl/api-contract";
import { SharedPage, sharedTokenFrom } from "./SharedPage.tsx";

const TOKEN = "abcdefghijklmnopqrstuv";
const stat = { score: 300, goals: 1, assists: 0, saves: 2, shots: 3, demos: 0, touches: 10, carTouches: 0, boostUsed: 0 };
const match = (): SharedMatch =>
  ({
    session: { startedAt: Date.parse("2026-12-01T20:00:00Z"), durationSeconds: 330, playlistId: 11, playlistName: "Doubles", arena: "Stadium_P", outcome: "win", goalsFor: 3, goalsAgainst: 1, overtime: false, forfeit: false, mvp: true, myTeam: 0 },
    players: [
      { key: "p1", name: "Origami Box", team: 0, isMe: true, isBot: false, isKnownTeammate: false, joinedAt: null, leftAt: null, ...stat },
      { key: "p2", name: "Rival One", team: 1, isMe: false, isBot: false, isKnownTeammate: false, joinedAt: null, leftAt: null, ...stat },
    ],
    goals: [],
    touches: [],
    teamSize: 2,
    mvpKey: "p1",
    moments: [],
    replay: null,
  }) as unknown as SharedMatch;

afterEach(() => vi.unstubAllGlobals());

describe("Shared match page", () => {
  it("only takes the path of a share link", () => {
    expect(sharedTokenFrom(`/s/${TOKEN}`)).toBe(TOKEN);
    expect(sharedTokenFrom(`/s/${TOKEN}/`)).toBe(TOKEN);
    for (const p of ["/", "/sessions/x", "/s/short", `/s/${TOKEN}x`, `/x/s/${TOKEN}`]) expect(sharedTokenFrom(p)).toBeNull();
  });

  it("shows the match from the link, with names and no links into the app", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith("/analysis") ? new Response(JSON.stringify({ state: "no-replay" }), { status: 200 }) : new Response(JSON.stringify(match()), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<SharedPage token={TOKEN} />);
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(/3–1/);
    expect(screen.getByText("Origami Box")).toBeTruthy();
    expect(screen.getByText("Rival One")).toBeTruthy();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith(`/api/shared/${TOKEN}`))).toBe(true);
  });

  it("says plainly when the link doesn't work", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not found" }), { status: 404 })));
    render(<SharedPage token={TOKEN} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/doesn’t work any more/);
  });
});
