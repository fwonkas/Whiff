import { useId, useState } from "react";
import { ApiError, type ShareInfo } from "@rl/api-contract";
import { useCreateShare, useRevokeShare, useShares } from "../../lib/api.tsx";
import { formatDay } from "../../lib/format.ts";
import styles from "./ShareMatch.module.css";

const EXPIRY = [
  { label: "Until I turn it off", days: null },
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
] as const;

const linkFor = (s: ShareInfo) => `${window.location.origin}/s/${s.token}`;

function reason(e: unknown): string {
  if (e instanceof ApiError) {
    try {
      const body = JSON.parse(e.message) as { error?: unknown };
      if (typeof body.error === "string") return body.error[0]!.toUpperCase() + body.error.slice(1) + ".";
    } catch {
      /* not JSON */
    }
    return e.message;
  }
  return "Couldn’t reach the server.";
}

function Link({ share, sessionId }: { share: ShareInfo; sessionId: string }) {
  const revoke = useRevokeShare(sessionId);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const url = linkFor(share);
  const id = useId();
  return (
    <li className={styles.link}>
      <label htmlFor={id} className="visually-hidden">
        Share link made {formatDay(share.createdAt)}
      </label>
      <input id={id} readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(() => setCopied(true), () => setCopied(false));
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
      {confirming ? (
        <span className={styles.confirm}>
          <button type="button" className={styles.danger} disabled={revoke.isPending} onClick={() => revoke.mutate(share.token)}>
            Turn it off
          </button>
          <button type="button" onClick={() => setConfirming(false)}>
            Keep
          </button>
        </span>
      ) : (
        <button type="button" aria-label={`Turn off the link made ${formatDay(share.createdAt)}`} onClick={() => setConfirming(true)}>
          Turn off
        </button>
      )}
      <span className="muted">{share.expiresAt === null ? "No expiry" : `Works until ${formatDay(share.expiresAt)}`}</span>
      {revoke.isError && <span role="alert">{reason(revoke.error)}</span>}
    </li>
  );
}

/**
 * Links that show this match to anyone who has them, without signing in.
 * Only on a Whiff service. What a link shows is spelled out here, because
 * the person making it is deciding what to hand out.
 */
export function ShareMatch({ sessionId }: { sessionId: string }) {
  const shares = useShares(sessionId, true);
  const create = useCreateShare(sessionId);
  const [days, setDays] = useState<number | null>(null);
  const id = useId();
  return (
    <section className={`card ${styles.card}`} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className={styles.title}>
        Share this match
      </h2>
      <p className="muted">
        Anyone with a link can see this match: the score, goals, touch map and the scoreboard with player names. They can’t see your notes, tags, other matches or anyone’s Epic ID. Turn a link off and it stops working at once.
      </p>
      <div className={styles.make}>
        <label htmlFor={id}>
          Works for
          <select id={id} value={days ?? ""} onChange={(e) => setDays(e.target.value ? Number(e.target.value) : null)}>
            {EXPIRY.map((o) => (
              <option key={o.label} value={o.days ?? ""}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={create.isPending} onClick={() => create.mutate(days)}>
          Make a link
        </button>
      </div>
      {create.isError && <p role="alert">{reason(create.error)}</p>}
      {shares.data && shares.data.shares.length > 0 && (
        <ul className={styles.links} aria-label="Links to this match">
          {shares.data.shares.map((s) => (
            <Link key={s.token} share={s} sessionId={sessionId} />
          ))}
        </ul>
      )}
    </section>
  );
}
