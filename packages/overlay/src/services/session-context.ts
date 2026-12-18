import { apiJson, type ApiAuthority } from "./api"
import { directoryScopedPath } from "./task-path"

export interface SessionToolOutputBreakdown {
  tool: string
  calls: number
  errors: number
  outputChars: number
  sharePct: number
}

export type ContextCategoryKey =
  | "system"
  | "user"
  | "assistant"
  | "compaction"
  | "skill"
  | "tool"
  | "subagent"

export interface ContextCategoryBreakdown {
  key: ContextCategoryKey
  tokens: number
  chars: number
  sharePct: number
  itemCount: number
}

export interface LoadedSkillContextBreakdown {
  name: string
  calls: number
  filesLoaded: number
  tokens: number
  chars: number
  sharePct: number
}

export interface ActiveToolContextBreakdown {
  tool: string
  calls: number
  errors: number
  tokens: number
  chars: number
  sharePct: number
}

export type SubagentContextStatus = "running" | "completed" | "error" | "idle"

export interface SubagentContextBreakdown {
  sessionID: string
  agentID: string
  kind: string
  title: string
  status: SubagentContextStatus
  model: string
  steps: number
  parentContextTokens: number
  parentContextChars: number
  ownContextTokens: number
  totalPromptTokens: number
  outputTokens: number
  totalTokens: number
  cacheReadTokens: number
  cacheHitRatePct: number | null
}

export interface SessionContextComposition {
  totalTokens: number
  rawEstimatedTokens: number
  calibrated: boolean
  hasActivePrefix: boolean
  contextLimitTokens: number | null
  usableLimitTokens: number | null
  categories: ContextCategoryBreakdown[]
  systemDetail: {
    coreTokens: number
    userPreferenceTokens: number
    memoryTokens: number
    runtimeTokens: number
  }
  userDetail: {
    activeMessages: number
    textTokens: number
    mediaTokens: number
    mediaParts: number
  }
  assistantDetail: {
    activeSteps: number
    textTokens: number
    reasoningTokens: number
  }
  skillDetail: {
    mountedSkills: number
    loadedSkillsCount: number
    catalogTokens: number
    schemaTokens: number
    loadedTokens: number
    skills: LoadedSkillContextBreakdown[]
  }
  toolDetail: {
    exposedTools: number
    activeToolCalls: number
    failedToolCalls: number
    schemaTokens: number
    callTokens: number
    tools: ActiveToolContextBreakdown[]
  }
  subagentDetail: {
    totalSubagents: number
    runningSubagents: number
    schemaTokens: number
    handoffTokens: number
    ownContextPeakTokens: number
    ownTotalTokens: number
    subagents: SubagentContextBreakdown[]
  }
}

export type StepThroughputBasis = "decode" | "step"

export interface LatestStepThroughput {
  messageID: string
  providerID: string
  modelID: string
  outputTokens: number
  durationMs: number
  generationMs: number
  firstTokenMs: number | null
  tokensPerSec: number
  basis: StepThroughputBasis
}

export interface SessionThroughputSummary {
  measuredSteps: number
  totalOutputTokens: number
  totalGenerationMs: number
  averageTokensPerSec: number
  averageFirstTokenMs: number | null
  latest: LatestStepThroughput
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
  throughput?: SessionThroughputSummary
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
  composition: SessionContextComposition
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
