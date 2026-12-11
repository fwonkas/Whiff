import { useState } from "react";
import type { SessionReplay } from "@rl/api-contract";
import { useKeepReplay, useSettings } from "../lib/api.tsx";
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
        {wanted && !onService ? (server ? " (waiting for the desktop app to send it)" : " (sending…)") : ""}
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
