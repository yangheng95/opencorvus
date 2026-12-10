import { apiJson, type ApiAuthority } from "./api"
import { directoryScopedPath } from "./task-path"

export interface SessionToolOutputBreakdown {
  tool: string
  calls: number
  errors: number
  outputChars: number
  sharePct: number
}

export interface SessionContextDiagnosticsReport {
  sessionID: string
  messageCount: number
  userMessages: number
  assistantMessages: number
  compactionCount: number
  tokens: {
    input: number
    output: number
    reasoning: number
    cacheRead: number
    cacheWrite: number
    totalPromptTokens: number
    cacheHitRatePct: number
  }
  latestStep?: {
    messageID: string
    providerID: string
    modelID: string
    finish: string | null
    totalPromptTokens: number
    cacheRead: number
    cacheHitRatePct: number
  }
  payloadChars: {
    userTextChars: number
    assistantTextChars: number
    toolInputChars: number
    toolOutputChars: number
    totalToolCalls: number
    failedToolCalls: number
  }
  cacheHealth: {
    status: "healthy" | "degraded" | "cold" | "insufficient_data"
    multiTurnSteps: number
    stalledCacheSteps: number
    uncachedInputTokens: number
  }
  topToolsByOutputChars: SessionToolOutputBreakdown[]
}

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
