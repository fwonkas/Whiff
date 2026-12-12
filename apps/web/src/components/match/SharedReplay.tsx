import { useEffect, useState } from "react";
import {
  whiffOpenLink,
  type ReplayAnalysisResponse,
  type SharedMatch,
} from "@rl/api-contract";
import { formatClock } from "../../lib/format.ts";
import { MetricsTable, reviewMoments } from "./ReplayAnalysis.tsx";
import styles from "./match.module.css";
import review from "../ReplayReview.module.css";

/**
 * The replay analysis on a shared page. The service has already swapped every
 * player ID for the scoreboard's made-up label, so this only draws it.
 */
export function SharedAnalysis({
  match,
  analysis,
}: {
  match: SharedMatch;
  analysis: ReplayAnalysisResponse | null;
}) {
  if (
    !analysis ||
    analysis.state === "no-replay" ||
    analysis.state === "failed" ||
    analysis.state === "pending"
  )
    return null;
  return (
    <section className={`card ${styles.card}`} aria-labelledby="analysis-title">
      <div className={styles.cardHead}>
        <h2 id="analysis-title" className={styles.cardTitle}>
          Positioning, boost and challenges
        </h2>
        <span className={`muted ${styles.caption}`}>From the replay</span>
      </div>
      <MetricsTable
        analysis={analysis.analysis}
        players={match.players}
        myTeam={match.session.myTeam}
      />
    </section>
  );
}

/**
 * Watch and Jump to buttons. They are whiff:// links: a PC with the Whiff app
 * opens them, downloads the replay through this page's link and loads it in
 * Rocket League. Without the app, nothing happens, which the page says.
 */
export function SharedWatch({
  match,
  analysis,
  token,
}: {
  match: SharedMatch;
  analysis: ReplayAnalysisResponse | null;
  token: string;
}) {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  if (!match.replay) return null;
  const href = (frame?: number, leadSeconds?: number) =>
    whiffOpenLink({ service: origin, token, frame, leadSeconds });
  const me = match.players.find((p) => p.isMe)?.key ?? null;
  const misses =
    analysis?.state === "ready" && me
      ? reviewMoments(analysis.analysis, match.players, me).mine.filter(
          (m) => m.miss && m.frame !== null,
        )
      : [];
  const goals = match.moments.filter((m) => m.frame !== null);
  return (
    <section className={`card ${styles.card}`} aria-labelledby="watch-title">
      <div className={styles.cardHead}>
        <h2 id="watch-title" className={styles.cardTitle}>
          Watch it in Rocket League
        </h2>
      </div>
      <p className="muted">
        These buttons need the Whiff app on a PC with Rocket League. It asks
        before it downloads the replay, then opens it. Without Whiff they do
        nothing.
      </p>
      <p>
        <a className="button" href={origin ? href() : undefined}>
          Watch the whole replay
        </a>
      </p>
      {goals.length > 0 && (
        <>
          <h3 className={styles.subTitle}>Goals</h3>
          <ol className={review.moments}>
            {goals.map((m) => (
              <li key={m.id} className={review.moment} data-kind={m.kind}>
                <span className={`${review.clock} num`}>
                  {formatClock(m.matchTime)}
                </span>
                <span className={review.what}>
                  <strong>
                    {m.kind === "goal-for" ? "Goal for" : "Goal against"}
                  </strong>
                  {m.playerName ? ` · ${m.playerName}` : ""}
                </span>
                <a
                  className={review.watch}
                  href={origin ? href(m.frame!, 5) : undefined}
                  aria-label={`Jump to the ${m.kind === "goal-for" ? "goal for" : "goal against"} at ${formatClock(m.matchTime)}`}
                >
                  Jump to
                </a>
              </li>
            ))}
          </ol>
        </>
      )}
      {misses.length > 0 && (
        <>
          <h3 className={styles.subTitle}>Moments to review</h3>
          <ol className={review.moments}>
            {misses.map((m) => (
              <li key={m.i} className={review.moment} data-kind="goal-against">
                <span className={`${review.clock} num`}>
                  {formatClock(m.matchTime)}
                </span>
                <span className={review.what}>
                  <strong>{m.text}</strong>
                </span>
                <a
                  className={review.watch}
                  href={origin ? href(m.frame, 5) : undefined}
                  aria-label={`Jump to: ${m.text}, ${formatClock(m.matchTime)}`}
                >
                  Jump to
                </a>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
