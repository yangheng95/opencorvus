import type { BrowserOpenData } from "@opencorvus-ai/sdk"
import type { ApiAuthority } from "../services/api"
import { projectDirectoryKey } from "./project-directory"

type DockScope = { sessionID: string; directory: string; authority: ApiAuthority }
type OpenBody = BrowserOpenData["body"]

export function browserDockScopeTransition(
  previous: DockScope,
  next: DockScope,
  pendingSessionID: string | undefined,
  connection: { sessionID: string; ownedLiveSession: boolean } | undefined,
): "keep" | "disconnect" {
  if (
    projectDirectoryKey(previous.directory) !== projectDirectoryKey(next.directory) ||
    previous.authority.revision !== next.authority.revision
  ) return "disconnect"
  if (previous.sessionID === next.sessionID) return "keep"
  // Opening a live browser on an unsent chat creates and selects one real
  // canonical session; keep the active handshake/connection bound to it.
  if (
    previous.sessionID === "" &&
    next.sessionID !== "" &&
    ((pendingSessionID !== undefined && pendingSessionID === next.sessionID) ||
      (connection?.ownedLiveSession && connection.sessionID === next.sessionID))
  ) {
    return "keep"
  }
  return "disconnect"
}

export function browserDockOpenInput(
  input: Pick<OpenBody, "sessionID" | "mode" | "url" | "viewport" | "browserTabId" | "headless">,
): OpenBody {
  return {
    sessionID: input.sessionID,
    mode: input.mode,
    ...(input.headless === undefined ? {} : { headless: input.headless }),
    ...(input.url === undefined ? {} : { url: input.url }),
    ...(input.viewport === undefined ? {} : { viewport: input.viewport }),
    ...(input.browserTabId === undefined ? {} : { browserTabId: input.browserTabId }),
  }
}

export type BrowserDockBucket = "isolated" | "real"
export type BrowserDockMode = "embed" | "isolated" | "real"
export type BrowserRealTransport = "remote_debugging" | "extension"
export type BrowserLiveStageKind = "live" | "live-connecting" | "live-error" | "extension" | "empty"

export function parseBrowserDockMode(value: unknown): BrowserDockMode | undefined {
  return value === "embed" || value === "isolated" || value === "real" ? value : undefined
}

export function shouldDeferInitialBrowserNavigation(input: { isLive: boolean; active: boolean }): boolean {
  return input.isLive && !input.active
}

/**
 * Default Side Browser engine aligned with Codex's in-app browser:
 * - Active agent sessions and configured real-browser modes always use Live.
 * - Disabled Browser Use or missing project context falls back to Embed.
 * - Task-scoped `browser_preview` dev server targets keep Embed until an agent
 *   browser session takes focus.
 * - Otherwise, opening the Side Browser inside a project defaults to Live
 *   (headless isolated Chromium) so real websites work without iframe blocks
 *   and share the same `BrowserUseService` as the agent.
 */
export function resolveDefaultBrowserEngine(input: {
  configuredMode?: string
  browserEnabled?: boolean
  hasProjectDirectory: boolean
  hasTaskPreview: boolean
  hasActiveAgentSession?: boolean
}): "embed" | "live" {
  if (input.hasActiveAgentSession) return "live"
  if (input.browserEnabled === false) return "embed"
  if (input.configuredMode === "extension" || input.configuredMode === "remote_debugging") return "live"
  if (input.hasTaskPreview) return "embed"
  return input.hasProjectDirectory ? "live" : "embed"
}

export interface AgentBrowserSessionTrackerState {
  scopeKey: string
  baselineAccepted: boolean
  seenIDs: Set<string>
}

export function createAgentBrowserSessionTracker(): AgentBrowserSessionTrackerState {
  return { scopeKey: "", baselineAccepted: false, seenIDs: new Set() }
}

/**
 * Track active conversation browser sessions and emit only newly opened
 * agent-owned session IDs after the initial scope baseline settles.
 */
