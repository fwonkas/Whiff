import type { LoginBody, MeResponse } from "./auth.ts";
import type { CreateDeviceBody, CreatedDevice, DevicesResponse, ServiceBallchasing } from "./sync.ts";
import type { ShareInfo, SharedMatch, SharesResponse } from "./share.ts";
import type { FreeplayQuery, PatchPlayerBody, PatchSessionBody, PlaySessionsQuery, PutPackBody, SessionsQuery, SummaryQuery, TrendsQuery } from "./queries.ts";
import type { SyncStatus, SyncTestResponse } from "./sync.ts";
import type { AppUpdateResponse, BallchasingTestResponse, ConfigPatch, ConfigPatchResponse, ConfigResponse, MeCandidate, OpenTarget, TeammateSuggestion } from "./config.ts";
import type { ReplayActionResponse, ReplaysResponse, BallchasingFetchResponse, LaunchGameResponse, ReplayGotoResponse, ReplayAnalysisResponse, ReviewResponse, SettingsResponse } from "./responses.ts";
import type {
  FreeplayResponse,
  PlayerResponse,
  PlayersResponse,
  HealthResponse,
  Pack,
  PlaySessionsResponse,
  PracticeResponse,
  SessionDetailResponse,
  SessionsResponse,
  SummaryResponse,
  TagsResponse,
  TrendsResponse,
} from "./responses.ts";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Params = Record<string, string | number | boolean | string[] | undefined>;

const toQuery = (params: Params = {}) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    // A false flag is the same as none.
    if (v === undefined || v === false) continue;
    q.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : "";
};

/**
 * A small typed client for the collector's API. `baseUrl` is empty in the
 * browser (same origin, or Vite's dev proxy) and a full URL in tests.
 */
