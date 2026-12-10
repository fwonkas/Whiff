import { existsSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { LoginBody, type MeResponse } from "@rl/api-contract";
import { LoginLimiter } from "./auth.ts";
import type { ServerConfig } from "./config.ts";
import type { UserRegistry } from "./registry.ts";
import type { UserRow } from "./serverdb.ts";
import type { Users } from "./users.ts";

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

export function createServerApp(opts: { config: ServerConfig; users: Users; registry: UserRegistry; limiter?: LoginLimiter }): ServerApp {
  const { config, users, registry } = opts;
  const limiter = opts.limiter ?? new LoginLimiter();
  const app = new Hono();

  const isHttps = (c: Context) => new URL(c.req.url).protocol === "https:" || (config.trustProxy && c.req.header("x-forwarded-proto") === "https");
  const clientAddress = (c: Context): string => {
    if (config.trustProxy) {
      const forwarded = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
      if (forwarded) return forwarded;
    }
    return (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? "local";
  };
  const currentUser = (c: Context): UserRow | null => {
    const token = getCookie(c, SESSION_COOKIE);
    return token ? users.userForLogin(token) : null;
  };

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
    return user ? c.json(me(user)) : c.json({ error: "not signed in" }, 401);
  });

  // Everything else under /api is one user's data: the user's own API over their own database.
  app.all("/api/*", (c) => {
    const user = currentUser(c);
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
