import { useState } from "react";
import type { ServiceBallchasing, SessionReplay } from "@rl/api-contract";
import { useKeepReplay, useServiceBallchasing, useSettings } from "../lib/api.tsx";
import styles from "./ReplayKeep.module.css";

/**
 * Where a match's replay file is (this PC, the Whiff service) and the choice
 * to keep it on the service. Ticking sends it there (the desktop app uploads
 * it); unticking removes the service's copy after a confirmation. Nothing
 * when no service is set up.
 */
export function ReplayKeep({ replay }: { replay: SessionReplay | null }) {
  const keepIt = useKeepReplay();
  const settings = useSettings();
  const [confirming, setConfirming] = useState(false);
  const bc = useServiceBallchasing(settings.data?.server === true);
  if (!replay || replay.onService == null || !replay.matchGuid) return null;
  const onService = replay.onService;
  const onPc = replay.state === "saved";
  const wanted = replay.keep ?? onService;
  const server = settings.data?.server === true;
  const where = server ? (onService ? "On the service" : "Not on the service") : [onPc ? "On this PC" : null, onService ? "On the service" : null].filter(Boolean).join(" · ") || "Not on this PC or the service";
  const guid = replay.matchGuid;
  return (
    <div className={styles.keep}>
      <label className={styles.label}>
        <input
          type="checkbox"
          checked={wanted}
          disabled={keepIt.isPending}
          onChange={(e) => {
            if (e.target.checked) keepIt.mutate({ guid, keep: true });
            else if (onService) setConfirming(true);
            else keepIt.mutate({ guid, keep: false });
          }}
        />
        Keep replay on server
      </label>
      <span className="muted" role="status">
        {where}
        {wanted && !onService ? ` (${waiting(server, onPc, bc.data)})` : ""}
      </span>
      {confirming && (
        <span className={styles.confirm} role="alert">
          Remove the service’s copy of this replay?
          <button
            type="button"
            onClick={() => {
              setConfirming(false);
              keepIt.mutate({ guid, keep: false });
            }}
          >
            Remove it
          </button>
          <button type="button" onClick={() => setConfirming(false)}>
            Keep it
          </button>
        </span>
      )}
      {keepIt.isError && <span role="alert">Couldn’t change it: {keepIt.error.message}</span>}
    </div>
  );
}

/** What a ticked replay that isn't on the service is waiting for. */
function waiting(server: boolean, onPc: boolean, bc: ServiceBallchasing | undefined): string {
  if (!server && onPc) return "sending…";
  if (bc && !bc.set) return server ? "no file here to send and no ballchasing key saved; save one on the Devices page" : "not on this PC; the service can fetch it from ballchasing once you save a key there";
  if (bc?.lastError) return `the service couldn’t fetch it from ballchasing: ${bc.lastError}`;
  return server ? "the service will look for it on ballchasing, or the desktop app can send it" : "not on this PC; the service will look for it on ballchasing";
}