export function createApiClient(baseUrl = "", fetchImpl: typeof fetch = (...a) => fetch(...a)) {
  const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ApiError(res.status, text || res.statusText);
    }
    if (res.status === 204) return null as T;
    return (await res.json()) as T;
  };
  const get = <T>(path: string, params?: Params) => request<T>("GET", path + toQuery(params));

  return {
    health: () => get<HealthResponse>("/api/health"),
    /** Who is signed in. 401 on a Whiff service when nobody is; 404 on the desktop app, which has no accounts. */
    me: () => get<MeResponse>("/api/auth/me"),
    login: (body: LoginBody) => request<MeResponse>("POST", "/api/auth/login", body),
    logout: () => request<null>("POST", "/api/auth/logout"),
    /** Device tokens (a Whiff service, signed in with the browser). */
    devices: () => get<DevicesResponse>("/api/devices"),
    createDevice: (body: CreateDeviceBody) => request<CreatedDevice>("POST", "/api/devices", body),
    revokeDevice: (id: string) => request<null>("DELETE", `/api/devices/${encodeURIComponent(id)}`),
    /** Share links (service only): the ones for a match, make one, stop one. */
    shares: (sessionId: string) => get<SharesResponse>(`/api/shares?sessionId=${encodeURIComponent(sessionId)}`),
    createShare: (sessionId: string, expiresInDays: number | null, allowReplay = false) => request<ShareInfo>("POST", "/api/shares", { sessionId, expiresInDays, allowReplay }),
    revokeShare: (token: string) => request<null>("DELETE", `/api/shares/${encodeURIComponent(token)}`),
    /** The match behind a share link (no sign-in). */
    sharedMatch: (token: string) => get<SharedMatch>(`/api/shared/${encodeURIComponent(token)}`),
    /** The shared match's replay analysis, player IDs made up (no sign-in). */
    sharedAnalysis: (token: string) => get<ReplayAnalysisResponse>(`/api/shared/${encodeURIComponent(token)}/analysis`),
    /** The service's ballchasing token, for downloading replays you keep on it (service only). */
    serviceBallchasing: () => get<ServiceBallchasing>("/api/service/ballchasing"),
    setServiceBallchasing: (token: string) => request<ServiceBallchasing>("PUT", "/api/service/ballchasing", { token }),
    /** Look for kept replays now, asking ballchasing again even for matches it recently didn't have. */
    runServiceBallchasing: () => request<ServiceBallchasing>("POST", "/api/service/ballchasing/run"),
    clearServiceBallchasing: () => request<ServiceBallchasing>("DELETE", "/api/service/ballchasing"),
    settings: () => get<SettingsResponse>("/api/settings"),
    sessions: (q: Partial<SessionsQuery> = {}) => get<SessionsResponse>("/api/sessions", q),
    summary: (q: Partial<SummaryQuery> = {}) => get<SummaryResponse>("/api/summary", q),
    session: (id: string) => get<SessionDetailResponse>(`/api/sessions/${encodeURIComponent(id)}`),
    /** The Trends page: wins against losses, a stat over time and splits. */
    trends: (q: Partial<TrendsQuery> = {}) => get<TrendsResponse>("/api/trends", q as Params),
    playSessions: (q: Partial<PlaySessionsQuery> = {}) => get<PlaySessionsResponse>("/api/play-sessions", q),
    practice: () => get<PracticeResponse>("/api/practice"),
    /** The Practice page: freeplay sessions and their cards. */
    freeplay: (q: Partial<FreeplayQuery> = {}) => get<FreeplayResponse>("/api/freeplay", q),
    packs: () => get<Pack[]>("/api/packs"),
    /** Players who've been on my team. */
    players: () => get<PlayersResponse>("/api/players"),
    player: (id: string) => get<PlayerResponse>(`/api/players/${encodeURIComponent(id)}`),
    patchPlayer: (id: string, body: PatchPlayerBody) => request<PlayerResponse>("PATCH", `/api/players/${encodeURIComponent(id)}`, body),
    /** Tags in use, for suggestions. */
    tags: () => get<TagsResponse>("/api/tags"),
    patchSession: (id: string, body: PatchSessionBody) =>
      request<SessionDetailResponse["session"]>("PATCH", `/api/sessions/${encodeURIComponent(id)}`, body),
    putPack: (code: string, body: PutPackBody) => request<Pack>("PUT", `/api/packs/${encodeURIComponent(code)}`, body),
    review: (id: string) => get<ReviewResponse>(`/api/sessions/${encodeURIComponent(id)}/review`),
    /** Positioning, boost and challenges from the match's saved replay. */
    analysis: (id: string) => get<ReplayAnalysisResponse>(`/api/sessions/${encodeURIComponent(id)}/analysis`),
    replayGoto: (body: { replayId: string; frame: number; leadSeconds?: number; camera?: "mine" | "director" | "keep"; launch?: boolean }) => request<ReplayGotoResponse>("POST", "/api/replay/goto", body),
    /** Open a saved replay in the game from the start. */
    replayWatch: (replayId: string, launch?: boolean) => request<ReplayGotoResponse>("POST", "/api/replay/watch", { replayId, launch }),
    /** Delete a match from the database (the raw recording stays; re-ingesting skips it). */
    deleteSession: (id: string) => request<null>("DELETE", `/api/sessions/${encodeURIComponent(id)}`),
    /** Download a match's replay from ballchasing into the replays folder. */
    /** Copy a match's replay from the Whiff service into the game's replays folder (desktop app only). */
    fetchReplayFromService: (id: string) => request<BallchasingFetchResponse>("POST", `/api/sessions/${encodeURIComponent(id)}/replay/service`),
    fetchReplayFromBallchasing: (id: string) => request<BallchasingFetchResponse>("POST", `/api/sessions/${encodeURIComponent(id)}/replay/ballchasing`),
    /** Start Rocket League (desktop app only). */
    launchGame: () => request<LaunchGameResponse>("POST", "/api/game/launch"),
    /** The Replays screen. */
    replays: () => get<ReplaysResponse>("/api/replays"),
    startBackfill: (includeRecorded = false, quitWhenDone = false) =>
      request<ReplayActionResponse>("POST", "/api/replays/backfill", { includeRecorded, quitWhenDone }),
    /** Change, while replays play, whether the game is closed when they finish. */
    setBackfillQuit: (on: boolean) => request<ReplayActionResponse>("POST", "/api/replays/backfill/quit-when-done", { on }),
    stopBackfill: () => request<ReplayActionResponse>("POST", "/api/replays/backfill/stop"),
    fetchMissingFromBallchasing: () => request<ReplayActionResponse>("POST", "/api/replays/ballchasing"),
    /** The settings screen. */
    config: () => get<ConfigResponse>("/api/config"),
    patchConfig: (body: ConfigPatch) => request<ConfigPatchResponse>("PATCH", "/api/config", body),
    teammateSuggestions: () => get<TeammateSuggestion[]>("/api/config/teammates"),
    meCandidates: () => get<MeCandidate[]>("/api/config/me-candidates"),
    testBallchasing: (token?: string) => request<BallchasingTestResponse>("POST", "/api/config/ballchasing-test", token ? { token } : {}),
    keepReplay: (matchGuid: string, keep: boolean) => request<{ ok: true }>("POST", `/api/replays/${matchGuid}/keep`, { keep }),
    syncStatus: () => get<SyncStatus>("/api/sync/status"),
    testSync: (url?: string, token?: string) => request<SyncTestResponse>("POST", "/api/sync/test", { url, token }),
    syncNow: () => request<SyncStatus>("POST", "/api/sync/now"),
    pickFolder: (title: string, defaultPath?: string) => request<{ ok: true; path: string | null }>("POST", "/api/config/pick-folder", { title, defaultPath }),
    restartApp: () => request<{ ok: true }>("POST", "/api/app/restart"),
    openInApp: (what: OpenTarget) => request<{ ok: true }>("POST", "/api/app/open", { what }),
    /** The desktop app's update, if one was found. */
    appUpdate: () => get<AppUpdateResponse>("/api/app/update"),
    /** Download it if needed, install it and restart. */
    installUpdate: () => request<{ ok: true }>("POST", "/api/app/update"),
  };
}
export type ApiClient = ReturnType<typeof createApiClient>;
