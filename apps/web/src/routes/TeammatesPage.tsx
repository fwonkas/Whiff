import { useState } from "react";
import { getRouteApi, Link, useNavigate, useParams } from "@tanstack/react-router";
import type { PlayerAverages, PlayerListItem, PlayerResponse } from "@rl/api-contract";
import { ChipMenu } from "../components/FilterChips.tsx";
import chipStyles from "../components/FilterChips.module.css";
import { HelpTip } from "../components/HelpTip.tsx";
import { NotesEditor } from "../components/match/MatchNotes.tsx";
import { KnownStar } from "../components/StarToggle.tsx";
import { TagField, TagList } from "../components/Tags.tsx";
import { useConfig, usePatchConfig, usePatchPlayer, usePlayer, usePlayers } from "../lib/api.tsx";
import { formatDay, formatPercent, formatTime, playlistShort, resultLabel } from "../lib/format.ts";
import type { TeammatesFilters } from "../router.tsx";
import styles from "./TeammatesPage.module.css";

const route = getRouteApi("/teammates");

/** Listed by default: known teammates and anyone played with at least this many times. */
export const REGULAR = 2;

/** The name I gave a known teammate in Settings, else the one they last played under. */
function useDisplayName() {
  const config = useConfig();
  const nick = new Map((config.data?.knownTeammates ?? []).filter((t) => t.name).map((t) => [t.primaryId, t.name!]));
  return (p: { primaryId: string; name: string }) => nick.get(p.primaryId) ?? p.name;
}

const pts = (d: number) => `${d > 0 ? "+" : d < 0 ? "−" : "±"}${Math.abs(Math.round(d * 100))} pts`;

/**
 * Everyone who has been on my team: known teammates (starred) and, by
 * default, anyone played with twice or more; "Everyone" shows the rest.
 * Each with our record together; the name opens their page.
 */
