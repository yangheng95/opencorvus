import { normalizedServerRoutePath } from "@opencorvus-ai/transport-protocol"

const PROJECT_IDENTITY_ROUTE_KEYS = new Set([
  "GET /project/current",
  "PATCH /project/current",
  "GET /find",
  "GET /find/file",
  "GET /file",
  "POST /file/replace-plan",
  "POST /file/stat",
  "GET /file/content",
  "GET /file/download",
  "GET /file/source-content",
  "GET /file/status",
  "PATCH /file/content",
  "POST /file/item",
  "PATCH /file/item",
  "DELETE /file/item",
  "POST /file/item/copy",
  "POST /file/upload",
  "POST /attachment",
  "POST /attachment/directory-reference",
  "GET /session/status",
  "GET /session",
  "GET /vcs",
  "GET /vcs/branches",
  "GET /vcs/review",
  "GET /vcs/diff",
  "GET /vcs/status",
  "GET /vcs/log",
  "GET /vcs/stash",
  "POST /lsp/diagnostics",
  "POST /lsp/hover",
  "POST /lsp/definition",
  "POST /lsp/problems",
  "GET /terminal/profiles",
  "POST /terminal/open",
  "GET /pty",
  "POST /pty",
  "GET /project/current/worktrees",
  "GET /expert-squad/search",
  "GET /expert-squad/catalog",
  "GET /expert-squad/inventory-status",
  "GET /expert-squad/diagnostics",
  "GET /expert-squad/inspect",
  "GET /expert-squad/settings/detail",
  "GET /expert-squad/configuration",
  "GET /mission-skill/catalog",
  "POST /mission/draft",
  "GET /experimental/project-memory",
  "GET /experimental/project-memory/rollouts",
  "POST /project/current/init-git",
  "GET /expert-squad/market",
  "GET /expert-squad/market/detail",
  "POST /expert-squad/repair-bundled",
  "POST /expert-squad/install-payload",
  "POST /expert-squad/update",
  "POST /expert-squad/release-payload",
  "POST /expert-squad/validate-folder",
  "POST /expert-squad/import-folder",
  "POST /expert-squad/import-file",
  "GET /config",
  "PATCH /config",
  "GET /config/providers",
  "GET /channel",
  "POST /instance/dispose",
  "GET /path",
  "GET /skill/mounts",
  "GET /mcp",
  "GET /chat/capability",
  "PATCH /chat/capability",
  "GET /work/capability",
  "PATCH /work/capability",
  "GET /provider",
  "GET /provider/auth",
  "POST /provider/refresh",
  "POST /provider/models/refresh",
  "POST /provider/discover-models",
])

const PROJECT_PERSISTED_ROUTE_KEYS = new Set(["DELETE /project/current"])

const PROJECT_PERSISTED_ROUTE_PATTERNS = [
  /^DELETE \/coding\/(?:chat|work)\/session\/[^/]+$/,
  /^DELETE \/session\/[^/]+$/,
  /^DELETE \/session\/[^/]+\/message\/[^/]+$/,
  /^DELETE \/goal\/[^/]+$/,
  /^DELETE \/task\/[^/]+$/,
  /^DELETE \/mission\/[^/]+$/,
]

const PROJECT_IDENTITY_PROVIDER_ROUTE_KEYS = [
  /^GET \/provider\/[^/]+\/account-usage$/,
  /^DELETE \/provider\/[^/]+$/,
  /^POST \/provider\/[^/]+\/(?:test|auth\/prompts|auth\/execute|oauth\/authorize|oauth\/callback)$/,
]

