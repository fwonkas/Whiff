import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { WebSocketServer, type WebSocket } from "ws";
import type { LiveMessage } from "@rl/api-contract";
import { createServerApp } from "./app.ts";
import { Devices } from "./devices.ts";
import type { ServerConfig } from "./config.ts";
import { BallchasingJob } from "./ballchasing-job.ts";
import { UserRegistry } from "./registry.ts";
import { BallchasingTokens, SecretBox } from "./secrets.ts";
import { Shares } from "./shares.ts";
import { ServerDb } from "./serverdb.ts";
import { Users } from "./users.ts";
import { join } from "node:path";

/** Dashboards open at once are told about a burst of changes once. */
const CHANGE_BROADCAST_MS = 500;

export interface RunningServer {
  port: number;
  users: Users;
  devices: Devices;
  registry: UserRegistry;
  close(): Promise<void>;
}

/** The HTTP server: the dashboard, the API and the live feed. */
export async function startServer(config: ServerConfig, log: (m: string) => void = console.log): Promise<RunningServer> {
  const serverDb = new ServerDb(join(config.dataDir, "server.db"));
  const users = new Users(serverDb);
  const devices = new Devices(serverDb);
  const registry = new UserRegistry(config.dataDir, config.storageDir);
  const tokens = new BallchasingTokens(new SecretBox(join(config.dataDir, "secret.key")), (id) => registry.dirOf(id));
  const job = new BallchasingJob(registry, tokens, { log });
  registry.onKeep = (id) => job.schedule(id);
  job.start();
  const { app, userFromCookies } = createServerApp({ config, users, devices, registry, ballchasing: { tokens, job }, shares: new Shares(serverDb) });

  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host, overrideGlobalObjects: false }) as Server;
  await new Promise<void>((resolve, reject) => {
    if (server.listening) return resolve();
    server.once("listening", () => resolve());
    server.once("error", reject);
  });
  const port = (server.address() as AddressInfo).port;

  // The live feed: each user's open dashboards hear only about their own data.
  const live = new WebSocketServer({ noServer: true });
  const sockets = new Map<string, Set<WebSocket>>();
  server.on("upgrade", (req, socket, head) => {
    const user = new URL(req.url ?? "/", "http://x").pathname === "/live" ? userFromCookies(req.headers.cookie) : null;
    if (!user) return socket.destroy();
    live.handleUpgrade(req, socket, head, (ws) => {
      let set = sockets.get(user.id);
      if (!set) sockets.set(user.id, (set = new Set()));
      set.add(ws);
      ws.on("close", () => set.delete(ws));
      // No game on a server: always the same status.
      ws.send(JSON.stringify({ type: "status", gameConnected: false, activity: null, sentAt: Date.now() } satisfies LiveMessage));
    });
  });
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const unsubscribe = registry.onChange((userId) => {
    if (timers.has(userId)) return;
    timers.set(
      userId,
      setTimeout(() => {
        timers.delete(userId);
        const text = JSON.stringify({ type: "changed" } satisfies LiveMessage);
        for (const ws of sockets.get(userId) ?? []) if (ws.readyState === ws.OPEN) ws.send(text);
      }, CHANGE_BROADCAST_MS),
    );
  });
  const purge = setInterval(() => users.purgeExpired(), 3_600_000);
  purge.unref();

  log(`Whiff service: http://${config.host}:${port} (data in ${config.dataDir}${config.storageDir ? `, recordings and replays in ${config.storageDir}` : ""})`);
  if (serverDb.countUsers() === 0) log("No users yet. Add one: npm run server:user -- add <name> --admin");

  return {
    port,
    users,
    devices,
    registry,
    async close() {
      clearInterval(purge);
      job.stop();
      unsubscribe();
      for (const t of timers.values()) clearTimeout(t);
      for (const set of sockets.values()) for (const ws of set) ws.terminate();
      live.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      registry.close();
      serverDb.close();
    },
  };
}
