import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { parseWhiffOpenLink, type ReplayAnalysisResponse, type SharedMatch } from "@rl/api-contract";
import { SharedAnalysis, SharedWatch } from "./SharedReplay.tsx";

const TOKEN = "T".repeat(22);
const match = (replay: SharedMatch["replay"]): SharedMatch =>
  ({
    session: { myTeam: 0 },
    players: [
      { key: "p1", name: "Joe", team: 0, isMe: true },
      { key: "p2", name: "Rival", team: 1, isMe: false },
    ],
    goals: [],
    touches: [],
    teamSize: 1,
    mvpKey: null,
    moments: [
      { id: "goal-1", kind: "goal-against", matchTime: 62, playerName: "Rival", frame: 1500 },
      { id: "goal-2", kind: "goal-for", matchTime: 100, playerName: "Joe", frame: null },
    ],
    replay,
  }) as unknown as SharedMatch;
const analysis: ReplayAnalysisResponse = {
  state: "ready",
  replayId: "",
  analysis: {
    analyzer: "t",
    replayId: null,
    matchGuid: null,
    mapName: null,
    teamSize: 1,
    score: null,
    players: [],
    moments: [{ kind: "whiff", frame: 700, time: 20, matchTime: 20, player: "p1", other: null }],
  },
};

describe("SharedWatch", () => {
  it("builds whiff:// links for the whole replay, a goal and a moment, and says Whiff is needed", async () => {
    render(<SharedWatch match={match({ replayId: "X" })} analysis={analysis} token={TOKEN} />);
    expect(screen.getByText(/need the Whiff app/i)).toBeTruthy();
    const whole = (await screen.findByRole("link", { name: "Watch the whole replay" })) as HTMLAnchorElement;
    expect(parseWhiffOpenLink(whole.href)).toEqual({ service: window.location.origin, token: TOKEN });
    const goal = screen.getByRole("link", { name: /Jump to the goal against at/ }) as HTMLAnchorElement;
    expect(parseWhiffOpenLink(goal.href)).toMatchObject({ frame: 1500, leadSeconds: 5 });
    const whiff = screen.getByRole("link", { name: /Jump to: Whiffed/ }) as HTMLAnchorElement;
    expect(parseWhiffOpenLink(whiff.href)).toMatchObject({ frame: 700 });
    // A goal with no known frame gets no button.
    expect(screen.getAllByRole("link", { name: /Jump to/ })).toHaveLength(2);
  });

  it("shows nothing when the link doesn't offer the replay", () => {
    const { container } = render(<SharedWatch match={match(null)} analysis={analysis} token={TOKEN} />);
    expect(container.textContent).toBe("");
  });
});

describe("SharedAnalysis", () => {
  it("shows nothing until the analysis is ready", () => {
    const { container } = render(<SharedAnalysis match={match(null)} analysis={{ state: "pending", replayId: "" }} />);
    expect(container.textContent).toBe("");
  });
});
