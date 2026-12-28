import type { SessionContextResponse } from "@opencorvus-ai/sdk"
import { apiJson, type ApiAuthority } from "./api"
import { directoryScopedPath } from "./task-path"

export type SessionContextDiagnosticsReport = SessionContextResponse
export type SessionContextComposition = SessionContextDiagnosticsReport["composition"]
export type ContextCategoryBreakdown = SessionContextComposition["categories"][number]
export type ContextCategoryKey = ContextCategoryBreakdown["key"]
export type SubagentContextBreakdown = SessionContextComposition["subagentDetail"]["subagents"][number]
export type SubagentContextStatus = SubagentContextBreakdown["status"]
export type SessionThroughputSummary = NonNullable<SessionContextDiagnosticsReport["throughput"]>

export async function loadSessionContextDiagnostics(input: {
  sessionID: string
  directory: string
  signal?: AbortSignal
  authority?: ApiAuthority
}): Promise<SessionContextDiagnosticsReport> {
  const sessionID = input.sessionID.trim()
  if (!sessionID) throw new Error("loadSessionContextDiagnostics: sessionID is required")
  const path = directoryScopedPath(
    `session/${encodeURIComponent(sessionID)}/context`,
    input.directory,
    "loadSessionContextDiagnostics",
  )
  return apiJson<SessionContextDiagnosticsReport>(path, {
    signal: input.signal,
    authority: input.authority,
  })
}
