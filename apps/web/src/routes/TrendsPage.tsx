import { useEffect, useMemo, useRef, useState } from "react";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import type { TrendsResponse } from "@rl/api-contract";
import { DateRangeChip } from "../components/FilterChips.tsx";
import chipStyles from "../components/FilterChips.module.css";
import { HelpTip } from "../components/HelpTip.tsx";
import { useConfig, usePatchConfig, useTrends } from "../lib/api.tsx";
import { rangeOf } from "../lib/date-range.ts";
import { formatDay, formatPercent, formatTime } from "../lib/format.ts";
import { cachedUi } from "../lib/ui-prefs.ts";
import type { TrendsFilters } from "../router.tsx";
import styles from "./TrendsPage.module.css";

const route = getRouteApi("/trends");

type StatKey = keyof TrendsResponse["stats"];
type StatInfo = TrendsResponse["stats"][StatKey];
type Row = TrendsResponse["winsVsLosses"][number];

/** Under this many decided matches a group is shown dimmed, as "few". */
export const FEW = 10;

/** A stat's value as the page shows it. */
export function formatStat(v: number | null, info: Pick<StatInfo, "unit">, key?: string): string {
  if (v === null || !Number.isFinite(v)) return "—";
  if (info.unit === "%") return `${v.toFixed(Math.abs(v) < 10 ? 1 : 0)}%`;
  if (info.unit === "km/h") return `${v.toFixed(0)} km/h`;
  if (key === "score" || key === "boostAverage" || key === "boostOverfill" || Math.abs(v) >= 100) return v.toFixed(0);
  return v.toFixed(Math.abs(v) < 1 ? 2 : 1);
}

/** A difference: signed, in percentage points for shares. */
export function formatDiff(d: number, info: Pick<StatInfo, "unit">, key?: string): string {
  const sign = d > 0 ? "+" : d < 0 ? "−" : "";
  const abs = Math.abs(d);
  if (info.unit === "%") return `${sign}${abs.toFixed(abs < 10 ? 1 : 0)} pts`;
  return sign + formatStat(abs, info, key);
}

const VERDICT: Record<Row["verdict"], string> = { likely: "Likely real", maybe: "Maybe", chance: "Could be chance" };

/**
 * Exploring what goes with winning: every stat in wins against losses, one
 * stat over time, and win rate split several ways. For the modes picked
 * (Settings' default, 2s unless changed; several count together), ranked
 * unless "All matches".
 */
