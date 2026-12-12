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
/** The service's own ballchasing token (never sent back) and how its downloads are going. */
export interface ServiceBallchasing {
  set: boolean;
  /** When the service last looked for kept replays on ballchasing. */
  lastRunAt: number | null;
  /** Replays downloaded in that run, and the problem if it stopped. */
  lastFound: number;
  lastError: string | null;
  /** What that run saw, e.g. how many kept replays there were and why some were skipped. */
  lastNote?: string | null;
}
export const PutServiceBallchasingBody = z.object({ token: z.string().trim().min(1).max(200) });
export type PutServiceBallchasingBody = z.infer<typeof PutServiceBallchasingBody>;

export interface DevicesResponse {
  devices: DeviceInfo[];
}

/** GET /sync/hello: who the token belongs to and what the service speaks. */
export interface SyncHello {
  schemaVersion: number;
  username: string;
  sessions: number;
  /** The newest sequence number of the edits log; a desktop that remembers a higher one starts over. */
  fieldSeq?: number;
  /** Bytes the service holds for this user. */
  storage?: { recordingsBytes: number; replaysBytes: number };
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

/** What the desktop app's sync with a Whiff service is doing. */
export interface SyncStatus {
  /** off: not set up; idle: up to date as of `lastSyncAt`; syncing; error: `error` says why, and it retries. */
  state: "off" | "idle" | "syncing" | "error";
  error?: string;
  username?: string;
  lastSyncAt?: number;
  /** Edits made here and not yet sent. */
  queued: number;
  /** While the first full send runs. */
  firstPush?: { done: number; total: number };
  /** While recordings are being backed up: files sent of files to send. */
  recordings?: { done: number; total: number };
  /** What the service holds for this user, as of the last round. */
  storage?: { recordingsBytes: number; replaysBytes: number };
  /** While replays are being sent. */
  replays?: { done: number; total: number };
}
export type SyncTestResponse = { ok: true; username: string; sessions: number } | { ok: false; reason: string };

/**
 * A field a person edits (note, tags, star...) with when and where it was last
 * edited. Keys: `session:<id>:note|starred|pack|tags|left`, `player:<id>:note|tags`,
 * `pack:<code>`, `setting:knownTeammates`. The latest edit wins on both sides.
 */
export const FieldChange = z.object({
  key: z.string().min(1).max(300),
  value: z.unknown(),
  updatedAt: z.number().int().nonnegative(),
  device: z.string().min(1).max(100),
});
export type FieldChange = z.infer<typeof FieldChange>;
export const FieldEditsBody = z.object({ changes: z.array(FieldChange).max(1000) });
export type FieldEditsBody = z.infer<typeof FieldEditsBody>;
export interface FieldEditsResult {
  /** Edits that were the latest and are now in effect on the service. */
  applied: number;
  /** Edits the service already had later versions of. */
  kept: number;
}
export interface FieldChangesResponse {
  changes: (FieldChange & { seq: number })[];
  /** Ask again with `since` set to this to continue; equal to `since` when there is nothing new. */
  last: number;
  /** More changes remain after these. */
  more: boolean;
}

/** A finished raw recording: `2026-11-14T20-13-05.ndjson.gz`. The file being written is never sent. */
export const RECORDING_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.ndjson\.gz$/;
/** The largest recording the service accepts. */
export const MAX_RECORDING_BYTES = 2 * 1024 * 1024 * 1024;
export interface RecordingInfo {
  name: string;
  /** Bytes, as stored (gzipped). */
  size: number;
  sha256: string;
}
export interface RecordingList {
  recordings: RecordingInfo[];
}

/** A saved replay's id: the file is `<id>.replay`. */
export const REPLAY_FILE_ID = /^[0-9A-F]{32}$/;
/** The largest replay the service accepts (they are a few MB; long overtimes reach about 20). */
export const MAX_REPLAY_BYTES = 256 * 1024 * 1024;
export interface ReplayFileInfo {
  replayId: string;
  size: number;
  sha256: string;
  /** The match the replay is of (from its header), so a PC can find the file for a match. */
  matchGuid?: string | null;
}
export interface ReplayFileList {
  replays: ReplayFileInfo[];
}
