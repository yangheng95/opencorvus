import { bumpMcpCatalogRevision } from "./mcp"
import { invalidateComposerSlashCatalog } from "./composer-slash-refresh"
import { activeProjectDirectory } from "./project-directory"
import { projectDirectoryKey } from "../utils/project-directory"
import { bindInbox, closeInbox, wakeInbox } from "./rsi-event-inbox"
import { assertApiAuthorityCurrent, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { invalidateDailyUsageReading, invalidateSessionUsageReading } from "./usage"
import type { StreamHandle } from "./host-transport"
import { getHostTransport } from "./host-transport-runtime"
import { scheduleStreamReconnect } from "./stream-reconnect"
let globalEventStream: { handle: StreamHandle; authority: ApiAuthority } | null = null
let cancelGlobalEventRetry: (() => void) | null = null
let globalEventRetryAttempts = 0
export function dispatchGlobalEventFrame(rawData: string): void {
  let envelope: unknown
  try {
    envelope = JSON.parse(rawData)
  } catch {
    return
  }
  if (!envelope || typeof envelope !== "object") return
  const payload = (envelope as { payload?: { type?: unknown; properties?: unknown } }).payload
  if (!payload || typeof payload !== "object") return

  if (payload.type === "mcp.tools.changed" || payload.type === "mcp.prompts.changed" || payload.type === "mcp.resources.changed") {
    const directory = (envelope as { directory?: unknown }).directory
    if (typeof directory !== "string" || !directory.trim() ||
      projectDirectoryKey(directory) !== projectDirectoryKey(activeProjectDirectory())) return
    bumpMcpCatalogRevision()
    if (payload.type !== "mcp.resources.changed") invalidateComposerSlashCatalog()
    return
  }
  if (payload.type === "rsi.changed" || payload.type === "server.connected") {
    wakeInbox()
    return
  }
  if (payload.type === "usage.recorded") {
    invalidateDailyUsageReading()
    const props = payload.properties
    if (props && typeof props === "object" && typeof (props as { sessionID?: unknown }).sessionID === "string") {
      invalidateSessionUsageReading((props as { sessionID: string }).sessionID)
    }
  }
}

export function startRsiInbox(authority = captureApiAuthority()): void {
  assertApiAuthorityCurrent(authority)
  if (globalEventStream && isApiAuthorityCurrent(globalEventStream.authority)) return
  if (globalEventStream) stopRsiInbox()
  const transport = getHostTransport()
  const handle = transport.openStream(
    { path: "global/event", authority },
    {
      onOpen: () => {
        if (isApiAuthorityCurrent(authority) && handle === globalEventStream?.handle) {
          globalEventRetryAttempts = 0
        }
      },
      onEvent: (data) => {
        if (!isApiAuthorityCurrent(authority) || handle !== globalEventStream?.handle) return
        dispatchGlobalEventFrame(data)
      },
      onClose: (_reason, info) => {
        if (handle !== globalEventStream?.handle) return
        globalEventStream = null
        cancelGlobalEventRetry?.()
        cancelGlobalEventRetry = null
        if (info?.current === false || !isApiAuthorityCurrent(authority)) return
        cancelGlobalEventRetry = scheduleStreamReconnect({
          authority,
          attempt: globalEventRetryAttempts++,
          baseDelayMs: 4_000,
          reconnect: () => {
            cancelGlobalEventRetry = null
            if (isApiAuthorityCurrent(authority)) startRsiInbox(authority)
          },
        })
      },
      onError: () => {
        if (!isApiAuthorityCurrent(authority) || handle !== globalEventStream?.handle) return
        handle.close("transport-error")
      },
    },
  )
  globalEventStream = { handle, authority }
  bindInbox(authority)
}

export function stopRsiInbox(): void {
  closeInbox()
  globalEventRetryAttempts = 0
  cancelGlobalEventRetry?.()
  cancelGlobalEventRetry = null
  const handle = globalEventStream?.handle
  globalEventStream = null
  if (handle) handle.close("consumer-dispose")
}
