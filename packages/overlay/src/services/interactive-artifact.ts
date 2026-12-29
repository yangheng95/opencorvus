import { McpAppHostEvent } from "@opencorvus-ai/transport-protocol"
import type { InteractiveArtifactReadSessionArtifactResponses } from "@opencorvus-ai/sdk"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { directoryScopedPath } from "./task-path"
import { STREAM_RECONNECT_DELAY_MS, type StreamHandle } from "./host-transport"
import { getHostTransport } from "./host-transport-runtime"
import { scheduleStreamReconnect } from "./stream-reconnect"

export type InteractiveArtifact = InteractiveArtifactReadSessionArtifactResponses[200]
export type InteractiveArtifactPayload = InteractiveArtifact["payload"]
export type InteractiveArtifactSummary = {
  title: string
  renderer: InteractiveArtifactPayload["renderer"]
}

const INTERACTIVE_ARTIFACT_SUMMARY_LIMIT = 256
const interactiveArtifactSummaries = new Map<string, InteractiveArtifactSummary>()

function interactiveArtifactSummaryKey(input: {
  authorityRevision: number
  directory: string
  sessionID: string
  artifactID: string
}): string {
  return `${input.authorityRevision}\u0000${input.directory.trim()}\u0000${input.sessionID.trim()}\u0000${input.artifactID.trim()}`
}

function recordInteractiveArtifactSummary(
  key: string,
  summary: InteractiveArtifactSummary,
): InteractiveArtifactSummary {
  if (interactiveArtifactSummaries.has(key)) {
    interactiveArtifactSummaries.delete(key)
  } else if (interactiveArtifactSummaries.size >= INTERACTIVE_ARTIFACT_SUMMARY_LIMIT) {
    const oldest = interactiveArtifactSummaries.keys().next().value
    if (oldest !== undefined) interactiveArtifactSummaries.delete(oldest)
  }
  interactiveArtifactSummaries.set(key, summary)
  return summary
}

export function clearInteractiveArtifactSummaryCache(): void {
  interactiveArtifactSummaries.clear()
}

export function cachedSessionInteractiveArtifactSummary(input: {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  artifactID: string
}): InteractiveArtifactSummary | undefined {
  const authority = input.authority ?? captureApiAuthority()
  if (!isApiAuthorityCurrent(authority)) return undefined
  const key = interactiveArtifactSummaryKey({
    authorityRevision: authority.revision,
    directory: input.directory,
    sessionID: input.sessionID,
    artifactID: input.artifactID,
  })
  return interactiveArtifactSummaries.get(key)
}

export async function loadSessionInteractiveArtifact(input: {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  artifactID: string
  signal?: AbortSignal
}): Promise<InteractiveArtifact> {
  const authority = input.authority ?? captureApiAuthority()
  const path = directoryScopedPath(
    `session/${encodeURIComponent(input.sessionID)}/interactive-artifact/${encodeURIComponent(input.artifactID)}`,
    input.directory,
    "loadSessionInteractiveArtifact",
  )
  const artifact = await apiJson<InteractiveArtifact>(path, { authority, signal: input.signal })
  if (isApiAuthorityCurrent(authority)) {
    recordInteractiveArtifactSummary(
      interactiveArtifactSummaryKey({
        authorityRevision: authority.revision,
        directory: input.directory,
        sessionID: input.sessionID,
        artifactID: input.artifactID,
      }),
      {
        title: String(artifact.payload.title || "").trim(),
        renderer: artifact.payload.renderer,
      },
    )
  }
  return artifact
}

export async function loadSessionInteractiveArtifactSummary(input: {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  artifactID: string
  signal?: AbortSignal
}): Promise<InteractiveArtifactSummary> {
  const cached = cachedSessionInteractiveArtifactSummary(input)
  if (cached) return cached
  const artifact = await loadSessionInteractiveArtifact(input)
  return {
    title: String(artifact.payload.title || "").trim(),
    renderer: artifact.payload.renderer,
  }
}

export async function requestMcpApp<T>(input: {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  artifactID: string
  request: {
    method:
      | "tools/call"
      | "tools/list"
      | "resources/list"
      | "resources/templates/list"
      | "resources/read"
      | "prompts/list"
      | "ui/update-model-context"
    params?: Record<string, unknown>
  }
  signal?: AbortSignal
}): Promise<T> {
  const path = directoryScopedPath(
    `session/${encodeURIComponent(input.sessionID)}/interactive-artifact/${encodeURIComponent(input.artifactID)}/mcp-app/request`,
    input.directory,
    "requestMcpApp",
  )
  return apiJson<T>(path, {
    authority: input.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input.request),
    signal: input.signal,
    timeoutMilliseconds: null,
  })
}

export type { McpAppHostEvent }

type McpAppEventSubscriber = {
  artifactID: string
  onEvent: (event: McpAppHostEvent) => void
  onError: (error: unknown) => void
  failureReported?: boolean
}

// Limit diagnostics to one per subscription and keep guest payloads out of logs.
function notifySubscriber(subscriber: McpAppEventSubscriber, notification: { event: McpAppHostEvent } | { error: unknown }) {
  try {
    if ("event" in notification) subscriber.onEvent(notification.event)
    else subscriber.onError(notification.error)
  } catch {
    if (subscriber.failureReported) return
    subscriber.failureReported = true
    console.warn("[mcp-app] Host stream subscriber failed", "event" in notification ? "onEvent" : "onError")
  }
}

