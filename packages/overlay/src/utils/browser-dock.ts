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
