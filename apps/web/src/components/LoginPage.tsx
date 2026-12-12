import { useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "@rl/api-contract";
import { useLogin, useMe } from "../lib/api.tsx";
import styles from "./LoginPage.module.css";

/** The server's reason, from its { error } body, else the status text. */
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

export function LoginPage({ sso = false }: { sso?: boolean }) {
  const login = useLogin();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate({ username, password });
  };
  return (
    <main className={styles.page}>
      <form className={styles.card} onSubmit={submit}>
        <h1 className={styles.title}>Whiff</h1>
        <label className={styles.field}>
          Username
          <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(e) => setUsername(e.target.value)} />
        </label>
        <label className={styles.field}>
          Password
          <input name="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {login.isError && (
          <p className={styles.error} role="alert">
            {reason(login.error)}
          </p>
        )}
        <button type="submit" className={styles.submit} disabled={login.isPending}>
          {login.isPending ? "Signing in…" : "Sign in"}
        </button>
        {sso && (
          <a className={styles.sso} href="/sso">
            Sign in with your YunoHost account
          </a>
        )}
      </form>
    </main>
  );
}

/**
 * Shows the sign-in page when the server says nobody is signed in (401). The
 * desktop app has no accounts (404), so it, and any other answer, opens the
 * app, whose screens report their own errors.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const me = useMe();
  if (me.isPending) return <p className={styles.wait} role="status">Loading…</p>;
  if (me.error instanceof ApiError && me.error.status === 401) {
    let sso = false;
    try {
      sso = (JSON.parse(me.error.message) as { sso?: unknown }).sso === true;
    } catch {
      /* not JSON */
    }
    return <LoginPage sso={sso} />;
  }
  return <>{children}</>;
}
