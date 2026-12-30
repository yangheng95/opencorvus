// Auto-generated from packages/transport-protocol/src/route-policy.ts by script/build.ts.
// Do not edit - regenerate via `bun run build`.

// ── Server route directory policy ──

/**
 * Routes listed here are served before the project-directory middleware
 * or are intentionally global. They must not receive `?directory=`.
 */
export const PROJECT_DIRECTORY_BYPASS_PATHS = [
  "/doc",
  "/shutdown",
  "/restart",
  "/log",
  "/favicon.ico",
  "/global/tasks",
  "/mission",
  "/mailbox",
  "/work-ledger",
  "/work-ledger/archive",
  "/work-ledger/events",
  "/space/artifacts",
] as const

/**
 * Whole routers that are global end to end. A prefix may only appear here when
 * every route under it is global: the Work Ledger and attachment routers mix a
 * global reader with project-owned writers, so their global members are listed
 * above and in `GLOBAL_MIXED_ROUTER_ROUTES` one route at a time.
 */
export const PROJECT_DIRECTORY_BYPASS_PREFIXES = [
  "/gateway/rsi/",
  "/global/",
  "/auth/",
  "/ui/",
  "/log/",
  "/mailbox/",
  // A lifecycle occurrence is state of the process itself. Its whole point is
  // to be readable while the process is shutting down, which is exactly when
  // a project bootstrap can be refused.
  "/lifecycle/",
] as const

/**
 * Global routes that live on a router whose other routes are project-owned.
 * A route can name its own owner in the path or read across projects, as the
 * global session list does. Their project-owned siblings
 * (`PATCH /work-ledger/item/:kind/:itemID/pin`,
 * `POST /attachment/directory-reference`) run inside the named Project, which
 * their Bus publication and attachment store both require.
 */
const GLOBAL_MIXED_ROUTER_ROUTES = [
  /^GET \/session\/global$/,
  /^PATCH \/work-ledger\/project\/[^/]+\/pin$/,
  /^GET \/attachment\/[^/]+\/[^/]+(?:\/reference)?$/,
  /^GET \/space\/artifacts\/[^/]+$/,
] as const

export const REQUEST_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const
export type RequestMethod = (typeof REQUEST_METHODS)[number]

const TASK_RECORD_READ_ROUTE =
  /^\/task\/[^/]+(?:\/(?:status|bindings|progress|events|brief|board|transcript|operator-model-context|interactions|conversation(?:\/(?:board|history|events|session\/[^/]+))?))?$/
const ATTACHMENT_READ_ROUTE = /^\/attachment\/[^/]+\/[^/]+(?:\/reference)?$/
const CHANNEL_ATTACHMENT_PUBLIC_ROUTE = /^\/channel\/attachment\/[^/]+$/

export function normalizedServerRoutePath(routePath: string): string {
  const withoutQuery = String(routePath || "").split("?", 1)[0] || "/"
  const withSlash = withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`
  return withSlash.replace(/\/+$/, "") || "/"
}

function normalizedServerRouteMethod(method?: string): RequestMethod {
  const upper = String(method || "GET").toUpperCase()
  return (REQUEST_METHODS as readonly string[]).includes(upper) ? (upper as RequestMethod) : "GET"
}

export function isTaskRecordReadRoute(routePath: string, method?: string): boolean {
  const pathOnly = normalizedServerRoutePath(routePath)
  const routeMethod = normalizedServerRouteMethod(method)
  return routeMethod === "GET" && TASK_RECORD_READ_ROUTE.test(pathOnly)
}

const OPTIONAL_DIRECTORY_GLOBAL_GET_ROUTES = [
  /^\/gateway\/rsi\/(?:asset|conversations|events|generation\/diff|generations|logs|overview|skills)$/,
  /^\/global\/rsi\/(?:asset|conversations|events|generation\/diff|generations|logs|overview|skills)$/,
  /^\/global\/(?:composer-expert-squads|tasks|welcome-suggestions)$/,
  /^\/mission$/,
  /^\/session\/global$/,
  /^\/space\/artifacts(?:\/[^/]+)?$/,
  /^\/work-ledger(?:\/archive)?$/,
] as const

export function routeAcceptsOptionalProjectDirectory(routePath: string, method?: string): boolean {
  const pathOnly = normalizedServerRoutePath(routePath)
  const routeMethod = normalizedServerRouteMethod(method)
  if (routeMethod !== "GET") return false
  return (
    TASK_RECORD_READ_ROUTE.test(pathOnly) ||
    ATTACHMENT_READ_ROUTE.test(pathOnly) ||
    OPTIONAL_DIRECTORY_GLOBAL_GET_ROUTES.some((pattern) => pattern.test(pathOnly))
  )
}

export function routeRequiresProjectDirectory(routePath: string, method?: string): boolean {
  const pathOnly = normalizedServerRoutePath(routePath)
  const routeMethod = normalizedServerRouteMethod(method)
  if ((PROJECT_DIRECTORY_BYPASS_PATHS as readonly string[]).includes(pathOnly)) return false
  if (pathOnly === "/" && routeMethod === "GET") return false
  if (pathOnly === "/global" || pathOnly === "/auth" || pathOnly === "/ui") return false
  if (isTaskRecordReadRoute(pathOnly, routeMethod)) return false
  if (routeMethod === "GET" && CHANNEL_ATTACHMENT_PUBLIC_ROUTE.test(pathOnly)) return false
  const routeKey = `${routeMethod} ${pathOnly}`
  if (GLOBAL_MIXED_ROUTER_ROUTES.some((route) => route.test(routeKey))) return false
  return !(PROJECT_DIRECTORY_BYPASS_PREFIXES as readonly string[]).some((prefix) => pathOnly.startsWith(prefix))
}
