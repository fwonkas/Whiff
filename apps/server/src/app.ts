import { existsSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { BallchasingClient, BallchasingError } from "@rl/collector";
import { CreateDeviceBody, CreateShareBody, LoginBody, PutServiceBallchasingBody, type DevicesResponse, type MeResponse, type SharedMatch, type SharesResponse } from "@rl/api-contract";
import type { BallchasingJob } from "./ballchasing-job.ts";
import { replayFileResponse } from "./replays.ts";
import { analysisFor } from "./registry.ts";
import { sharedAnalysis, sharedView, type Shares } from "./shares.ts";
import type { BallchasingTokens } from "./secrets.ts";
import { LoginLimiter } from "./auth.ts";
import type { ServerConfig } from "./config.ts";
import { type Devices } from "./devices.ts";
import type { UserRegistry } from "./registry.ts";
import type { UserRow } from "./serverdb.ts";
import { createSyncRoutes, type SyncEnv } from "./sync.ts";
import { UserError, type Users } from "./users.ts";

export const SESSION_COOKIE = "whiff_session";

export interface ServerApp {
  app: Hono;
  /** The user a request's Cookie header belongs to (for the live feed's upgrade). */
  userFromCookies(cookieHeader: string | undefined): UserRow | null;
}

export function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

const me = (u: UserRow): MeResponse => ({ user: { id: u.id, username: u.username, isAdmin: u.isAdmin } });

/**
 * Writes must come from this service's own pages (browsers send Origin on
 * cross-site requests). Requests without an Origin (curl, the device apps, the
 * tests) pass: they can't carry the login cookie of someone else's browser.
 */
function sameOrigin(c: Context): boolean {
  const origin = c.req.header("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === c.req.header("host");
  } catch {
    return false;
  }
}

export function createServerApp(opts: { config: ServerConfig; users: Users; devices: Devices; registry: UserRegistry; ballchasing?: { tokens: BallchasingTokens; job: BallchasingJob; fetch?: typeof fetch }; shares?: Shares; limiter?: LoginLimiter; now?: () => number }): ServerApp {
  const { config, users, devices, registry } = opts;
  const limiter = opts.limiter ?? new LoginLimiter();
  const app = new Hono();
  // For a container's health check: says the process answers, nothing about anyone's data.
  app.get("/healthz", (c) => c.json({ ok: true }, 200, { "Cache-Control": "no-store" }));

  const isHttps = (c: Context) => new URL(c.req.url).protocol === "https:" || (config.trustProxy && c.req.header("x-forwarded-proto") === "https");
  const clientAddress = (c: Context): string => {
    if (config.trustProxy) {
      const forwarded = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
      if (forwarded) return forwarded;
    }
    return (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? "local";
  };
  /** The address the connection came from, not what a header says. */
  const socketAddress = (c: Context): string => (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? "local";
  const currentUser = (c: Context): UserRow | null => {
    const token = getCookie(c, SESSION_COOKIE);
    return token ? users.userForLogin(token) : null;
  };

  /** The token of an `Authorization: Bearer` header, if there is one. */
  const bearer = (c: Context): string | null => c.req.header("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? null;

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Frame-Options", "DENY");
    c.header("X-Robots-Tag", "noindex, nofollow");
  });

  app.use("/api/*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && !sameOrigin(c)) return c.json({ error: "cross-origin request" }, 403);
    await next();
  });

  app.post("/api/auth/login", async (c) => {
    const body = LoginBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid request", details: z.flattenError(body.error) }, 400);
    const key = `${clientAddress(c)}|${body.data.username.toLowerCase()}`;
    const wait = limiter.retryAfterMs(key);
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json({ error: "too many failed attempts; try again later" }, 429);
    }
    const user = await users.authenticate(body.data.username, body.data.password);
    if (!user) {
      limiter.fail(key);
      return c.json({ error: "wrong username or password" }, 401);
    }
    limiter.clear(key);
    const { token, maxAgeSeconds } = users.startLogin(user);
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: "Lax", path: "/", maxAge: maxAgeSeconds, secure: isHttps(c) });
    return c.json(me(user));
  });

  app.post("/api/auth/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) users.endLogin(token);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.body(null, 204);
  });

  app.get("/api/auth/me", (c) => {
    const user = currentUser(c);
    return user ? c.json(me(user)) : c.json({ error: "not signed in", ...(config.ssoHeader ? { sso: true } : {}) }, 401);
  });

  // Single sign-on behind a reverse proxy that has already logged the person in (YunoHost). Only here is the
  // proxy's header believed, only from this machine, and the proxy must keep this path behind its own login
  // (a header sent to a path it doesn't guard could be made up by anyone).
  if (config.ssoHeader) {
    const header = config.ssoHeader;
    app.get("/sso", async (c) => {
      c.header("Cache-Control", "no-store");
      const from = socketAddress(c);
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1", "local"].includes(from)) return c.text("Not found", 404);
      const name = c.req.header(header)?.trim();
      const user = name ? await users.forSso(name, name.toLowerCase() === config.ssoAdmin?.toLowerCase()) : null;
      if (!user) return c.text("Couldn't sign you in: the login proxy didn't name an account that can be used here.", 403);
      const { token, maxAgeSeconds } = users.startLogin(user);
      setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: "Lax", path: "/", maxAge: maxAgeSeconds, secure: isHttps(c) });
      return c.redirect("/", 302);
    });
  }

  // Device tokens are managed from the browser only: a token can't make or revoke tokens.
  app.get("/api/devices", (c) => {
    const user = currentUser(c);
    if (!user) return c.json({ error: "not signed in" }, 401);
    return c.json({ devices: devices.list(user.id) } satisfies DevicesResponse);
  });

  app.post("/api/devices", async (c) => {
    const user = currentUser(c);
    if (!user) return c.json({ error: "not signed in" }, 401);
    const body = CreateDeviceBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid request", details: z.flattenError(body.error) }, 400);
    try {
      c.header("Cache-Control", "no-store");
      return c.json(devices.create(user.id, body.data.name, body.data.scope), 201);
    } catch (e) {
      if (e instanceof UserError) return c.json({ error: e.message }, 409);
      throw e;
    }
  });

  app.delete("/api/devices/:id", (c) => {
    const user = currentUser(c);
    if (!user) return c.json({ error: "not signed in" }, 401);
    return devices.revoke(user.id, c.req.param("id")) ? c.body(null, 204) : c.json({ error: "not found" }, 404);
  });

  // The desktop app's endpoints: a token with the sync scope, never the browser's cookie.
  const sync = new Hono<SyncEnv>();
  sync.use("*", async (c, next) => {
    const token = bearer(c);
    const auth = token ? devices.authenticate(token) : null;
    if (!auth) return c.json({ error: "missing or invalid token" }, 401);
    if (auth.device.scope !== "sync") return c.json({ error: "this token is for the app API, not for sync" }, 403);
    c.set("user", auth.user);
    c.header("Cache-Control", "no-store");
    await next();
  });
  sync.route("/", createSyncRoutes((id) => registry.get(id), opts.now));
  app.route("/sync", sync);
  app.all("/sync/*", (c) => c.json({ error: "not found" }, 404));

  /** The signed-in browser, or a device token with the api scope (which acts like the browser). A bad token is not "try the cookie". */
  const apiUser = (c: Context): UserRow | { error: Response } | null => {
    const token = bearer(c);
    if (!token) return currentUser(c);
    const auth = devices.authenticate(token);
    if (auth && auth.device.scope !== "api") return { error: c.json({ error: "this token is for sync, not for the app API" }, 403) };
    return auth?.user ?? null;
  };

  /** The signed-in user, or the response to send instead. */
  const asUser = (c: Context) => {
    const u = apiUser(c);
    if (u && "error" in u) return u.error;
    if (!u) return c.json({ error: "not signed in" }, 401);
    c.header("Cache-Control", "no-store");
    return u;
  };

  // Share links. Reading one needs no sign-in: the link is the permission, for one match and nothing else.
  const shares = opts.shares;
  if (shares) {
    const misses = new LoginLimiter(30, 15 * 60_000);
    app.get("/api/shared/:token", (c) => {
      c.header("Cache-Control", "no-store");
      const key = `share|${clientAddress(c)}`;
      if (misses.retryAfterMs(key) > 0) return c.json({ error: "too many attempts; try again later" }, 429);
      const found = shares.find(c.req.param("token"));
      const view = found ? (() => {
        const u = registry.get(found.userId);
        const d = u.service.detail(found.sessionId);
        if (!d) return null;
        const r = u.service.review(found.sessionId);
        // The replay is offered only when the owner allowed it and the service holds the file.
        const replayId = found.allowReplay && r?.replay?.saved ? r.replay.replayId : null;
        return sharedView(d, { moments: r?.moments, replayId });
      })() : null;
      if (!view) {
        misses.fail(key);
        return c.json({ error: "not found" }, 404);
      }
      return c.json(view satisfies SharedMatch);
    });
    // The analysis of the shared match's replay, with every player ID made up like the scoreboard's.
    app.get("/api/shared/:token/analysis", (c) => {
      c.header("Cache-Control", "no-store");
      const key = `share|${clientAddress(c)}`;
      if (misses.retryAfterMs(key) > 0) return c.json({ error: "too many attempts; try again later" }, 429);
      const found = shares.find(c.req.param("token"));
      const u = found ? registry.get(found.userId) : null;
      const d = found && u ? u.service.detail(found.sessionId) : null;
      if (!found || !u || !d) {
        misses.fail(key);
        return c.json({ error: "not found" }, 404);
      }
      const r = analysisFor(u.service, u.db, found.sessionId) ?? { state: "no-replay" as const };
      return c.json(sharedAnalysis(r, d));
    });
    // The replay file itself, for a Whiff desktop app that opened a whiff:// link. Only when the owner allowed it.
    app.get("/api/shared/:token/replay", (c) => {
      c.header("Cache-Control", "no-store");
      const key = `share|${clientAddress(c)}`;
      if (misses.retryAfterMs(key) > 0) return c.json({ error: "too many attempts; try again later" }, 429);
      const found = shares.find(c.req.param("token"));
      const u = found?.allowReplay ? registry.get(found.userId) : null;
      const r = found && u ? u.service.review(found.sessionId) : null;
      const res = u && r?.replay?.saved ? replayFileResponse(u, r.replay.replayId.toUpperCase()) : null;
      if (!res) {
        misses.fail(key);
        return c.json({ error: "not found" }, 404);
      }
      return res;
    });
    app.get("/api/shares", (c) => {
      const u = asUser(c);
      if (!("id" in u)) return u;
      return c.json({ shares: shares.list(u.id, c.req.query("sessionId") || undefined) } satisfies SharesResponse);
    });
    app.post("/api/shares", async (c) => {
      const u = asUser(c);
      if (!("id" in u)) return u;
      const body = CreateShareBody.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: "invalid request", details: z.flattenError(body.error) }, 400);
      const detail = registry.get(u.id).service.detail(body.data.sessionId);
      if (!detail || detail.session.kind !== "match") return c.json({ error: "only a match can be shared" }, 404);
      const share = shares.create(u.id, body.data.sessionId, body.data.expiresInDays ?? null, body.data.allowReplay ?? false);
      return share ? c.json(share, 201) : c.json({ error: "too many share links; revoke some you don't use" }, 409);
    });
    app.delete("/api/shares/:token", (c) => {
      const u = asUser(c);
      if (!("id" in u)) return u;
      return shares.revoke(u.id, c.req.param("token")) ? c.body(null, 204) : c.json({ error: "not found" }, 404);
    });
  }

  // The service's own ballchasing token: sealed on disk, never sent back, used only to download replays kept on the service.
  const bc = opts.ballchasing;
  if (bc) {
    app.get("/api/service/ballchasing", (c) => {
      const u = asUser(c);
      return "id" in u ? c.json(bc.job.statusOf(u.id)) : u;
    });
    app.put("/api/service/ballchasing", async (c) => {
      const u = asUser(c);
      if (!("id" in u)) return u;
      const body = PutServiceBallchasingBody.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: "invalid request", details: z.flattenError(body.error) }, 400);
      try {
        await new BallchasingClient(body.data.token, bc.fetch).ping();
      } catch (e) {
        // A key ballchasing refuses is no use; an unreachable ballchasing says nothing about the key.
        if (e instanceof BallchasingError && e.status === 401) return c.json({ error: e.message }, 400);
      }
      bc.tokens.set(u.id, body.data.token);
      bc.job.schedule(u.id, 0);
      return c.json(bc.job.statusOf(u.id));
    });
    app.post("/api/service/ballchasing/run", async (c) => {
      const u = asUser(c);
      if (!("id" in u)) return u;
      if (!bc.tokens.has(u.id)) return c.json({ error: "no ballchasing key is saved" }, 400);
      await bc.job.runFor(u.id, true);
      return c.json(bc.job.statusOf(u.id));
    });
    app.delete("/api/service/ballchasing", (c) => {
      const u = asUser(c);
      if (!("id" in u)) return u;
      bc.tokens.clear(u.id);
      return c.json(bc.job.statusOf(u.id));
    });
  }

  // Everything else under /api is one user's data: the user's own API over their own database.
  app.all("/api/*", (c) => {
    const user = apiUser(c);
    if (user && "error" in user) return user.error;
    if (!user) return c.json({ error: "not signed in" }, 401);
    c.header("Cache-Control", "no-store");
    return registry.get(user.id).api.fetch(c.req.raw, c.env);
  });

  // The web app. It has to load before anyone is signed in: it shows the login page itself.
  if (existsSync(join(config.webRoot, "index.html"))) {
    app.use("/*", serveStatic({ root: config.webRoot }));
    app.get("/*", serveStatic({ root: config.webRoot, path: "index.html" }));
  }

  return {
    app,
    userFromCookies(header) {
      const token = cookieValue(header, SESSION_COOKIE);
      return token ? users.userForLogin(token) : null;
    },
  };
}
