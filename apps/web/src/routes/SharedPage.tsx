import { useEffect, useState } from "react";
import {
  ApiError,
  createApiClient,
  type ReplayAnalysisResponse,
  type SharedMatch,
} from "@rl/api-contract";
import { GoalTimeline } from "../components/match/GoalTimeline.tsx";
import { Scoreboard } from "../components/match/Scoreboard.tsx";
import {
  SharedAnalysis,
  SharedWatch,
} from "../components/match/SharedReplay.tsx";
import { TouchMap } from "../components/match/TouchMap.tsx";
import styles from "../components/match/match.module.css";
import shell from "./SharedPage.module.css";
import {
  arenaName,
  formatDay,
  formatMinutes,
  formatTime,
  playlistShort,
  resultWords,
} from "../lib/format.ts";

/** The path of a share link, `/s/<token>`: the token, or null for any other path. */
export function sharedTokenFrom(pathname: string): string | null {
  return pathname.match(/^\/s\/([A-Za-z0-9_-]{22})\/?$/)?.[1] ?? null;
}

const api = createApiClient();

/**
 * One match shared by link: no sign-in, no app around it. Reads the match with
 * the link's token and shows the goals, the touch map and the scoreboard.
 */
export function SharedPage({ token }: { token: string }) {
  const [state, setState] = useState<
    { data: SharedMatch } | { error: string } | null
  >(null);
  const [selectedGoal, setSelectedGoal] = useState<number | null>(null);
  const [analysis, setAnalysis] = useState<ReplayAnalysisResponse | null>(null);

  useEffect(() => {
    let live = true;
    api
      .sharedMatch(token)
      .then((data) => live && setState({ data }))
      .catch(
        (e: unknown) =>
          live &&
          setState({
            error:
              e instanceof ApiError && e.status === 429
                ? "Too many tries. Wait a little and reload."
                : e instanceof ApiError && e.status === 404
                  ? "This link doesn’t work any more. It may have been turned off or have expired."
                  : "Couldn’t load this match.",
          }),
      );
    return () => {
      live = false;
    };
  }, [token]);

  // The analysis is a second request: the page shows without it, and without it if it fails.
  useEffect(() => {
    let live = true;
    api.sharedAnalysis(token).then(
      (a) => live && setAnalysis(a),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [token]);

  useEffect(() => {
    document.title = "A Rocket League match · Whiff";
  }, []);

  if (!state)
    return (
      <div className={shell.scroll}>
        <main className="page muted">Loading…</main>
      </div>
    );
  if ("error" in state)
    return (
      <div className={shell.scroll}>
        <main className="page">
          <p role="alert" className="notice">
            {state.error}
          </p>
        </main>
      </div>
    );

  const { session: s, players, goals, touches, teamSize, mvpKey } = state.data;
  const title = `${resultWords(s.outcome)} ${s.goalsFor ?? "?"}–${s.goalsAgainst ?? "?"}${s.overtime ? " in overtime" : ""}`;
  return (
    <div className={shell.scroll}>
      <main className="page">
        <div>
          <h1 className="page-title">{title}</h1>
          <p className="muted" style={{ margin: "8px 0 0" }}>
            {[
              playlistShort(s.playlistId, s.playlistName),
              arenaName(s.arena),
              `${formatDay(s.startedAt)}, ${formatTime(s.startedAt)}`,
              formatMinutes(s.durationSeconds),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            Shown from the point of view of whoever shared it: “Your team” is
            theirs.
          </p>
        </div>
        <div className={styles.columns}>
          <div className={styles.stack}>
            <GoalTimeline
              goals={goals}
              selected={selectedGoal}
              onSelect={setSelectedGoal}
            />
          </div>
          <TouchMap
            touches={touches}
            goals={goals}
            selectedGoal={selectedGoal}
            teamSize={teamSize}
          />
        </div>
        <Scoreboard
          players={players}
          myTeam={s.myTeam}
          mvpKey={mvpKey}
          linkPlayers={false}
        />
        <SharedAnalysis match={state.data} analysis={analysis} />
        <SharedWatch match={state.data} analysis={analysis} token={token} />
      </main>
    </div>
  );
}