export function TrendsPage() {
  const filters = route.useSearch();
  const navigate = useNavigate({ from: "/trends" });
  const config = useConfig();
  const ui = config.data?.ui ?? cachedUi();
  const modes = filters.modes ? filters.modes.split(",").map(Number) : ui.trendsModes;
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const q = {
    modes: [...modes].sort().join(","),
    with: filters.with,
    all: filters.all,
    stat: (filters.stat ?? ui.trendsStat) as StatKey,
    window: filters.window ?? ui.trendsWindow,
    tz,
    ...rangeOf(filters),
  };
  const trends = useTrends(q);
  const data = trends.data;
  const set = (patch: Partial<TrendsFilters>) => void navigate({ search: (prev: TrendsFilters) => ({ ...prev, ...patch }) });
  // Changes to Over time's stat or average here (not on load), for its "Open Trends with these".
  const [changes, setChanges] = useState(0);
  const pickStat = (stat: string) => {
    set({ stat });
    setChanges((n) => n + 1);
  };
  const toggleMode = (n: number) => {
    const next = modes.includes(n) ? modes.filter((m) => m !== n) : [...modes, n];
    if (next.length) set({ modes: next.sort().join(",") });
  };

  return (
    <main className="page">
      <div className={styles.titleRow}>
        <h1 className="page-title">Trends</h1>
        {data && data.decided > 0 && (
          <div className="muted" style={{ fontSize: 14 }}>
            {data.decided} matches · {data.wins}–{data.decided - data.wins} ({formatPercent(data.wins / data.decided)} won) · {data.analyzed} with replay
            analysis
          </div>
        )}
      </div>
      <div className={styles.filters}>
        <div className="chips" role="group" aria-label="Modes">
          {[1, 2, 3].map((n) => {
            const on = modes.includes(n);
            return (
              <button
                key={n}
                type="button"
                className="chip"
                aria-pressed={on}
                // The last mode on stays on.
                title={on && modes.length === 1 ? "At least one mode is shown" : undefined}
                onClick={() => toggleMode(n)}
              >
                {n}s
              </button>
            );
          })}
        </div>
        <div className="chips" role="group" aria-label="Teammates">
          {(
            [
              [undefined, "Anyone"],
              ["solo", "Solo"],
              ["party", "With teammates"],
            ] as const
          ).map(([v, label]) => (
            <button key={label} type="button" className="chip" aria-pressed={filters.with === v} onClick={() => set({ with: v })}>
              {label}
            </button>
          ))}
        </div>
        <div className="chips" role="group" aria-label="Matches">
          <button type="button" className="chip" aria-pressed={!filters.all} onClick={() => set({ all: undefined })}>
            Ranked
          </button>
          <button
            type="button"
            className={`chip ${chipStyles.other}`}
            aria-pressed={!!filters.all}
            title="Casual, tournaments and private matches too"
            onClick={() => set({ all: true })}
          >
            All matches
          </button>
        </div>
        <DateRangeChip value={{ from: filters.from, to: filters.to }} onChange={(r) => set(r)} />
      </div>

      {trends.isPending ? (
        <p className="muted">Loading trends…</p>
      ) : trends.isError ? (
        <p role="alert" className="notice">
          Couldn’t load trends: {trends.error.message}. Is the collector running?
        </p>
      ) : data!.decided < FEW ? (
        <p className="muted">
          Not enough matches here yet: {data!.decided} won or lost. Trends need at least {FEW}; more modes, All matches or a wider date range may help.
        </p>
      ) : (
        <div className={styles.sections}>
          <WinsVsLosses data={data!} onPick={pickStat} />
          <OverTime
            data={data!}
            stat={q.stat}
            window={q.window}
            changes={changes}
            onPick={pickStat}
            onWindow={(window) => {
              set({ window });
              setChanges((n) => n + 1);
            }}
          />
          <Splits data={data!} />
        </div>
      )}
    </main>
  );
}

function WinsVsLosses({ data, onPick }: { data: TrendsResponse; onPick: (stat: string) => void }) {
  const [showChance, setShowChance] = useState(false);
  const [showScoreboard, setShowScoreboard] = useState(false);
  const play = data.winsVsLosses.filter((r) => !data.stats[r.stat].scoreboard);
  const scoreboard = data.winsVsLosses.filter((r) => data.stats[r.stat].scoreboard);
  const stands = play.filter((r) => r.verdict !== "chance");
  const chance = play.length - stands.length;
  return (
    <section className={`card ${styles.card}`} aria-labelledby="wins-vs-losses">
      <div className={styles.cardHead}>
        <h2 id="wins-vs-losses" className={styles.cardTitle}>
          What stands out in wins
        </h2>
        <HelpTip about="What stands out in wins">
          Each stat’s average in your wins against your losses, the biggest differences first (by how far apart they are for how much they vary). “Likely real”
          passes a significance test even after allowing for testing every stat at once; “Maybe” passes it alone, so some of those are chance; “Could be chance”
          doesn’t. A difference says what goes with winning, not what causes it. Replay stats come from matches with an analyzed replay. Scoreboard stats
          (goals, shots, score…) differ in wins almost by definition, so they’re apart.
        </HelpTip>
      </div>
      {stands.length === 0 && <p className="muted">No stat of how you play differs clearly between your wins and losses here.</p>}
      <CompareTable rows={showChance ? play : stands} data={data} onPick={onPick} label="How you play" />
      {chance > 0 && (
        <button type="button" className={styles.more} aria-expanded={showChance} onClick={() => setShowChance(!showChance)}>
          {showChance ? "Show only what stands out" : `Show ${chance} more that could be chance`}
        </button>
      )}
      {scoreboard.length > 0 && (
        <>
          <button type="button" className={styles.more} aria-expanded={showScoreboard} onClick={() => setShowScoreboard(!showScoreboard)}>
            {showScoreboard ? "Hide scoreboard stats" : `Show ${scoreboard.length} scoreboard stats`}
          </button>
          {showScoreboard && <CompareTable rows={scoreboard} data={data} onPick={onPick} label="Scoreboard" />}
        </>
      )}
    </section>
  );
}

