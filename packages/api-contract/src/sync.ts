import { z } from "zod";

/**
 * What the desktop app and the Whiff service agree on. Bump when a bundle's
 * shape changes in a way an older service or app can't handle; the service
 * refuses a bundle with another version (409) rather than store it wrong.
 */
export const SYNC_SCHEMA_VERSION = 1;

/**
 * What a device token may do. `sync`: the /sync endpoints (the desktop app
 * pushing and pulling). `api`: the dashboard's own /api, like a signed-in
 * browser (the iOS app). A token never does both, and neither can manage accounts or tokens.
 */
export const DeviceScope = z.enum(["sync", "api"]);
export type DeviceScope = z.infer<typeof DeviceScope>;

export const CreateDeviceBody = z.object({
  name: z.string().trim().min(1).max(60),
  scope: DeviceScope,
});
export type CreateDeviceBody = z.infer<typeof CreateDeviceBody>;

export interface DeviceInfo {
  id: string;
  name: string;
  scope: DeviceScope;
  /** The start of the token, to tell tokens apart. The rest is never shown again. */
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
}
/** The answer to creating a token: the only time the whole token is shown. */
export interface CreatedDevice extends DeviceInfo {
  token: string;
}
export interface DevicesResponse {
  devices: DeviceInfo[];
}

/** GET /sync/hello: who the token belongs to and what the service speaks. */
export interface SyncHello {
  schemaVersion: number;
  username: string;
  sessions: number;
}

const ARRAYS = ["players", "goals", "touches", "crossbarHits", "statEvents", "trainingAttempts", "carSummaries", "replayFrames", "boostPickups"] as const;

/**
 * One session with everything under it: the same object the sessionizer makes and
 * `StatsDb.saveSession` writes. Only its envelope is checked here (the shape the
 * database writer relies on); the rest is the collector's own `Session` type.
 */
export const SessionBundle = z.object({
  schemaVersion: z.number().int(),
  /** A fingerprint of the session's content (the app's choice; the service only stores it), so an unchanged session isn't sent again. */
  hash: z.string().min(8).max(128),
  session: z
    .object({
      id: z.string().min(1).max(200),
      kind: z.enum(["match", "freeplay", "training", "replay"]),
      startedAt: z.number(),
      endedAt: z.number(),
      ...Object.fromEntries(ARRAYS.map((k) => [k, z.array(z.unknown())])),
    })
    .loose(),
});
export type SessionBundle = z.infer<typeof SessionBundle>;

export interface SessionHashes {
  items: { id: string; hash: string }[];
}

/** One replay's analysis as the app stored it (`data` is the analysis as JSON). */
export const ReplayAnalysisRow = z.object({
  replayId: z.string().min(1).max(64),
  matchGuid: z.string().max(64).nullable(),
  analyzer: z.string().min(1).max(100),
  analyzedAt: z.number(),
  error: z.string().max(2000).nullable(),
  data: z.string().max(8_000_000).nullable(),
});
export type ReplayAnalysisRow = z.infer<typeof ReplayAnalysisRow>;
export const ReplayAnalysisBody = z.object({ rows: z.array(ReplayAnalysisRow).max(50) });
export type ReplayAnalysisBody = z.infer<typeof ReplayAnalysisBody>;
export interface ReplayAnalysisIndex {
  items: { replayId: string; analyzer: string; analyzedAt: number }[];
}

/** What ballchasing has for the user's matches: uploaded replays, and the answers to "is this match there?". */
export const BallchasingBody = z.object({
  uploads: z
    .array(z.object({ replayId: z.string().min(1).max(64), ballchasingId: z.string().max(64).nullable(), how: z.enum(["uploaded", "duplicate", "already", "downloaded"]), at: z.number() }))
    .max(500),
  checks: z.array(z.object({ matchGuid: z.string().min(1).max(64), found: z.boolean(), checkedAt: z.number() })).max(500),
});
export type BallchasingBody = z.infer<typeof BallchasingBody>;

/** Matches deleted in the app: session IDs and `guid:<MATCHGUID>` keys. They stay deleted. */
export const DeletedBody = z.object({ keys: z.array(z.string().min(1).max(100)).max(1000) });
export type DeletedBody = z.infer<typeof DeletedBody>;

export interface SyncSaved {
  /** False when the match was deleted in the app, so it was not stored. */
  saved: boolean;
}
export interface SyncCount {
  count: number;
}