export function consumeNewAgentBrowserSessions(
  state: AgentBrowserSessionTrackerState,
  scopeKey: string,
  items: ReadonlyArray<{ sessionId: string; ownership: string }>,
  pending: boolean,
): string[] {
  if (!scopeKey) {
    state.scopeKey = ""
    state.baselineAccepted = false
    state.seenIDs.clear()
    return []
  }
  if (state.scopeKey !== scopeKey) {
    state.scopeKey = scopeKey
    state.baselineAccepted = false
    state.seenIDs.clear()
  }
  if (!state.baselineAccepted) {
    if (pending) return []
    state.baselineAccepted = true
    for (const item of items) {
      if (item.ownership === "agent") state.seenIDs.add(item.sessionId)
    }
    return []
  }
  const opened: string[] = []
  for (const item of items) {
    if (item.ownership !== "agent" || state.seenIDs.has(item.sessionId)) continue
    state.seenIDs.add(item.sessionId)
    opened.push(item.sessionId)
  }
  return opened
}

/**
 * Decide whether the canonical conversation Side Browser panel should
 * automatically attach to an active agent browser session.
 */
export function selectAutoAttachAgentSession<T extends { sessionId: string; mode?: string }>(input: {
  tabID: string
  panelActive: boolean
  hasEvidenceSelection: boolean
  hasConnection: boolean
  opening: boolean
  agent: T | undefined
  dismissedSessionIDs: ReadonlySet<string>
}): T | undefined {
  if (
    input.tabID !== "browser" ||
    !input.panelActive ||
    input.hasEvidenceSelection ||
    input.hasConnection ||
    input.opening
  ) {
    return undefined
  }
  if (!input.agent || input.dismissedSessionIDs.has(input.agent.sessionId)) return undefined
  return input.agent
}

/**
 * Select a transport for a new connection. Active sessions keep their admitted mode.
 * Choosing "real" never locks onto an unready transport when the other real
 * browser path becomes ready.
 */
export function resolveDockTargetMode(input: {
  bucket: BrowserDockBucket
  activeMode?: "isolated" | BrowserRealTransport
  configuredMode?: string
  preferredReal?: BrowserRealTransport
  nativeRemoteReady: boolean
  extensionConnected: boolean
}): "isolated" | BrowserRealTransport {
  if (input.activeMode) return input.activeMode
  if (input.bucket === "isolated") return "isolated"
  if (input.preferredReal === "extension" && input.extensionConnected) return "extension"
  if (input.preferredReal === "remote_debugging" && input.nativeRemoteReady) return "remote_debugging"
  if (input.configuredMode === "remote_debugging" && input.nativeRemoteReady) return "remote_debugging"
  if (input.configuredMode === "extension" && input.extensionConnected) return "extension"
  if (input.nativeRemoteReady) return "remote_debugging"
  if (input.extensionConnected) return "extension"
  if (input.preferredReal) return input.preferredReal
  return input.configuredMode === "extension" ? "extension" : "remote_debugging"
}

/**
 * Explicit stage display priority for live browser modes:
 * 1. Connected live stream (`live`)
 * 2. Active connection handshake (`live-connecting`)
 * 3. Actionable failure with retry & fallback (`live-error`)
 * 4. Real browser setup / one-click connect (`extension`)
 * 5. Empty quick-URL landing (`empty`)
 */
export function resolveLiveDockStage(input: {
  hasState: boolean
  opening: boolean
  hasError: boolean
  bucket: BrowserDockBucket
}): BrowserLiveStageKind {
  if (input.hasState) return "live"
  if (input.opening) return "live-connecting"
  if (input.hasError) return "live-error"
  return input.bucket === "real" ? "extension" : "empty"
}

export function carryableEmbedUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : undefined
  } catch {
    return undefined
  }
}

export function browserLiveFailureSummaryKey(kind: "reload" | "navigate" | "connection" | "action"): string {
  return kind === "navigate" ? "browser_preview.address.navigation_failed" : "browser_preview.live.error"
}