function CompareTable({ rows, data, onPick, label }: { rows: Row[]; data: TrendsResponse; onPick: (stat: string) => void; label: string }) {
  if (rows.length === 0) return null;
  return (
    <table className={styles.compare} aria-label={label}>
      <thead>
        <tr>
          <th scope="col">Stat</th>
          <th scope="col">Wins</th>
          <th scope="col">Losses</th>
          <th scope="col">Difference</th>
          <th scope="col">How sure</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const info = data.stats[r.stat];
          return (
            <tr key={r.stat} data-verdict={r.verdict}>
              <th scope="row">
                <button
                  type="button"
                  className={styles.statLink}
                  title="See it over time"
                  onClick={() => {
                    onPick(r.stat);
                    document.getElementById("over-time")?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                >
                  {info.label}
                </button>
                <span className={`muted ${styles.n}`}>{r.a.n + r.b.n} matches</span>
              </th>
              <td className="num" data-label="Wins">
                {formatStat(r.a.mean, info, r.stat)}
              </td>
              <td className="num" data-label="Losses">
                {formatStat(r.b.mean, info, r.stat)}
              </td>
              <td className="num" data-label="Difference">
                {formatDiff(r.diff, info, r.stat)}
                {r.favorsWins !== null && <span className={`muted ${styles.n}`}>{r.favorsWins ? "better in wins" : "worse in wins"}</span>}
              </td>
              <td data-label="How sure">
                <span className={styles.verdict} data-verdict={r.verdict}>
                  {VERDICT[r.verdict]}
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Spans the running average can take, in matches. */
export const WINDOWS = [5, 10, 20, 30, 50];

function OverTime({
  data,
  stat: wanted,
  window,
  changes,
  onPick,
  onWindow,
}: {
  data: TrendsResponse;
  stat: StatKey;
  window: number;
  changes: number;
  onPick: (stat: string) => void;
  onWindow: (window: number) => void;
}) {
  // The stat asked for (the menu follows it at once), unless the server didn't know it.
  const stat = wanted in data.stats ? wanted : data.series.stat;
  // The chart shows what it has: the last stat until the new one arrives.
  const shown = data.series.stat;
  const info = data.stats[shown];
  const points = data.series.points;
  const keys = Object.keys(data.stats) as StatKey[];
  const config = useConfig();
  const save = usePatchConfig();
  // "Open Trends with these": off until the stat or the average changes here, then unticked again with every change.
  const changed = changes > 0;
  const [before, setBefore] = useState<{ trendsStat: string; trendsWindow: number } | null>(null);
  useEffect(() => setBefore(null), [changes]);
  const remember = (on: boolean) => {
    const ui = config.data?.ui;
    if (!ui) return;
    if (on) {
      setBefore({ trendsStat: ui.trendsStat, trendsWindow: ui.trendsWindow });
      save.mutate({ ui: { trendsStat: stat, trendsWindow: window } });
    } else if (before) {
      save.mutate({ ui: before });
      setBefore(null);
    }
  };
  return (
    <section className={`card ${styles.card}`} aria-labelledby="over-time-title" id="over-time">
      <div className={styles.cardHead}>
        <h2 id="over-time-title" className={styles.cardTitle}>
          Over time
        </h2>
        <HelpTip about="Over time">
          Each match oldest to newest: a filled dot for a win, a hollow one for a loss. The line is the average of the last {window} matches (a longer
          span smooths out more of the match-to-match swings); the dashed line, the average over all of them.
        </HelpTip>
      </div>
      <div className={styles.controls}>
        <label className={styles.control}>
          <span className="visually-hidden">Stat</span>
          <select className={styles.select} value={stat} onChange={(e) => onPick(e.target.value)}>
            {(["game", "replay"] as const).map((source) => (
              <optgroup key={source} label={source === "game" ? "From the game" : "From replays"}>
                {keys
                  .filter((k) => data.stats[k].source === source)
                  .map((k) => (
                    <option key={k} value={k}>
                      {data.stats[k].label}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className={styles.control}>
          <span className="muted">Average of the last</span>
          <select className={styles.select} value={window} onChange={(e) => onWindow(Number(e.target.value))}>
            {[...new Set([...WINDOWS, window])]
              .sort((a, b) => a - b)
              .map((n) => (
                <option key={n} value={n}>
                  {n} matches
                </option>
              ))}
          </select>
        </label>
        <label className={styles.remember} data-disabled={!changed || undefined}>
          <input type="checkbox" checked={before !== null} disabled={!changed || !config.data} onChange={(e) => remember(e.target.checked)} />
          Open Trends with these
        </label>
      </div>
      {points.length < 3 ? (
        <p className="muted">Not enough matches with {info.label.toLowerCase()} here.</p>
      ) : (
        <SeriesChart points={points} info={info} stat={shown} window={window} />
      )}
    </section>
  );
}

/** An element's width, kept up to date (0 until measured). */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function SeriesChart({ points, info, stat, window }: { points: TrendsResponse["series"]["points"]; info: StatInfo; stat: string; window: number }) {
  // Drawn at its real width, so the labels keep their size on a phone.
  const [box, measured] = useWidth<HTMLDivElement>();
  const W = measured || 720;
  const H = W < 500 ? 180 : 220;
  const left = 44;
  const bottom = 24;
  const values = points.map((p) => p.value);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (info.unit === "%") {
    lo = Math.max(0, lo);
    hi = Math.min(100, hi);
  }
  if (hi === lo) hi = lo + 1;
  const ticks = niceTicks(lo, hi, 4);
  lo = Math.min(lo, ticks[0]!);
  hi = Math.max(hi, ticks.at(-1)!);
  const x = (i: number) => left + (i / (points.length - 1)) * (W - left - 8);
  const y = (v: number) => 8 + (1 - (v - lo) / (hi - lo)) * (H - bottom - 16);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const n = Math.min(20, Math.floor(points.length / 2));
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const early = avg(values.slice(0, n));
  const late = avg(values.slice(-n));
  const dates = [0, Math.floor((points.length - 1) / 2), points.length - 1];
  return (
    <>
      <p className={styles.summary}>
        <span className="muted">Average </span>
        <span className="num">{formatStat(mean, info, stat)}</span>
        <span className="muted">
          {" "}
          · first {n} matches {formatStat(early, info, stat)}, last {n} {formatStat(late, info, stat)}
        </span>
      </p>
      <div ref={box}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width={W}
          height={H}
          className={styles.chart}
          role="img"
          aria-label={`${info.label} per match over ${points.length} matches: average ${formatStat(mean, info, stat)}, first ${n} ${formatStat(early, info, stat)}, last ${n} ${formatStat(late, info, stat)}.`}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={left} x2={W - 8} y1={y(t)} y2={y(t)} className={styles.grid} />
              <text x={left - 6} y={y(t) + 4} textAnchor="end" className={styles.axis}>
                {Number.isInteger(t) ? `${t}${info.unit === "%" ? "%" : ""}` : formatStat(t, info, stat)}
              </text>
            </g>
          ))}
          <line x1={left} x2={W - 8} y1={y(mean)} y2={y(mean)} className={styles.mean} />
          {points.map((p, i) => (
            <circle key={p.sessionId} cx={x(i)} cy={y(p.value)} r="3.5" className={styles.dot} data-outcome={p.outcome ?? undefined}>
              <title>{`${formatDay(p.startedAt)} ${formatTime(p.startedAt)}: ${formatStat(p.value, info, stat)} (${p.outcome === "win" ? "win" : p.outcome === "loss" ? "loss" : "left early"})`}</title>
            </circle>
          ))}
          <path d={points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.average).toFixed(1)}`).join("")} className={styles.line} />
          {dates.map((i, k) => (
            <text key={k} x={x(i)} y={H - 6} textAnchor={k === 0 ? "start" : k === 2 ? "end" : "middle"} className={styles.axis}>
              {formatDay(points[i]!.startedAt)}
            </text>
          ))}
        </svg>
      </div>
      <div className={`muted ${styles.legend}`} aria-hidden="true">
        <span>
          <svg width="10" height="10" viewBox="0 0 10 10">
            <circle cx="5" cy="5" r="3.5" className={styles.dot} data-outcome="win" />
          </svg>{" "}
          win
        </span>
        <span>
          <svg width="10" height="10" viewBox="0 0 10 10">
            <circle cx="5" cy="5" r="3.5" className={styles.dot} data-outcome="loss" />
          </svg>{" "}
          loss
        </span>
        <span>
          <svg width="18" height="10" viewBox="0 0 18 10">
            <path d="M1,5H17" className={styles.line} />
          </svg>{" "}
          last {window}
        </span>
        <span>
          <svg width="18" height="10" viewBox="0 0 18 10">
            <path d="M1,5H17" className={styles.mean} />
          </svg>{" "}
          all
        </span>
      </div>
    </>
  );
}

/** About `count` round tick values covering lo..hi. */
export function niceTicks(lo: number, hi: number, count: number): number[] {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10));
  if (out.at(-1)! < hi) out.push(+(out.at(-1)! + step).toFixed(10));
  return out;
}

function Splits({ data }: { data: TrendsResponse }) {
  const groups = [...new Set(data.splits.map((s) => s.group))];
  const overall = data.wins / data.decided;
  return (
    <section className={`card ${styles.card}`} aria-labelledby="splits">
      <div className={styles.cardHead}>
        <h2 id="splits" className={styles.cardTitle}>
          Splits
        </h2>
        <HelpTip about="Splits">
          Win rate, your score and touch share for your matches grouped several ways, against your {formatPercent(overall)} overall. Groups of fewer than {FEW}{" "}
          matches are dimmed: too few to say much. Match of the night counts from the first match after a break of 40 minutes or more.
        </HelpTip>
      </div>
      <div className={styles.splitGroups}>
        {groups.map((g) => (
          <table key={g} className={styles.split}>
            <caption>{g}</caption>
            <thead>
              <tr>
                <td />
                <th scope="col">Won</th>
                <th scope="col">Score</th>
                <th scope="col" title="Touch share">
                  Touches
                </th>
              </tr>
            </thead>
            <tbody>
              {data.splits
                .filter((s) => s.group === g)
                .map((s) => (
                  <tr key={s.label} data-few={s.matches < FEW || undefined}>
                    <th scope="row">
                      {s.label}
                      <span className={`muted ${styles.n}`}>
                        {s.matches} {s.matches === 1 ? "match" : "matches"}
                        {s.matches < FEW ? ", few" : ""}
                      </span>
                    </th>
                    <td className="num">
                      {formatPercent(s.winRate)}
                      <span className={`muted ${styles.n}`}>
                        {s.wins}–{s.losses}
                      </span>
                    </td>
                    <td className="num">{s.score === null ? "—" : Math.round(s.score)}</td>
                    <td className="num">{s.touchShare === null ? "—" : `${Math.round(s.touchShare)}%`}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        ))}
      </div>
    </section>
  );
}