export function TeammatesPage() {
  const filters = route.useSearch();
  const navigate = useNavigate({ from: "/teammates" });
  const players = usePlayers();
  const config = useConfig();
  const name = useDisplayName();
  const known = new Set((config.data?.knownTeammates ?? []).map((t) => t.primaryId));
  const data = players.data;
  const set = (patch: Partial<TeammatesFilters>) => void navigate({ search: (prev: TeammatesFilters) => ({ ...prev, ...patch }), replace: true });

  const q = filters.q?.trim().toLowerCase();
  const tag = filters.tag?.toLowerCase();
  const isKnown = (p: PlayerListItem) => known.has(p.primaryId) || (!config.data && p.known);
  const shown = (data?.players ?? [])
    .filter((p) => filters.all || q || isKnown(p) || p.matches >= REGULAR)
    .filter((p) => !q || name(p).toLowerCase().includes(q) || p.name.toLowerCase().includes(q))
    .filter((p) => !tag || p.tags.some((t) => t.toLowerCase() === tag))
    // Known first, then most matches together.
    .sort((a, b) => Number(isKnown(b)) - Number(isKnown(a)) || b.matches - a.matches || b.lastPlayedAt - a.lastPlayedAt);
  const hidden = (data?.players.length ?? 0) - (data?.players ?? []).filter((p) => isKnown(p) || p.matches >= REGULAR).length;
  const overall = data && data.overall.wins + data.overall.losses ? data.overall.wins / (data.overall.wins + data.overall.losses) : null;

  return (
    <main className="page">
      <div className={styles.titleRow}>
        <h1 className="page-title">Teammates</h1>
        {data && (
          <div className="muted" style={{ fontSize: 14 }}>
            {data.players.length} players on your team so far · {known.size} known
          </div>
        )}
      </div>
      <div className={styles.filters}>
        <div className="chips" role="group" aria-label="Players">
          <button type="button" className="chip" aria-pressed={!filters.all} onClick={() => set({ all: undefined })}>
            Known and regulars
          </button>
          <button type="button" className={`chip ${chipStyles.other}`} aria-pressed={!!filters.all} onClick={() => set({ all: true })}>
            Everyone
            {!filters.all && hidden > 0 && <span className={`num ${chipStyles.count}`}>{hidden} more</span>}
          </button>
        </div>
        {data && data.tagCounts.length > 0 && (
          <div className="chips" role="group" aria-label="Tag">
            <ChipMenu label={filters.tag ?? "Any tag"} active={filters.tag !== undefined} name="Tag">
              {(close) => (
                <>
                  <Link to="/teammates" search={(prev: TeammatesFilters) => ({ ...prev, tag: undefined })} className={chipStyles.option} onClick={close} activeOptions={{ includeSearch: true, explicitUndefined: true }}>
                    Any tag
                  </Link>
                  {data.tagCounts.map((t) => (
                    <Link key={t.tag} to="/teammates" search={(prev: TeammatesFilters) => ({ ...prev, tag: t.tag })} className={chipStyles.option} onClick={close} activeOptions={{ includeSearch: true, explicitUndefined: true }}>
                      {t.tag}
                      <span className="num muted">{t.count}</span>
                    </Link>
                  ))}
                </>
              )}
            </ChipMenu>
          </div>
        )}
        <input
          type="search"
          className={styles.search}
          placeholder="Find a player"
          aria-label="Find a player"
          value={filters.q ?? ""}
          onChange={(e) => set({ q: e.target.value || undefined })}
        />
      </div>

      {players.isPending ? (
        <p className="muted">Loading teammates…</p>
      ) : players.isError ? (
        <p role="alert" className="notice">
          Couldn’t load teammates: {players.error.message}. Is the collector running?
        </p>
      ) : shown.length === 0 ? (
        <p className="muted">{data!.players.length === 0 ? "Nobody has been on your team yet." : "No players match."}</p>
      ) : (
        <section className={`card ${styles.list}`} aria-label="Players">
          <div className={`${styles.row} ${styles.head}`} aria-hidden="true">
            <span />
            <span className={styles.name}>Player</span>
            <span className={styles.matches}>Matches</span>
            <span className={styles.record}>Won together</span>
            <span className={styles.last}>Last played</span>
          </div>
          <ul className={styles.rows}>
            {shown.map((p) => {
              const rate = p.winRate;
              return (
                <li key={p.primaryId} className={styles.item}>
                  <span className={styles.star}>
                    <KnownStar primaryId={p.primaryId} name={p.name} />
                  </span>
                  <Link to="/players/$id" params={{ id: p.primaryId }} className={styles.row}>
                    <span className={styles.name}>
                      <span className={styles.playerName}>{name(p)}</span>
                      {name(p) !== p.name && <span className="muted"> ({p.name})</span>}
                      {p.hasNote && (
                        <span className={styles.noteMark} title="Has notes">
                          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                            <path d="M3 2h7l3 3v9H3z M10 2v3h3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                          </svg>
                          <span className="visually-hidden">, has notes</span>
                        </span>
                      )}
                      <TagList className={styles.tags} tags={p.tags} teammates={[]} />
                    </span>
                    <span className={`num ${styles.matches}`}>
                      {p.matches}
                      <span className={styles.narrow}> {p.matches === 1 ? "match" : "matches"}</span>
                    </span>
                    <span className={`num ${styles.record}`}>
                      {rate === null ? (
                        "—"
                      ) : (
                        <>
                          {formatPercent(rate)} <span className="muted">{`${p.wins}–${p.losses}`}</span>
                          {overall !== null && p.wins + p.losses >= 5 && <span className={styles.vs}>{pts(rate - overall)}</span>}
                        </>
                      )}
                    </span>
                    <span className={`muted ${styles.last}`}>{formatDay(p.lastPlayedAt)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {overall !== null && (
            <p className={`muted ${styles.foot}`}>
              Points against your {formatPercent(overall)} overall, from 5 matches won or lost together. The star makes a known teammate: their matches
              count as with teammates.
            </p>
          )}
        </section>
      )}
    </main>
  );
}

const AVG_ROWS: { key: keyof Omit<PlayerAverages, "matches">; label: string }[] = [
  { key: "score", label: "Score" },
  { key: "goals", label: "Goals" },
  { key: "assists", label: "Assists" },
  { key: "saves", label: "Saves" },
  { key: "shots", label: "Shots" },
];
const fmt = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? "—" : v.toFixed(digits));

/** One player: our record, how I play with them and without, how they play with me, my notes and tags, and our matches. */
export function PlayerPage() {
  const { id } = useParams({ from: "/players/$id" });
  const player = usePlayer(id);
  const players = usePlayers();
  const patch = usePatchPlayer();
  const name = useDisplayName();
  if (player.isPending) return <main className="page muted">Loading…</main>;
  if (player.isError)
    return (
      <main className="page">
        <p role="alert" className="notice">
          {player.error.message.includes("not found") ? "This player hasn’t been on your team." : `Couldn’t load this player: ${player.error.message}`}
        </p>
        <Link to="/teammates">All teammates</Link>
      </main>
    );
  const d: PlayerResponse = player.data;
  const p = d.player;
  const display = name(p);
  const others = d.me.without;
  const otherRate = others.wins + others.losses ? others.wins / (others.wins + others.losses) : null;

  return (
    <main className="page">
      <Link to="/teammates" className={styles.back}>
        ← All teammates
      </Link>
      <div className={styles.header}>
        <div className={styles.titleLine}>
          <KnownStar primaryId={p.primaryId} name={p.name} size="title" />
          <h1 className="page-title">{display}</h1>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          {p.matches} {p.matches === 1 ? "match" : "matches"} together · {formatDay(p.firstPlayedAt)} to {formatDay(p.lastPlayedAt)}
          {d.player.names.length > 1 || display !== p.name ? ` · played as ${d.player.names.join(", ")}` : ""}
        </p>
        <Nickname primaryId={p.primaryId} gameName={p.name} />
        <TagField
          tags={p.tags}
          suggestions={(players.data?.tagCounts ?? []).map((t) => t.tag)}
          onSave={(tags) => patch.mutate({ id, body: { tags } })}
          error={patch.isError && patch.variables?.body.tags ? patch.error.message : null}
          link={(tag) => ({ to: "/teammates", search: { tag, all: true }, title: `Players tagged ${tag}` })}
        />
        <NotesEditor
          id={`player-${p.primaryId}`}
          note={p.note}
          saving={patch.isPending}
          error={patch.isError && patch.variables?.body.note !== undefined ? patch.error.message : null}
          onSave={(note, done) => patch.mutate({ id, body: { note } }, { onSuccess: done })}
        />
      </div>

      <div className={styles.cards}>
        <section className={`card ${styles.card}`} aria-labelledby="together">
          <h2 id="together" className={styles.cardTitle}>
            Together
          </h2>
          <div className={styles.big}>
            <span className="num">{formatPercent(p.winRate)}</span>
            <span className="muted"> won · {`${p.wins}–${p.losses}`}</span>
          </div>
          {otherRate !== null && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              {formatPercent(otherRate)} in your other matches of the same modes ({`${others.wins}–${others.losses}`})
            </p>
          )}
          {d.byMode.length > 1 && (
            <table className={styles.table}>
              <tbody>
                {d.byMode.map((m) => (
                  <tr key={m.teamSize}>
                    <th scope="row">{m.teamSize}s</th>
                    <td className="num">{m.matches} matches</td>
                    <td className="num">
                      {m.wins + m.losses ? formatPercent(m.wins / (m.wins + m.losses)) : "—"} <span className="muted">{`${m.wins}–${m.losses}`}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className={`card ${styles.card}`} aria-labelledby="you-with">
          <div className={styles.cardHead}>
            <h2 id="you-with" className={styles.cardTitle}>
              You, with {display}
            </h2>
            <HelpTip about={`You, with ${display}`}>
              Your averages per match won or lost with them, against your other matches of the same team sizes. Small numbers of matches together swing a
              lot.
            </HelpTip>
          </div>
          <table className={styles.table}>
            <thead>
              <tr>
                <td />
                <th scope="col">With</th>
                <th scope="col">Without</th>
              </tr>
            </thead>
            <tbody>
              {AVG_ROWS.map((r) => (
                <tr key={r.key}>
                  <th scope="row">{r.label}</th>
                  <td className="num">{fmt(d.me.withThem[r.key], r.key === "score" ? 0 : 2)}</td>
                  <td className="num muted">{fmt(d.me.without[r.key], r.key === "score" ? 0 : 2)}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">Touch share</th>
                <td className="num">{formatPercent(d.me.withThem.touchShare)}</td>
                <td className="num muted">{formatPercent(d.me.without.touchShare)}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <section className={`card ${styles.card}`} aria-labelledby="them">
          <h2 id="them" className={styles.cardTitle}>
            {display}, with you
          </h2>
          <table className={styles.table}>
            <tbody>
              {AVG_ROWS.map((r) => (
                <tr key={r.key}>
                  <th scope="row">{r.label}</th>
                  <td className="num">{fmt(d.them[r.key], r.key === "score" ? 0 : 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Per match, over {d.them.matches} won or lost.
          </p>
        </section>
      </div>

      <section className={`card ${styles.matchList}`} aria-labelledby="matches-together">
        <h2 id="matches-together" className={styles.cardTitle}>
          Matches together
        </h2>
        <ul className={styles.rows}>
          {d.matches.map((m) => (
            <li key={m.id}>
              <Link to="/sessions/$id" params={{ id: m.id }} className={styles.matchRow}>
                <span className={styles.when}>
                  {formatDay(m.startedAt)} <span className="muted">{formatTime(m.startedAt)}</span>
                </span>
                <span className={styles.playlist}>{playlistShort(m.playlistId, m.playlistName)}</span>
                <span className={styles.outcome}>
                  <span className="result" data-outcome={m.outcome ?? "none"}>
                    {resultLabel(m.outcome)}
                  </span>{" "}
                  <span className="num">{`${m.goalsFor ?? "?"}–${m.goalsAgainst ?? "?"}`}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

/** For a known teammate, the name to show instead of their game name (kept with the known list in the config). */
function Nickname({ primaryId, gameName }: { primaryId: string; gameName: string }) {
  const config = useConfig();
  const patch = usePatchConfig();
  const list = config.data?.knownTeammates ?? [];
  const entry = list.find((t) => t.primaryId === primaryId);
  const [draft, setDraft] = useState<string | null>(null);
  if (!entry) return null;
  const commit = () => {
    if (draft === null) return;
    const name = draft.trim();
    setDraft(null);
    if (name === (entry.name ?? "")) return;
    patch.mutate({
      knownTeammates: list.map((t) => {
        const n = t.primaryId === primaryId ? name : t.name;
        return { primaryId: t.primaryId, ...(n ? { name: n } : {}) };
      }),
    });
  };
  return (
    <label className={styles.nickname}>
      <span className="muted">Your name for them</span>
      <input
        value={draft ?? entry.name ?? ""}
        placeholder={gameName}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(null);
        }}
      />
    </label>
  );
}
