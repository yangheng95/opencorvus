// ── AgentTrace fetch client ──
//
// Trace reads share an eight-entry cache scoped to the active connection and project.

import { LruCache } from "@opencorvus-ai/util/lru-cache"
import { apiJson } from "./api"
import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "./api-state"
import { projectDirectoryKey } from "../utils/project-directory"

export interface TraceEvent {
  ts: number
  kind: string
  sessionID?: string
  parentSessionID?: string
  taskID?: string
  agentName?: string
  agentMode?: string
  payload?: Record<string, any>
  [key: string]: any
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
      error: string
    }

// The server reads a bounded tail per trace. Share one retention window
// across Task and Session lookups, including inactive project directories.
const traces = new LruCache<string, TraceFetchResult>(8)

const EMPTY_RESULT: TraceFetchResult = { ok: true, events: [], traceDir: "", enabled: true }

function traceFetchError(error: unknown, target: string): TraceFetchResult {
  const message = error instanceof Error ? error.message : String(error)
  return {
    ok: false,
    events: [],
    traceDir: "",
    enabled: true,
    error: `${target}: ${message || "unknown trace fetch error"}`,
  }
}

function normaliseResult(data: unknown): TraceFetchResult {
  if (!data || typeof data !== "object") {
    return traceFetchError("malformed trace response: expected object", "trace")
  }
  const obj = data as Record<string, unknown>
  if (!Array.isArray(obj.events)) {
    return traceFetchError("malformed trace response: events must be an array", "trace")
  }
  if (typeof obj.traceDir !== "string") {
    return traceFetchError("malformed trace response: traceDir must be a string", "trace")
  }
  if (typeof obj.enabled !== "boolean") {
    return traceFetchError("malformed trace response: enabled must be a boolean", "trace")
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

onAuthChange(() => traces.clear())

export function traceCacheKey(kind: TraceKind, directory: string, id: string) {
  return JSON.stringify([captureApiAuthority().revision, kind, projectDirectoryKey(directory.trim()), id])
}

async function fetchTrace(kind: TraceKind, directory: string, id: string, force = false): Promise<TraceFetchResult> {
  if (!id) return EMPTY_RESULT
  const authority = captureApiAuthority()
  const cacheKey = traceCacheKey(kind, directory, id)
  if (!force) {
    const cached = traces.get(cacheKey)
    if (cached) return cached
  }
  try {
    const result = normaliseResult(await apiJson(tracePath(kind, id, directory), { authority }))
    if (result.ok && isApiAuthorityCurrent(authority)) traces.set(cacheKey, result)
    return result
  } catch (err) {
    return traceFetchError(err, `${kind} ${id}`)
  }
}

export function fetchSessionTrace(input: { sessionID: string; directory: string }, opts?: { force?: boolean }) {
  return fetchTrace("session", input.directory, input.sessionID, opts?.force)
}

export function fetchTaskTrace(input: { taskID: string; directory: string }, opts?: { force?: boolean }) {
  return fetchTrace("task", input.directory, input.taskID, opts?.force)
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