const PROJECT_IDENTITY_CONVERSATION_ROUTE_PATTERNS = [
  /^GET \/work-ledger\/selection\/(?:task|session)\/[^/]+$/,
  /^PATCH \/mission\/[^/]+\/(?:draft|title)$/,
  /^PATCH \/task\/[^/]+\/title$/,
  /^PATCH \/work-ledger\/item\/(?:mission|task|chat)\/[^/]+\/pin$/,
  /^PATCH \/space\/artifacts\/[^/]+\/pin$/,
  /^GET \/mission\/[^/]+\/(?:status|activity-cursor|project-archive)$/,
  /^GET \/task\/[^/]+\/(?:turn-artifacts(?:\/detail)?|project-archive)$/,
  /^POST \/task\/[^/]+\/artifact-read$/,
  /^(?:GET|POST|PATCH) \/continuous-goal\/(?:chat|task|mission)\/[^/]+$/,
  /^PATCH \/coding\/(?:chat|work)\/session\/[^/]+\/archive$/,
  /^PATCH \/(?:task|mission)\/[^/]+\/archive$/,
  /^POST \/coding\/(?:chat|work)\/session\/[^/]+\/abort$/,
  /^POST \/(?:session|mission)\/[^/]+\/abort$/,
  /^POST \/task\/[^/]+\/cancel$/,
  /^POST \/task\/[^/]+\/session\/[^/]+\/cancel$/,
  /^GET \/task\/[^/]+\/build-observation\/[^/]+\/content$/,
  /^GET \/coding\/(?:chat|work)\/sessions$/,
  /^GET \/coding\/(?:chat|work)\/session\/[^/]+$/,
  /^PATCH \/coding\/(?:chat|work)\/session\/[^/]+$/,
  /^GET \/session\/[^/]+$/,
  /^GET \/session\/[^/]+\/(?:children|todo|turn-artifacts|config|inbox)$/,
  /^DELETE \/session\/[^/]+\/inbox$/,
  /^(?:PATCH|DELETE) \/session\/[^/]+\/inbox\/[^/]+$/,
  /^PATCH \/session\/[^/]+\/config$/,
  /^GET \/session\/[^/]+\/conversation$/,
  /^GET \/session\/[^/]+\/conversation\/history$/,
  /^GET \/session\/[^/]+\/interactive-artifact\/[^/]+$/,
  /^GET \/session\/[^/]+\/message$/,
  /^GET \/session\/[^/]+\/message\/[^/]+$/,
  /^GET \/session\/[^/]+\/message\/[^/]+\/part\/[^/]+$/,
  /^DELETE \/session\/[^/]+\/message\/[^/]+\/part\/[^/]+$/,
  /^GET \/session\/[^/]+\/(?:events|native-control-events)$/,
  /^(?:GET|POST) \/session\/[^/]+\/side-chat$/,
  /^POST \/session\/[^/]+\/fork$/,
  /^GET \/export\/session\/[^/]+$/,
  /^(?:GET|DELETE) \/experimental\/project-memory\/rollouts\/[^/]+$/,
  /^(?:GET|PUT|DELETE) \/pty\/[^/]+$/,
  /^GET \/pty\/[^/]+\/output$/,
  /^POST \/pty\/[^/]+\/input$/,
]

/** Selects the least-capable Project authority required by the exact route. */
export type ProjectRouteContextKind = "persisted" | "identity" | "runtime"

export function projectRouteContextKind(routePath: string, method?: string): ProjectRouteContextKind {
  const routeMethod = String(method || "GET").toUpperCase()
  const routeKey = `${routeMethod} ${normalizedServerRoutePath(routePath)}`
  if (
    PROJECT_PERSISTED_ROUTE_KEYS.has(routeKey) ||
    PROJECT_PERSISTED_ROUTE_PATTERNS.some((pattern) => pattern.test(routeKey))
  ) {
    return "persisted"
  }
  if (
    PROJECT_IDENTITY_ROUTE_KEYS.has(routeKey) ||
    PROJECT_IDENTITY_PROVIDER_ROUTE_KEYS.some((pattern) => pattern.test(routeKey)) ||
    PROJECT_IDENTITY_CONVERSATION_ROUTE_PATTERNS.some((pattern) => pattern.test(routeKey))
  ) {
    return "identity"
  }
  return "runtime"
}
