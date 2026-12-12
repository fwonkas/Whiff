import { useId, useState, type FormEvent } from "react";
import { ApiError, type CreatedDevice, type DeviceInfo, type DeviceScope } from "@rl/api-contract";
import { useCreateDevice, useDevices, useRevokeDevice, useRunServiceBallchasing, useServiceBallchasing, useSetServiceBallchasing } from "../lib/api.tsx";
import { formatDay, formatTime } from "../lib/format.ts";
import styles from "./DevicesPage.module.css";

const SCOPES: Record<DeviceScope, { label: string; help: string }> = {
  sync: { label: "Desktop app (sync)", help: "Lets the Whiff desktop app send its data here and fetch your edits. It can't read the dashboard's data any other way." },
  api: { label: "Phone app (read and edit)", help: "Lets an app use this dashboard's data like you do in the browser. It can't sync." },
};

function reason(e: unknown): string {
  if (e instanceof ApiError) {
    try {
      const body = JSON.parse(e.message) as { error?: unknown };
      if (typeof body.error === "string") return body.error;
    } catch {
      /* not JSON */
    }
    return e.message;
  }
  return "Couldn’t reach the server.";
}

const when = (ms: number) => `${formatDay(ms)}, ${formatTime(ms)}`;

/** Shown once after a token is made: the only time anyone sees all of it. */
function NewToken({ device, onDone }: { device: CreatedDevice; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(device.token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <section className={styles.fresh} role="status" aria-label="New token">
      <p>
        Token for <strong>{device.name}</strong>. Copy it now: it isn’t shown again. If you lose it, revoke it and make another.
      </p>
      <code className={styles.token}>{device.token}</code>
      <div className={styles.row}>
        <button type="button" className={styles.button} onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className={styles.plain} onClick={onDone}>
          I’ve saved it
        </button>
      </div>
    </section>
  );
}

function Device({ device }: { device: DeviceInfo }) {
  const revoke = useRevokeDevice();
  const [confirming, setConfirming] = useState(false);
  return (
    <li className={styles.device}>
      <div className={styles.what}>
        <strong>{device.name}</strong>
        <span className={styles.meta}>
          {SCOPES[device.scope].label} · <code>{device.prefix}…</code>
        </span>
        <span className={styles.meta}>
          Made {when(device.createdAt)} · {device.lastUsedAt === null ? "never used" : `last used ${when(device.lastUsedAt)}`}
        </span>
      </div>
      {confirming ? (
        <div className={styles.row}>
          <button type="button" className={styles.danger} disabled={revoke.isPending} onClick={() => revoke.mutate(device.id)}>
            Revoke {device.name}
          </button>
          <button type="button" className={styles.plain} onClick={() => setConfirming(false)}>
            Keep
          </button>
        </div>
      ) : (
        <button type="button" className={styles.plain} aria-label={`Revoke ${device.name}`} onClick={() => setConfirming(true)}>
          Revoke
        </button>
      )}
      {revoke.isError && (
        <p className={styles.error} role="alert">
          {reason(revoke.error)}
        </p>
      )}
    </li>
  );
}

/** The service's ballchasing key: what it uses to fetch a replay you keep on the service when the desktop app has no file to send. */
function BallchasingKey() {
  const { data } = useServiceBallchasing();
  const save = useSetServiceBallchasing();
  const run = useRunServiceBallchasing();
  const [token, setToken] = useState("");
  const id = useId();
  return (
    <section className={styles.form} aria-label="Ballchasing">
      <h2 className={styles.heading}>Ballchasing</h2>
      <p className={styles.help}>
        Lets this service download a replay from ballchasing when you tick “Keep replay on server” for a match and no file is on your PC to send. The key is stored encrypted and is only used for that; uploads to ballchasing stay in the desktop app.
      </p>
      <label htmlFor={id} className={styles.field}>
        API key
        <input id={id} type="password" autoComplete="off" value={token} placeholder={data?.set ? "••••••••" : "From ballchasing.com/upload"} onChange={(e) => setToken(e.target.value)} />
      </label>
      <div className={styles.row}>
        <button
          type="button"
          className={styles.button}
          disabled={!token.trim() || save.isPending}
          onClick={() => save.mutate(token.trim(), { onSuccess: () => setToken("") })}
        >
          Save key
        </button>
        {data?.set && (
          <button type="button" className={styles.plain} disabled={run.isPending} onClick={() => run.mutate()}>
            {run.isPending ? "Looking…" : "Look for kept replays now"}
          </button>
        )}
        {data?.set && (
          <button type="button" className={styles.plain} disabled={save.isPending} onClick={() => save.mutate(null)}>
            Remove key
          </button>
        )}
      </div>
      <p className={styles.help} role="status">
        {data?.set ? "A key is saved." : "No key saved."}
        {data?.set && data.lastRunAt !== null && (data.lastError ? ` The last attempt failed: ${data.lastError}.` : ` Last looked ${when(data.lastRunAt)}: ${data.lastNote ?? `downloaded ${data.lastFound}`}.`)}
        {data?.set && data.lastRunAt === null && " Nothing has been looked for yet."}
      </p>
      {run.isError && (
        <p className={styles.error} role="alert">
          {reason(run.error)}
        </p>
      )}
      {save.isError && (
        <p className={styles.error} role="alert">
          {reason(save.error)}
        </p>
      )}
    </section>
  );
}

/** The apps allowed to use this account, and a way to let another in. */
export function DevicesPage() {
  const { data, isPending, error } = useDevices();
  const create = useCreateDevice();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<DeviceScope>("sync");
  const [fresh, setFresh] = useState<CreatedDevice | null>(null);
  const nameId = useId();
  const scopeId = useId();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate(
      { name, scope },
      {
        onSuccess: (device) => {
          setFresh(device);
          setName("");
        },
      },
    );
  };

  return (
    <main className="page">
      <h1 className="page-title">Devices</h1>
      <div className={styles.layout}>
        <p className={styles.intro}>
          An app connects to this service with a token instead of your password. In the Whiff desktop app, enter this server’s address and a sync token; you can revoke a token here at any time and the app is locked out at once.
        </p>

        {fresh && <NewToken device={fresh} onDone={() => setFresh(null)} />}

        <form className={styles.form} onSubmit={submit}>
          <label htmlFor={nameId} className={styles.field}>
            Name
            <input id={nameId} value={name} maxLength={60} required placeholder="Gaming PC" onChange={(e) => setName(e.target.value)} />
          </label>
          <label htmlFor={scopeId} className={styles.field}>
            Use
            <select id={scopeId} value={scope} onChange={(e) => setScope(e.target.value as DeviceScope)}>
              {(Object.keys(SCOPES) as DeviceScope[]).map((s) => (
                <option key={s} value={s}>
                  {SCOPES[s].label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className={styles.button} disabled={create.isPending}>
            Make a token
          </button>
          <p className={styles.help}>{SCOPES[scope].help}</p>
          {create.isError && (
            <p className={styles.error} role="alert">
              {reason(create.error)}
            </p>
          )}
        </form>

        <BallchasingKey />

        <section aria-label="Your tokens">
          {isPending ? (
            <p className={styles.meta}>Loading…</p>
          ) : error ? (
            <p className={styles.error} role="alert">
              {reason(error)}
            </p>
          ) : data.devices.length === 0 ? (
            <p className={styles.meta}>No tokens yet.</p>
          ) : (
            <ul className={styles.list}>
              {data.devices.map((d) => (
                <Device key={d.id} device={d} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
