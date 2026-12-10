import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ServerConfig {
  /** Holds server.db and users/<id>/ (each user's database, recordings and replays). */
  dataDir: string;
  port: number;
  host: string;
  /** The built web app (apps/web/dist). */
  webRoot: string;
  /** Behind a reverse proxy (YunoHost's nginx): believe X-Forwarded-Proto for the cookie's Secure flag. */
  trustProxy: boolean;
}

const here = fileURLToPath(new URL(".", import.meta.url));

/** Settings from the environment: WHIFF_DATA_DIR, PORT, HOST, WHIFF_WEB_ROOT, WHIFF_TRUST_PROXY=1. */
export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = env.PORT ? Number(env.PORT) : 49300;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT must be a port number, got "${env.PORT}"`);
  return {
    dataDir: resolve(env.WHIFF_DATA_DIR ?? join(homedir(), ".local", "share", "whiff-server")),
    port,
    host: env.HOST ?? "127.0.0.1",
    webRoot: resolve(env.WHIFF_WEB_ROOT ?? join(here, "..", "..", "web", "dist")),
    trustProxy: env.WHIFF_TRUST_PROXY === "1",
  };
}
