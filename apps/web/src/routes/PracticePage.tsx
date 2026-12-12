import { useMemo } from "react";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import type { FreeplayItem, FreeplayResponse } from "@rl/api-contract";

type WarmupSide = FreeplayResponse["warmup"]["warm"];
import { ChipMenu, DateRangeChip } from "../components/FilterChips.tsx";
import chipStyles from "../components/FilterChips.module.css";
import { HelpTip } from "../components/HelpTip.tsx";
import { TagList } from "../components/Tags.tsx";
import { useConfig, useFreeplay } from "../lib/api.tsx";
import { cachedUi } from "../lib/ui-prefs.ts";
import { rangeOf } from "../lib/date-range.ts";
import { arenaName, dayKey, formatDay, formatMinutes, formatPercent, formatTime } from "../lib/format.ts";
import type { PracticeFilters } from "../router.tsx";
import styles from "./PracticePage.module.css";

const route = getRouteApi("/practice");

/** Days in the "recent days" chart, today included. */
export const RECENT_DAYS = 14;

/** Weeks in the "by week" card, this one included. */
export const RECENT_WEEKS = 12;

/** Local midnight on the Monday `n` weeks before this week's. */
const weekStart = (n: number, now = new Date()) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7) - 7 * n).getTime();

/** Local midnight `n` days before today's. */
export const daysAgo = (n: number, now = new Date()) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).getTime();

const speedText = (p: number | null) => (p === null ? "Unknown speed" : `${p}% speed`);

