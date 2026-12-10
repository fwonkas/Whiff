import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, createRoute, createRouter, redirect, type RouterHistory } from "@tanstack/react-router";
import { z } from "zod";
import { AppShell } from "./components/AppShell.tsx";
import { cachedUi, defaultSessionsSearch } from "./lib/ui-prefs.ts";
import { MatchPage } from "./routes/MatchPage.tsx";
import { PracticePage } from "./routes/PracticePage.tsx";
import { AboutPage } from "./routes/AboutPage.tsx";
import { DevicesPage } from "./routes/DevicesPage.tsx";
import { SessionsPage } from "./routes/SessionsPage.tsx";
import { TrendsPage } from "./routes/TrendsPage.tsx";
import { PlayerPage, TeammatesPage } from "./routes/TeammatesPage.tsx";

/**
 * Routes, defined in code. Filters live in the URL as typed search params:
 * links are shareable, Back works, and each screen reads them with
 * Route.useSearch() instead of keeping its own filter state.
 */

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: AppShell,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/sessions", search: defaultSessionsSearch(cachedUi()) });
  },
});

/** `.catch(undefined)` drops a bad value from a hand-edited URL instead of failing the page. */
const DateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined);

export const MatchFilters = z.object({
  teamSize: z.coerce.number().int().min(1).max(3).optional().catch(undefined),
  with: z.enum(["solo", "party"]).optional().catch(undefined),
  /** An extra mode by playlist (tournaments, Rumble…); team size and mode don't combine. */
  playlist: z.coerce.number().int().optional().catch(undefined),
  result: z.enum(["win", "loss", "mvp"]).optional().catch(undefined),
  /** Sessions: replay not saved yet ("attention") or saved. */
  replay: z.enum(["attention", "saved"]).optional().catch(undefined),
  /** Sessions: starred matches only. Absent (not false) when off, so the URL stays clean. */
  starred: z.literal(true).optional().catch(undefined),
  /** Sessions: matches with this tag (mine, or a known teammate's name). */
  tag: z.string().trim().min(1).max(40).optional().catch(undefined),
  /** Date range, local days (YYYY-MM-DD), either end open. */
  from: DateParam,
  to: DateParam,
});
export type MatchFilters = z.infer<typeof MatchFilters>;

export const sessionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sessions",
  validateSearch: (search) => MatchFilters.parse(search),
  component: SessionsPage,
});

export const sessionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sessions/$id",
  component: MatchPage,
});

export const TrendsFilters = z.object({
  /** Team sizes, "2" or "2,3"; absent: Settings' default (2s unless changed). */
  modes: z
    .string()
    .regex(/^[123](,[123])*$/)
    .optional()
    .catch(undefined),
  with: z.enum(["solo", "party"]).optional().catch(undefined),
  /** Every standard match, not only ranked. */
  all: z.literal(true).optional().catch(undefined),
  /** The stat over time, and its running average's span in matches. */
  stat: z.string().max(40).optional().catch(undefined),
  window: z.coerce.number().int().min(1).max(50).optional().catch(undefined),
  from: DateParam,
  to: DateParam,
});
export type TrendsFilters = z.infer<typeof TrendsFilters>;

export const trendsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/trends",
  validateSearch: (search) => TrendsFilters.parse(search),
  component: TrendsPage,
});

export const PracticeFilters = z.object({
  /** Game speed as a whole percent, or "unknown". */
  speed: z.union([z.literal("unknown"), z.coerce.number().int().min(5).max(200)]).optional().catch(undefined),
  /** Show short freeplay too (under 5 minutes). */
  short: z.literal(true).optional().catch(undefined),
  from: DateParam,
  to: DateParam,
});
export type PracticeFilters = z.infer<typeof PracticeFilters>;

export const practiceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/practice",
  validateSearch: (search) => PracticeFilters.parse(search),
  component: PracticePage,
});

export const TeammatesFilters = z.object({
  /** Everyone who has been on my team, not just known teammates and those played with twice or more. */
  all: z.literal(true).optional().catch(undefined),
  /** Players with this tag of mine. */
  tag: z.string().trim().min(1).max(40).optional().catch(undefined),
  /** Names containing this. */
  q: z.string().max(64).optional().catch(undefined),
});
export type TeammatesFilters = z.infer<typeof TeammatesFilters>;

export const teammatesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/teammates",
  validateSearch: (search) => TeammatesFilters.parse(search),
  component: TeammatesPage,
});

export const playerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/players/$id",
  component: PlayerPage,
});

/** Tokens for the desktop and phone apps. Only a Whiff service has them. */
export const devicesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/devices",
  component: DevicesPage,
});

export const aboutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/about",
  component: AboutPage,
});

/**
 * The Replays page moved into Sessions (2026-11-06): old links land on
 * Sessions with the same filters ("status" is Sessions' "replay").
 */
const OldReplayFilters = z.object({
  status: z.enum(["attention", "saved"]).optional().catch(undefined),
  result: z.enum(["win", "loss", "mvp"]).optional().catch(undefined),
  from: DateParam,
  to: DateParam,
});

export const replaysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/replays",
  validateSearch: (search) => OldReplayFilters.parse(search),
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/sessions", search: { replay: search.status, result: search.result, from: search.from, to: search.to } });
  },
});

const routeTree = rootRoute.addChildren([indexRoute, sessionsRoute, sessionRoute, trendsRoute, practiceRoute, teammatesRoute, playerRoute, aboutRoute, devicesRoute, replaysRoute]);

/** `history` is for tests (a memory history); the app uses the browser's. */
export function makeRouter(queryClient: QueryClient, history?: RouterHistory) {
  return createRouter({ routeTree, context: { queryClient }, history, defaultPreload: "intent", scrollRestoration: true });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