type SharedMcpAppEventStream = {
  authority: ApiAuthority
  handle: StreamHandle
  subscribers: Map<symbol, McpAppEventSubscriber>
  connectedEvent?: McpAppHostEvent
  cancelRetry?: () => void
  attempts: number
}

const sharedMcpAppEventStreams = new Map<string, SharedMcpAppEventStream>()

export function retireMcpAppEventStreams(): void {
  interactiveArtifactSummaries.clear()
  const previous = [...sharedMcpAppEventStreams.values()]
  sharedMcpAppEventStreams.clear()
  for (const owner of previous) {
    owner.cancelRetry?.()
    owner.connectedEvent = undefined
    owner.handle.close("superseded")
    owner.subscribers.clear()
  }
}


export function openMcpAppHostEventStream(input: {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  artifactID: string
  onEvent: (event: McpAppHostEvent) => void
  onError: (error: unknown) => void
}): StreamHandle {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const directory = input.directory.trim()
  const sessionID = input.sessionID
  const key = JSON.stringify([directory, sessionID])
  const token = Symbol(input.artifactID)
  const subscriber = { artifactID: input.artifactID, onEvent: input.onEvent, onError: input.onError }
  let shared = sharedMcpAppEventStreams.get(key)
  if (shared && !isApiAuthorityCurrent(shared.authority)) {
    sharedMcpAppEventStreams.delete(key)
    shared.cancelRetry?.()
    shared.handle.close("superseded")
    shared = undefined
  }
  if (!shared) {
    const subscribers = new Map<symbol, McpAppEventSubscriber>([[token, subscriber]])
    const next: SharedMcpAppEventStream = {
      authority,
      subscribers,
      handle: { close() {} },
      attempts: 0,
    }
    const connect = () => {
      if (!isApiAuthorityCurrent(authority) || sharedMcpAppEventStreams.get(key) !== next) return
      // The connection is shared by a session, but every admission needs
      // an artifact still owned by a mounted subscriber.
      const admission = subscribers.values().next().value
      if (!admission) return
      next.connectedEvent = undefined
      let closed = false
      let malformed = false
      const owns = () => !closed && !malformed && isApiAuthorityCurrent(authority) &&
        sharedMcpAppEventStreams.get(key) === next
      const handle = getHostTransport().openStream(
        {
          authority,
          path: `session/${encodeURIComponent(sessionID)}/interactive-artifact/${encodeURIComponent(admission.artifactID)}/mcp-app/events`,
          query: { directory },
        },
        {
          onOpen() {
            if (owns()) next.attempts = 0
          },
          onEvent(data) {
            if (!owns()) return
            let event: McpAppHostEvent
            try {
              event = McpAppHostEvent.parse(JSON.parse(data))
            } catch (error) {
              malformed = true
              next.connectedEvent = undefined
              for (const subscriber of [...subscribers.values()]) notifySubscriber(subscriber, { error })
              handle.close("transport-error")
              return
            }
            if (event.type === "mcp-app.connected") next.connectedEvent = event
            for (const subscriber of [...subscribers.values()]) notifySubscriber(subscriber, { event })
          },
          onError(error) {
            if (!owns()) return
            for (const subscriber of [...subscribers.values()]) notifySubscriber(subscriber, { error })
          },
          onClose(reason, info) {
            if (closed) return
            closed = true
            next.connectedEvent = undefined
            if (info?.current === false || !isApiAuthorityCurrent(authority)) {
              next.cancelRetry?.()
              if (sharedMcpAppEventStreams.get(key) === next) sharedMcpAppEventStreams.delete(key)
              return
            }
            if (sharedMcpAppEventStreams.get(key) === next && subscribers.size > 0) {
              if (!malformed) {
                const error = new Error(`MCP App Host event stream closed: ${reason}`)
                for (const subscriber of [...subscribers.values()]) notifySubscriber(subscriber, { error })
              }
              next.cancelRetry?.()
              next.cancelRetry = scheduleStreamReconnect({
                authority,
                attempt: next.attempts++,
                baseDelayMs: STREAM_RECONNECT_DELAY_MS,
                reconnect: connect,
              })
            }
          },
        },
      )
      next.handle = handle
    }
    sharedMcpAppEventStreams.set(key, next)
    shared = next
    connect()
  } else {
    shared.subscribers.set(token, subscriber)
    // Replay the actual connection boundary: a late mounted artifact may have
    // read its snapshot before a lifecycle event reached this shared stream.
    if (shared.connectedEvent) {
      const connectedEvent = shared.connectedEvent
      queueMicrotask(() => {
        if (isApiAuthorityCurrent(authority) && sharedMcpAppEventStreams.get(key) === shared && shared!.connectedEvent === connectedEvent && shared!.subscribers.has(token)) {
          notifySubscriber(subscriber, { event: connectedEvent })
        }
      })
    }
  }
  let closed = false
  return {
    close(initiator) {
      if (closed) return
      closed = true
      shared!.subscribers.delete(token)
      if (shared!.subscribers.size > 0) return
      shared!.cancelRetry?.()
      if (sharedMcpAppEventStreams.get(key) === shared) sharedMcpAppEventStreams.delete(key)
      shared!.handle.close(initiator)
    },
  }
}
