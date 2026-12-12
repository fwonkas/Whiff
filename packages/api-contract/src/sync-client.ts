import { ApiError } from "./client.ts";
import {
  SYNC_SCHEMA_VERSION,
  type BallchasingBody,
  type DeletedBody,
  type FieldChangesResponse,
  type RecordingList,
  type ReplayFileList,
  type FieldEditsBody,
  type FieldEditsResult,
  type ReplayAnalysisBody,
  type ReplayAnalysisIndex,
  type SessionBundle,
  type SessionHashes,
  type SyncCount,
  type SyncHello,
  type SyncSaved,
} from "./sync.ts";

/** gzip a string. CompressionStream is in Node 22 and in browsers. */
export async function gzipText(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The desktop app's (and the push tool's) client for a Whiff service's /sync
 * endpoints. Bodies go up gzipped: a session with its touches and boost pickups
 * is large and compresses well.
 */
export function createSyncClient(baseUrl: string, token: string, fetchImpl: typeof fetch = (...a) => fetch(...a)) {
  const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    let payload: Uint8Array<ArrayBuffer> | undefined;
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      headers["content-encoding"] = "gzip";
      payload = await gzipText(JSON.stringify(body));
    }
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/sync${path}`, { method, headers, body: payload });
    if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => "")) || res.statusText);
    return (await res.json()) as T;
  };

  return {
    /** Who the token is for and which schema the service speaks. */
    hello: () => request<SyncHello>("GET", "/hello"),
    /** The hash of every session the service has, to send only what changed. */
    sessionHashes: () => request<SessionHashes>("GET", "/sessions"),
    putSession: (session: SessionBundle["session"], hash: string) =>
      request<SyncSaved>("PUT", `/sessions/${encodeURIComponent(session.id)}`, { schemaVersion: SYNC_SCHEMA_VERSION, hash, session } satisfies SessionBundle),
    analysisIndex: () => request<ReplayAnalysisIndex>("GET", "/replay-analysis"),
    putAnalysis: (body: ReplayAnalysisBody) => request<SyncCount>("POST", "/replay-analysis", body),
    putBallchasing: (body: BallchasingBody) => request<SyncCount>("POST", "/ballchasing", body),
    putDeleted: (body: DeletedBody) => request<SyncCount>("POST", "/deleted", body),
    /** The recordings the service has (name, size, checksum). */
    recordings: () => request<RecordingList>("GET", "/recordings"),
    /** Backs up a finished recording (the gzipped file as it is). Same name and checksum again changes nothing. */
    putRecording: async (name: string, bytes: Uint8Array<ArrayBuffer>, sha256: string): Promise<SyncSaved> => {
      const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/sync/recordings/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/gzip", "x-whiff-sha256": sha256 },
        body: bytes,
      });
      if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => "")) || res.statusText);
      return (await res.json()) as SyncSaved;
    },
    /** The replay files the service holds (id, size, checksum). */
    replays: () => request<ReplayFileList>("GET", "/replays"),
    /** Puts a saved replay on the service. The same id and checksum again changes nothing. */
    putReplay: async (replayId: string, bytes: Uint8Array<ArrayBuffer>, sha256: string): Promise<SyncSaved> => {
      const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/sync/replays/${encodeURIComponent(replayId)}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream", "x-whiff-sha256": sha256 },
        body: bytes,
      });
      if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => "")) || res.statusText);
      return (await res.json()) as SyncSaved;
    },
    /** A recording back from the service, with the checksum it was stored under. */
    getRecording: async (name: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }> => {
      const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/sync/recordings/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } });
      if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => "")) || res.statusText);
      return { bytes: new Uint8Array(await res.arrayBuffer()), sha256: res.headers.get("x-whiff-sha256") ?? "" };
    },
    /** A replay file back from the service, with the checksum it was stored under. */
    getReplay: async (replayId: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }> => {
      const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/sync/replays/${encodeURIComponent(replayId)}`, { headers: { authorization: `Bearer ${token}` } });
      if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => "")) || res.statusText);
      return { bytes: new Uint8Array(await res.arrayBuffer()), sha256: res.headers.get("x-whiff-sha256") ?? "" };
    },
    /** Edits made here (notes, tags, stars...). */
    putEdits: (body: FieldEditsBody) => request<FieldEditsResult>("POST", "/edits", body),
    /** Edits made on the service or other devices after sequence number `since`; with `waitSeconds` (up to 25) it holds the request until there is one. */
    changes: (since: number, limit = 500, waitSeconds = 0) => request<FieldChangesResponse>("GET", `/changes?since=${since}&limit=${limit}${waitSeconds ? `&wait=${waitSeconds}` : ""}`),
  };
}
export type SyncClient = ReturnType<typeof createSyncClient>;
