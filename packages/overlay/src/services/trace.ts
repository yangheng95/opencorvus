// ── AgentTrace fetch client ──
//
// Trace reads share an eight-entry cache scoped to the active connection and project.

import { LruCache } from "@opencorvus-ai/util/lru-cache"
import { apiJson } from "./api"
import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange, type ApiAuthority } from "./api-state"
import { projectDirectoryKey } from "../utils/project-directory"

export interface TraceEvent {
  ts: number
  kind: string
  sessionID?: string
  parentSessionID?: string
  taskID?: string
  agentName?: string
  agentMode?: string
  payload?: Record<string, unknown>
  [key: string]: unknown
}

export type TraceFetchResult =
  | {
      ok: true
      events: TraceEvent[]
      /** Server-resolved trace directory; surfaces in the empty state so the
       *  operator can see WHICH dir was scanned (path-mismatch is the dominant
       *  cause of "events:[]" when agents have actually run). */
      traceDir: string
      /** Server's AgentTrace.isEnabled() value. False = OPENCORVUS_AGENT_TRACE=0
       *  was set on the server process and no traces are being written. */
      enabled: boolean
    }
  | {
      ok: false
      events: TraceEvent[]
      traceDir: string
      enabled: boolean
      error: { target: string; key: "trace.error.object" | "trace.error.events" | "trace.error.directory" | "trace.error.enabled" | "trace.error.unknown"; diagnostic?: string }
    }

// The server reads a bounded tail per trace. Share one retention window
// across Task and Session lookups, including inactive project directories.
const traces = new LruCache<string, TraceFetchResult>(8)

const EMPTY_RESULT: TraceFetchResult = { ok: true, events: [], traceDir: "", enabled: true }

function traceFetchError(error: Extract<TraceFetchResult, { ok: false }>["error"]): TraceFetchResult {
  return { ok: false, events: [], traceDir: "", enabled: true, error }
}

function normaliseResult(data: unknown): TraceFetchResult {
  if (!data || typeof data !== "object") {
    return traceFetchError({ key: "trace.error.object", target: "trace" })
  }
  const obj = data as Record<string, unknown>
  if (!Array.isArray(obj.events)) {
    return traceFetchError({ key: "trace.error.events", target: "trace" })
  }
  if (typeof obj.traceDir !== "string") {
    return traceFetchError({ key: "trace.error.directory", target: "trace" })
  }
  if (typeof obj.enabled !== "boolean") {
    return traceFetchError({ key: "trace.error.enabled", target: "trace" })
  }
  return { ok: true, events: obj.events as TraceEvent[], traceDir: obj.traceDir, enabled: obj.enabled }
}

function tracePath(kind: "session" | "task", id: string, directory: string): string {
  const dir = directory.trim()
  if (!dir) throw new Error("trace service requires a task directory")
  const query = new URLSearchParams({ directory: dir })
  return `${kind}/${encodeURIComponent(id)}/trace?${query.toString()}`
}

type TraceKind = "session" | "task"

export interface TraceFetchOptions {
  force?: boolean
  signal?: AbortSignal
  authority?: ApiAuthority
}

onAuthChange(() => traces.clear())

function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === "AbortError"
}

export function traceCacheKey(
  kind: TraceKind,
  directory: string,
  id: string,
  authority: ApiAuthority = captureApiAuthority(),
) {
  return JSON.stringify([authority.revision, kind, projectDirectoryKey(directory.trim()), id])
}

async function fetchTrace(
  kind: TraceKind,
  directory: string,
  id: string,
  opts?: TraceFetchOptions,
): Promise<TraceFetchResult> {
  if (!id) return EMPTY_RESULT
  if (opts?.signal?.aborted) {
    throw opts.signal.reason ?? new DOMException("Trace request aborted", "AbortError")
  }
  const authority = opts?.authority ?? captureApiAuthority()
  const cacheKey = traceCacheKey(kind, directory, id, authority)
  if (!opts?.force) {
    const cached = traces.get(cacheKey)
    if (cached) return cached
  }
  try {
    const result = normaliseResult(
      await apiJson(tracePath(kind, id, directory), { authority, signal: opts?.signal }),
    )
    if (result.ok && isApiAuthorityCurrent(authority)) traces.set(cacheKey, result)
    return result
  } catch (err) {
    if (opts?.signal?.aborted || isAbortError(err)) throw err
    return traceFetchError({ key: "trace.error.unknown", target: kind + " " + id, diagnostic: err instanceof Error ? err.message : String(err) })
  }
}

export function fetchSessionTrace(input: { sessionID: string; directory: string }, opts?: TraceFetchOptions) {
  return fetchTrace("session", input.directory, input.sessionID, opts)
}

export function fetchTaskTrace(input: { taskID: string; directory: string }, opts?: TraceFetchOptions) {
  return fetchTrace("task", input.directory, input.taskID, opts)
}

export function invalidateTraceCache(scope?: { directory?: string; sessionID?: string; taskID?: string }) {
  if (!scope) {
    traces.clear()
    return
  }
  if ((scope.sessionID || scope.taskID) && !scope.directory?.trim()) {
    throw new Error("trace cache invalidation requires a task directory")
  }
  if (scope.directory && scope.sessionID) traces.delete(traceCacheKey("session", scope.directory, scope.sessionID))
  if (scope.directory && scope.taskID) traces.delete(traceCacheKey("task", scope.directory, scope.taskID))
}
