import { useEffect, useState } from "react";
import type { LiveActivity } from "@rl/api-contract";
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useConfig, useLaunchGame, useLogout, useMe, useSettings } from "../lib/api.tsx";
import { LiveStatusContext, useLiveStatus } from "../lib/live.ts";
import { cacheUi, cachedUi, defaultSessionsSearch } from "../lib/ui-prefs.ts";
import { MeBanner } from "./MeBanner.tsx";
import { HeaderPlay } from "./ReplayPanels.tsx";
import { SETTINGS_TABS, SettingsDialog, type SettingsTab } from "./SettingsDialog.tsx";
import styles from "./AppShell.module.css";

/** How long the indicator says "Launching…" before going back to "Game not running". */
const LAUNCH_WAIT_MS = 3 * 60_000;

export function AppShell() {
  const live = useLiveStatus();
  const settings = useSettings();
  // Served by a Whiff service: no game and no settings file; an account instead.
  const server = settings.data?.server === true;
  const config = useConfig();
  const ui = config.data?.ui ?? cachedUi();
  useEffect(() => {
    if (config.data) cacheUi(config.data.ui);
  }, [config.data]);

  // Settings open as #settings or #settings/<tab>, so the tray (and Back) can drive them.
  const hash = useRouterState({ select: (s) => s.location.hash });
  const navigate = useNavigate();
  const settingsTab = hash === "settings" || hash.startsWith("settings/") ? ((hash.split("/")[1] ?? "general") as SettingsTab) : null;
  const openSettings = (tab: SettingsTab) =>
    void navigate({ to: ".", search: (prev: Record<string, unknown>) => prev, hash: `settings/${tab}`, replace: settingsTab !== null });
  const closeSettings = () => void navigate({ to: ".", search: (prev: Record<string, unknown>) => prev, hash: "", replace: true });
  const launch = useLaunchGame();
  const { reset } = launch;

  const launching = launch.isPending || (launch.data?.ok === true && launch.data.status === "launching");
  // Back to normal once the game connects, or after a while if it never does.
  useEffect(() => {
    if (!launching) return;
    if (live.gameConnected) return void reset();
    const t = setTimeout(reset, LAUNCH_WAIT_MS);
    return () => clearTimeout(t);
  }, [launching, live.gameConnected, reset]);

  const canLaunch = live.connected && !live.gameConnected && settings.data?.canLaunchGame === true && !launching;
  const status = !live.connected
    ? "Collector offline"
    : live.gameConnected
      ? "Game connected"
      : launching
        ? "Launching Rocket League…"
        : "Game not running";
  const failure = launch.isError
    ? "Couldn’t reach the collector."
    : launch.data && !launch.data.ok && !live.gameConnected
      ? `Couldn’t launch: ${launch.data.reason}.`
      : null;

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.bar}>
          <Link to="/sessions" className={styles.brand}>
            Whiff
          </Link>
          <nav aria-label="Main" className={styles.nav}>
            {/* The router sets aria-current="page" on the active link; ignore filters when matching. */}
            <Link to="/sessions" search={defaultSessionsSearch(ui)} className={styles.navLink} activeOptions={{ includeSearch: false }}>
              Sessions
            </Link>
            <Link to="/practice" className={styles.navLink} activeOptions={{ includeSearch: false }}>
              Practice
            </Link>
            <Link to="/trends" className={styles.navLink} activeOptions={{ includeSearch: false }}>
              Trends
            </Link>
            <Link to="/teammates" className={styles.navLink} activeOptions={{ includeSearch: false }}>
              Teammates
            </Link>
            <Link to="/about" className={styles.navLink}>
              About
            </Link>
          </nav>
          {server && <Account />}
          {!server && <HeaderPlay className={styles.play} />}
          {!server && (
            <div className={styles.status} role="status">
              {canLaunch ? (
                <button type="button" className={styles.launch} onClick={() => launch.mutate()}>
                  <span className={styles.dot} aria-hidden="true" />
                  {status}
                  <span className={styles.launchAction}>Launch</span>
                </button>
              ) : (
                <>
                  <span className={styles.dot} data-on={live.gameConnected} data-busy={launching} aria-hidden="true" />
                  {status}
                  {live.activity && <Elapsed activity={live.activity} />}
                </>
              )}
              {failure && <span className={styles.failure}>{failure}</span>}
            </div>
          )}
          {!server && (
            <button type="button" className={styles.gear} aria-label="Settings" title="Settings" onClick={() => openSettings("general")}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          )}
        </div>
      </header>
      <div className={styles.content} data-scroll-restoration-id="content">
        <LiveStatusContext.Provider value={live}>
          <MeBanner />
          <Outlet />
        </LiveStatusContext.Provider>
      </div>
      {!server && settingsTab && (
        <SettingsDialog
          tab={SETTINGS_TABS.some((t) => t.id === settingsTab) ? settingsTab : "general"}
          onTab={openSettings}
          onClose={closeSettings}
        />
      )}
    </div>
  );
}

/** Who is signed in, and a way out (a Whiff service only). */
function Account() {
  const me = useMe();
  const logout = useLogout();
  return (
    <div className={styles.account}>
      <Link to="/devices" className={styles.signOut}>
        Devices
      </Link>
      <span>{me.data?.user.username}</span>
      <button type="button" className={styles.signOut} disabled={logout.isPending} onClick={() => logout.mutate()}>
        Sign out
      </button>
    </div>
  );
}

const TIMED: Partial<Record<LiveActivity["kind"], string>> = { freeplay: "Freeplay", training: "Training" };

/** m:ss, or h:mm:ss from an hour. */
export function formatElapsed(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Time played, without pauses (as Practice counts it). */
export function activeMs(a: LiveActivity, now: number): number {
  return now - a.startedAt - a.pausedMs - (a.pausedAt === null ? 0 : now - a.pausedAt);
}

/**
 * How long this freeplay or training has been played, ticking each second and
 * stopped while paused. Its own
 * component so the tick re-renders only this; role="timer" keeps screen
 * readers from announcing every second inside the status region.
 */
function Elapsed({ activity }: { activity: LiveActivity }) {
  const label = TIMED[activity.kind];
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!label || activity.pausedAt !== null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [label, activity.pausedAt]);
  if (!label) return null;
  return (
    <span className={styles.elapsed} role="timer" aria-live="off" data-paused={activity.pausedAt !== null}>
      {label} <span className="num">{formatElapsed(activeMs(activity, now))}</span>
      {activity.pausedAt !== null && " · paused"}
    </span>
  );
}