/** "1 h 25 min", or "25 min" under an hour. */
export function formatDuration(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

/**
 * Freeplay: a list by day with each session's touches, speed and the like,
 * beside cards on how much and how it went (recent days, warming up before
 * playing, touches per minute over time).
 */
export function PracticePage() {
  const filters = route.useSearch();
  const navigate = useNavigate({ from: "/practice" });
  // Recomputed per render, but the same until midnight, so the query key holds.
  const daysSince = daysAgo(RECENT_DAYS - 1);
  const weeksSince = weekStart(RECENT_WEEKS - 1);
  const config = useConfig();
  // Ranked 1s, 2s and 3s unless Settings says every match.
  const all = (config.data?.ui ?? cachedUi()).practiceAllMatches;
  const q = { ...rangeOf(filters), speed: filters.speed, short: filters.short, matches: all ? ("all" as const) : undefined, recentSince: Math.min(daysSince, weeksSince) };
  const freeplay = useFreeplay(q);
  const data = freeplay.data;
  const filtered = filters.from !== undefined || filters.to !== undefined || filters.speed !== undefined;

  return (
    <main className={`page ${styles.page}`}>
      <div className={styles.titleRow}>
        <h1 className="page-title">Practice</h1>
        {data && data.totals.sessions > 0 && (
          <div className="muted" style={{ fontSize: 14 }}>
            {data.totals.sessions} freeplay sessions · {formatDuration(data.totals.activeSeconds)}
          </div>
        )}
      </div>
      <div className={styles.columns}>
        <div className={styles.main}>
          <div className={styles.filters}>
            <DateRangeChip value={{ from: filters.from, to: filters.to }} onChange={(r) => void navigate({ search: (prev: PracticeFilters) => ({ ...prev, ...r }) })} />
            {data && <SpeedMenu speeds={data.speeds} current={filters.speed} />}
            {data && (data.hiddenShort > 0 || filters.short) && (
              <div className="chips" role="group" aria-label="Short sessions">
                <button
                  type="button"
                  className={`chip ${chipStyles.other}`}
                  aria-pressed={!!filters.short}
                  title={`Freeplay under ${formatMinutes(data.shortSeconds)}, mostly while queueing`}
                  onClick={() => void navigate({ search: (prev: PracticeFilters) => ({ ...prev, short: prev.short ? undefined : (true as const) }) })}
                >
                  Under {formatMinutes(data.shortSeconds)}
                  {!filters.short && <span className={`num ${chipStyles.count}`}>{data.hiddenShort}</span>}
                </button>
              </div>
            )}
          </div>
          {freeplay.isPending ? (
            <p className="muted">Loading practice…</p>
          ) : freeplay.isError ? (
            <p role="alert" className="notice">
              Couldn’t load practice: {freeplay.error.message}. Is the collector running?
            </p>
          ) : data!.items.length === 0 ? (
            <p className="muted">No freeplay{filtered ? " for these filters" : " yet. Play some with the collector running"}.</p>
          ) : (
            <FreeplayList items={data!.items} />
          )}
        </div>
        {data && (
          <aside className={styles.side} aria-label="Practice summary">
            <RecentDays recent={data.recent} since={daysSince} short={!!filters.short} all={all} />
            <WeeksCard recent={data.recent} since={weeksSince} short={!!filters.short} all={all} />
            <WarmupCard warmup={data.warmup} short={!!filters.short} all={all} />
            <TouchTrend items={data.items} />
          </aside>
        )}
      </div>
    </main>
  );
}

function SpeedMenu({ speeds, current }: { speeds: FreeplayResponse["speeds"]; current: PracticeFilters["speed"] }) {
  if (speeds.length < 2 && current === undefined) return null;
  const label = current === undefined ? "Any speed" : current === "unknown" ? "Unknown speed" : `${current}%`;
  return (
    <div className="chips" role="group" aria-label="Game speed">
      <ChipMenu label={label} active={current !== undefined} name="Game speed">
        {(close) => (
          <>
            <Link to="/practice" search={(prev: PracticeFilters) => ({ ...prev, speed: undefined })} className={chipStyles.option} onClick={close} activeOptions={{ includeSearch: true, explicitUndefined: true }}>
              Any speed
            </Link>
            {speeds.map((s) => (
              <Link
                key={s.percent ?? "unknown"}
                to="/practice"
                search={(prev: PracticeFilters) => ({ ...prev, speed: s.percent ?? ("unknown" as const) })}
                className={chipStyles.option}
                onClick={close}
                activeOptions={{ includeSearch: true, explicitUndefined: true }}
              >
                {s.percent === null ? "Unknown" : `${s.percent}%`}
                <span className="num muted">{s.count}</span>
              </Link>
            ))}
          </>
        )}
      </ChipMenu>
    </div>
  );
}

interface Day {
  key: string;
  startedAt: number;
  items: FreeplayItem[];
}
function byDay(items: FreeplayItem[]): Day[] {
  const days: Day[] = [];
  for (const f of items) {
    const key = dayKey(f.startedAt);
    const day = days.at(-1);
    if (day?.key === key) day.items.push(f);
    else days.push({ key, startedAt: f.startedAt, items: [f] });
  }
  return days;
}

function FreeplayList({ items }: { items: FreeplayItem[] }) {
  return (
    <section aria-label="Freeplay" className={`card ${styles.list}`}>
      <div className={`${styles.row} ${styles.head}`} aria-hidden="true">
        <span className={styles.time}>Time</span>
        <span className={styles.arena}>Arena</span>
        <span className={styles.played}>Played</span>
        <span className={styles.speed}>Speed</span>
        <span className={styles.touches}>Touches</span>
        <span className={styles.perMin}>Per min</span>
        <span className={styles.aerial}>Aerial</span>
        <span className={styles.hit} title="Median ball speed after your touches">
          Hit speed
        </span>
        <span className={styles.goals}>Goals</span>
        <span className={styles.tags}>Tags</span>
      </div>
      {byDay(items).map((day) => (
        <section key={day.key} aria-label={formatDay(day.startedAt)}>
          <h2 className={styles.day}>
            {formatDay(day.startedAt)}
            <span className="muted">
              {day.items.length} {day.items.length === 1 ? "session" : "sessions"} · {formatDuration(day.items.reduce((n, f) => n + f.activeSeconds, 0))}
            </span>
          </h2>
          <ul className={styles.rows}>
            {day.items.map((f) => (
              <li key={f.sessionId}>
                <FreeplayRow f={f} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

function FreeplayRow({ f }: { f: FreeplayItem }) {
  const aerialShare = f.touches > 0 ? f.aerialTouches / f.touches : null;
  return (
    <Link to="/sessions/$id" params={{ id: f.sessionId }} className={styles.row}>
      <span className={`num ${styles.time}`}>{formatTime(f.startedAt)}</span>
      <span className={styles.arena}>
        {arenaName(f.arena)}
        {f.online && <span className={styles.badge}>Online</span>}
      </span>
      <span className={`num ${styles.played}`}>{formatMinutes(f.activeSeconds)}</span>
      <span className={`num ${styles.speed}`}>
        {f.speedPercent === null ? "—" : `${f.speedPercent}%`}
        <span className="visually-hidden"> speed</span>
      </span>
      <span className={`num ${styles.touches}`}>
        {f.touches}
        <span className={styles.narrow}> touches</span>
      </span>
      <span className={`num ${styles.perMin}`}>
        {f.touchesPerGameMinute === null ? "—" : f.touchesPerGameMinute.toFixed(1)}
        <span className={styles.narrow}>/min</span>
      </span>
      <span className={`num ${styles.aerial}`}>
        {formatPercent(aerialShare)}
        <span className={styles.narrow}> aerial</span>
      </span>
      <span className={`num ${styles.hit}`}>{f.medianTouchSpeed === null ? "—" : `${Math.round(f.medianTouchSpeed)} km/h`}</span>
      <span className={`num ${styles.goals}`}>
        {f.goals}
        <span className={styles.narrow}> {f.goals === 1 ? "goal" : "goals"}</span>
      </span>
      <TagList className={styles.tags} tags={f.tags} teammates={[]} />
    </Link>
  );
}

/** One bar per day: freeplay minutes, with that day's ranked record under it. */
export function recentDays(recent: FreeplayResponse["recent"], since: number, days = RECENT_DAYS) {
  // Local midnights (days aren't all 24 h with daylight saving).
  const starts = Array.from({ length: days + 1 }, (_, i) => {
    const d = new Date(since);
    d.setDate(d.getDate() + i);
    return d.getTime();
  });
  const out = starts.slice(0, days).map((start) => ({ start, seconds: 0, wins: 0, losses: 0 }));
  const index = (at: number) => starts.findIndex((s, i) => i < days && at >= s && at < starts[i + 1]!);
  for (const f of recent.freeplay) {
    const i = index(f.startedAt);
    if (i >= 0) out[i]!.seconds += f.activeSeconds;
  }
  for (const m of recent.matches) {
    const i = index(m.startedAt);
    if (i >= 0) out[i]![m.outcome === "win" ? "wins" : "losses"]++;
  }
  return out;
}

function RecentDays({ recent, since, short, all }: { recent: FreeplayResponse["recent"]; since: number; short: boolean; all: boolean }) {
  const days = useMemo(() => recentDays(recent, since), [recent, since]);
  const max = Math.max(30 * 60, ...days.map((d) => d.seconds));
  const total = days.reduce((n, d) => n + d.seconds, 0);
  const W = 14 * 24;
  const H = 96;
  const barW = W / days.length - 4;
  const weekday = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: "narrow" });
  const longDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  return (
    <section className={`card ${styles.card}`} aria-labelledby="recent-days">
      <div className={`muted ${styles.cardLabel}`}>
        <span id="recent-days">Last {RECENT_DAYS} days</span>
        <HelpTip about="Last 14 days">
          Bars: freeplay each day{short ? ", short sessions included" : " in sessions of 5 minutes or more"}, whatever the dates and speed picked. Under them: that
          day’s {all ? "match" : "ranked 1s, 2s and 3s"} wins (W) and losses (L), a dot when you played none.
        </HelpTip>
      </div>
      <div className={`num ${styles.cardValue}`}>{formatDuration(total)}</div>
      <svg viewBox={`0 0 ${W} ${H + 18}`} className={styles.bars} role="img" aria-label={`Freeplay minutes for each of the last ${RECENT_DAYS} days; details in the table below.`}>
        <line x1="0" x2={W} y1={H + 0.5} y2={H + 0.5} className={styles.baseline} />
        {days.map((d, i) => {
          const h = d.seconds > 0 ? Math.max(3, (d.seconds / max) * (H - 4)) : 0;
          const x = i * (W / days.length) + 2;
          const record = d.wins + d.losses > 0 ? `, ${all ? "matches" : "ranked"} ${d.wins}–${d.losses}` : "";
          return (
            <g key={d.start}>
              {/* A full-height hit area, so the tooltip works on short bars and empty days. */}
              <rect x={x - 2} y="0" width={barW + 4} height={H} className={styles.hitArea}>
                <title>{`${longDay(d.start)}: ${formatMinutes(d.seconds)} freeplay${record}`}</title>
              </rect>
              {h > 0 && <path d={roundedTop(x, H, barW, h)} className={styles.bar} />}
              <text x={x + barW / 2} y={H + 14} className={styles.axis} textAnchor="middle">
                {weekday(d.start)}
              </text>
            </g>
          );
        })}
      </svg>
      <div className={styles.records} aria-hidden="true">
        {(["wins", "losses"] as const).map((k) => [
          <span key={k} className={k === "wins" ? styles.w : styles.l}>
            {k === "wins" ? "W" : "L"}&nbsp;
          </span>,
          ...days.map((d) => (
            <span key={`${k}${d.start}`} className={`num ${d[k] ? (k === "wins" ? styles.w : styles.l) : ""}`}>
              {d.wins + d.losses > 0 ? d[k] : "·"}
            </span>
          )),
        ])}
      </div>
      <table className="visually-hidden">
        <caption>Freeplay and {all ? "match" : "ranked"} results by day</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Freeplay</th>
            <th scope="col">{all ? "Matches" : "Ranked"}</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.start}>
              <th scope="row">{longDay(d.start)}</th>
              <td>{formatMinutes(d.seconds)}</td>
              <td>{d.wins + d.losses > 0 ? `${d.wins} won, ${d.losses} lost` : "none"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Freeplay and ranked results by week (Monday to Sunday), oldest first. */
export function recentWeeks(recent: FreeplayResponse["recent"], since: number, weeks = RECENT_WEEKS) {
  const starts = Array.from({ length: weeks + 1 }, (_, i) => {
    const d = new Date(since);
    d.setDate(d.getDate() + 7 * i);
    return d.getTime();
  });
  const out = starts.slice(0, weeks).map((start) => ({ start, seconds: 0, wins: 0, losses: 0 }));
  const index = (at: number) => starts.findIndex((s, i) => i < weeks && at >= s && at < starts[i + 1]!);
  for (const f of recent.freeplay) {
    const i = index(f.startedAt);
    if (i >= 0) out[i]!.seconds += f.activeSeconds;
  }
  for (const m of recent.matches) {
    const i = index(m.startedAt);
    if (i >= 0) out[i]![m.outcome === "win" ? "wins" : "losses"]++;
  }
  return out;
}

/**
 * Each week's freeplay beside its ranked results, newest first: a table, so
 * the two measures sit side by side without sharing an axis.
 */
function WeeksCard({ recent, since, short, all }: { recent: FreeplayResponse["recent"]; since: number; short: boolean; all: boolean }) {
  // From the first week with anything in it, newest first.
  const weeks = useMemo(() => {
    const all = recentWeeks(recent, since);
    const first = all.findIndex((w) => w.seconds > 0 || w.wins + w.losses > 0);
    return first < 0 ? [] : all.slice(first).reverse();
  }, [recent, since]);
  if (weeks.length === 0) return null;
  const max = Math.max(60 * 60, ...weeks.map((w) => w.seconds));
  const label = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <section className={`card ${styles.card}`} aria-labelledby="by-week">
      <div className={`muted ${styles.cardLabel}`}>
        <span id="by-week">By week</span>
        <HelpTip about="By week">
          Each week (Monday to Sunday) of the last {RECENT_WEEKS}: freeplay{short ? ", short sessions included" : " in sessions of 5 minutes or more"}, and your win rate in {all ? "all matches" : "ranked 1s, 2s and 3s"}{" "}
          with wins–losses. A few matches in a week say little; look for a pattern over several weeks.
        </HelpTip>
      </div>
      <table className={`${styles.table} ${styles.weeks}`}>
        <thead>
          <tr>
            <th scope="col">Week of</th>
            <th scope="col">Freeplay</th>
            <th scope="col">{all ? "Matches" : "Ranked"}</th>
          </tr>
        </thead>
        <tbody>
          {weeks.map((w) => {
            const n = w.wins + w.losses;
            return (
              <tr key={w.start}>
                <th scope="row">{label(w.start)}</th>
                <td>
                  <span className={styles.weekBar}>
                    <span className={styles.weekFill} style={{ width: `${(w.seconds / max) * 100}%` }} />
                  </span>
                  <span className="num">{w.seconds ? formatDuration(w.seconds) : "—"}</span>
                </td>
                <td className="num">
                  {n ? (
                    <>
                      {formatPercent(w.wins / n)} <span className="muted">{`${w.wins}–${w.losses}`}</span>
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** A bar from the baseline up, with 4 px rounded top corners. */
function roundedTop(x: number, base: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  const top = base - h;
  return `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${base}Z`;
}

function WarmupCard({ warmup, short, all }: { warmup: FreeplayResponse["warmup"]; short: boolean; all: boolean }) {
  const minutes = Math.round(warmup.minSeconds / 60);
  const rows: [string, WarmupSide][] = [
    ["Warmed up", warmup.warm],
    ["Not", warmup.cold],
  ];
  const rate = (s: WarmupSide) => (s.matches ? s.wins / s.matches : null);
  return (
    <section className={`card ${styles.card}`} aria-labelledby="warmup">
      <div className={`muted ${styles.cardLabel}`}>
        <span id="warmup">Warming up</span>
        <HelpTip about="Warming up">
          Play sessions (in the dates picked) that began with {short ? `at least ${minutes} minutes of freeplay` : `a freeplay session of ${minutes} minutes or more`}{" "}
          before the first match, against those that didn’t, on their wins and losses in {all ? "all matches" : "ranked 1s, 2s and 3s"}. Score is yours, per match. With few sessions on one side, a difference is likely chance; other things differ too
          (time of day, how tired you are).
        </HelpTip>
      </div>
      {warmup.warm.playSessions + warmup.cold.playSessions === 0 ? (
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          {all ? "No play sessions with a decided match here yet." : "No play sessions with ranked 1s, 2s or 3s here yet."}
        </p>
      ) : (
        <table className={styles.table}>
          <thead>
            <tr>
              <td />
              <th scope="col">Sessions</th>
              <th scope="col">Won</th>
              <th scope="col">Score</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, s]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td className="num">{s.playSessions}</td>
                <td className="num">
                  {formatPercent(rate(s))}
                  {s.matches > 0 && <span className={`muted ${styles.sub}`}>{`${s.wins}–${s.losses}`}</span>}
                </td>
                <td className="num">{s.avgScore === null ? "—" : Math.round(s.avgScore)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** A rolling mean over the last `n` values (fewer at the start). */
const rolling = (values: number[], n: number) => values.map((_, i) => values.slice(Math.max(0, i - n + 1), i + 1).reduce((a, b) => a + b, 0) / Math.min(n, i + 1));

function TouchTrend({ items }: { items: FreeplayItem[] }) {
  const points = items
    .filter((f): f is FreeplayItem & { touchesPerGameMinute: number } => f.touchesPerGameMinute !== null)
    .map((f) => ({ at: f.startedAt, v: f.touchesPerGameMinute }))
    .reverse();
  if (points.length < 3)
    return (
      <section className={`card ${styles.card}`} aria-labelledby="trend">
        <div className={`muted ${styles.cardLabel}`}>
          <span id="trend">Touches per minute</span>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          A trend shows after a few sessions with a known game speed.
        </p>
      </section>
    );
  const avg = rolling(
    points.map((p) => p.v),
    5,
  );
  const W = 336;
  const H = 90;
  const lo = Math.min(...points.map((p) => p.v));
  const hi = Math.max(...points.map((p) => p.v));
  const pad = (hi - lo) * 0.1 || 1;
  const y = (v: number) => H - 4 - ((v - (lo - pad)) / (hi - lo + 2 * pad)) * (H - 8);
  const x = (i: number) => 4 + (i / (points.length - 1)) * (W - 8);
  // With 10 or more, the first 5 against the last 5; fewer would overlap.
  const enough = points.length >= 10;
  const first = avg[4]!;
  const last = avg.at(-1)!;
  const mean = points.reduce((n, p) => n + p.v, 0) / points.length;
  const summary = enough ? `${first.toFixed(1)} in the first 5, ${last.toFixed(1)} in the last 5` : `${mean.toFixed(1)} on average`;
  return (
    <section className={`card ${styles.card}`} aria-labelledby="trend">
      <div className={`muted ${styles.cardLabel}`}>
        <span id="trend">Touches per minute</span>
        <HelpTip about="Touches per minute">
          Each freeplay session listed, oldest to newest: dots are sessions, the line is the average of the last 5. Per minute of game time, so slower
          game speeds aren’t marked down; sessions of unknown speed are left out.
        </HelpTip>
      </div>
      <div className={`num ${styles.cardValue}`}>{(enough ? last : mean).toFixed(1)}</div>
      <div className="muted" style={{ fontSize: 13 }}>
        {enough ? `average of the last 5, from ${first.toFixed(1)} in the first 5` : `average of ${points.length} sessions`}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className={styles.trend} role="img" aria-label={`Touches per game minute over ${points.length} sessions: ${summary}.`}>
        {points.map((p, i) => (
          <circle key={p.at} cx={x(i)} cy={y(p.v)} r="3" className={styles.dot}>
            <title>{`${formatDay(p.at)} ${formatTime(p.at)}: ${p.v.toFixed(1)} touches per minute`}</title>
          </circle>
        ))}
        <path d={avg.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("")} className={styles.line} />
      </svg>
    </section>
  );
}
