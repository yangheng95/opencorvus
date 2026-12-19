import z from "zod"
import {
  RUNTIME_CONTEXT_METADATA_KEY,
  RuntimeContextMetadataSchema,
  toolExecutionStatus,
} from "@opencorvus-ai/transport-protocol"
import {
  resolveStepThroughput,
  summarizeStepThroughputs,
  type ResolvedStepThroughput,
} from "@opencorvus-ai/util/token-throughput"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { sideChatIdentity } from "@/chat/side-chat-identity"
import { EffectiveConfig } from "@/config/effective"
import { listDispatchLineage } from "@/engine/dispatch-lineage"
import { listMissionTasks, sessionIDsForTask } from "@/engine/store"
import { taskIDForSession } from "@/engine/task-session-lineage"
import {
  listConversationAgentSessionsForSessionTree,
  listTaskConversationAgentSessions,
  type ConversationAgentSessionLedgerRow,
} from "@/orchestrator/task-event"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Provider } from "@/provider/provider"
import { SubagentRuntime, type ManagedSubagentRunStatus } from "@/runtime/subagent-runtime"
import {
  isPostCompactionAssistantStep,
  lastFinishedRequest,
  latestActiveCompactionCheckpoint,
} from "@/runtime/turn-budget"
import { Database, and, asc, inArray, sql } from "@/storage/db"
import { Token } from "@/util/token"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import { CompactionCoverage } from "./compaction-coverage"
import { CompactionHandoff } from "./compaction-handoff"
import { ContextBudget } from "./context-budget"
import { Session } from "./index"
import { Message } from "./message"
import { rawToolResultOutput } from "./tool-result-normalization"
import { RequestBudget } from "./request-budget"
import { isHostRuntimeContextPart } from "./runtime-context-part"
import { SessionRuntimeContext } from "./runtime-context"
import { localAssistantSql, MessageTable, PartTable } from "./session.sql"
import { SessionStatus } from "./status"
import { SystemPrompt } from "./system"
import { ToolContextPruning } from "./tool-context-pruning"
import { toolFailureModelText } from "./tool-failure-cause"

const ToolOutputBreakdownSchema = z.object({
  tool: z.string(),
  calls: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  outputChars: z.number().int().nonnegative(),
  sharePct: z.number(),
})

export const ContextCategoryKeySchema = z.enum([
  "system",
  "user",
  "assistant",
  "compaction",
  "skill",
  "tool",
  "subagent",
])

export type ContextCategoryKey = z.infer<typeof ContextCategoryKeySchema>

const ContextCategoryBreakdownSchema = z.object({
  key: ContextCategoryKeySchema,
  tokens: z.number().int().nonnegative(),
  chars: z.number().int().nonnegative(),
  sharePct: z.number(),
  itemCount: z.number().int().nonnegative(),
})

const LoadedSkillContextBreakdownSchema = z.object({
  name: z.string(),
  calls: z.number().int().nonnegative(),
  filesLoaded: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
  chars: z.number().int().nonnegative(),
  sharePct: z.number(),
})

const ActiveToolContextBreakdownSchema = z.object({
  tool: z.string(),
  calls: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
  chars: z.number().int().nonnegative(),
  sharePct: z.number(),
})

const SubagentContextStatusSchema = z.enum(["running", "completed", "error", "idle"])

const SubagentContextBreakdownSchema = z.object({
  sessionID: z.string(),
  agentID: z.string(),
  kind: z.string(),
  title: z.string(),
  status: SubagentContextStatusSchema,
  model: z.string(),
  steps: z.number().int().nonnegative(),
  parentContextTokens: z.number().int().nonnegative(),
  parentContextChars: z.number().int().nonnegative(),
  ownContextTokens: z.number().int().nonnegative(),
  totalPromptTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheHitRatePct: z.number().nullable(),
})

const SessionContextCompositionSchema = z.object({
  totalTokens: z.number().int().nonnegative(),
  rawEstimatedTokens: z.number().int().nonnegative(),
  calibrated: z.boolean(),
  hasActivePrefix: z.boolean(),
  contextLimitTokens: z.number().int().positive().nullable(),
  usableLimitTokens: z.number().int().positive().nullable(),
  categories: z.array(ContextCategoryBreakdownSchema),
  systemDetail: z.object({
    coreTokens: z.number().int().nonnegative(),
    userPreferenceTokens: z.number().int().nonnegative(),
    memoryTokens: z.number().int().nonnegative(),
    runtimeTokens: z.number().int().nonnegative(),
  }),
  userDetail: z.object({
    activeMessages: z.number().int().nonnegative(),
    textTokens: z.number().int().nonnegative(),
    mediaTokens: z.number().int().nonnegative(),
    mediaParts: z.number().int().nonnegative(),
  }),
  assistantDetail: z.object({
    activeSteps: z.number().int().nonnegative(),
    textTokens: z.number().int().nonnegative(),
    reasoningTokens: z.number().int().nonnegative(),
  }),
  skillDetail: z.object({
    mountedSkills: z.number().int().nonnegative(),
    loadedSkillsCount: z.number().int().nonnegative(),
    catalogTokens: z.number().int().nonnegative(),
    schemaTokens: z.number().int().nonnegative(),
    loadedTokens: z.number().int().nonnegative(),
    skills: z.array(LoadedSkillContextBreakdownSchema),
  }),
  toolDetail: z.object({
    exposedTools: z.number().int().nonnegative(),
    activeToolCalls: z.number().int().nonnegative(),
    failedToolCalls: z.number().int().nonnegative(),
    schemaTokens: z.number().int().nonnegative(),
    callTokens: z.number().int().nonnegative(),
    tools: z.array(ActiveToolContextBreakdownSchema),
  }),
  subagentDetail: z.object({
    totalSubagents: z.number().int().nonnegative(),
    runningSubagents: z.number().int().nonnegative(),
    schemaTokens: z.number().int().nonnegative(),
    handoffTokens: z.number().int().nonnegative(),
    ownContextPeakTokens: z.number().int().nonnegative(),
    ownTotalTokens: z.number().int().nonnegative(),
    subagents: z.array(SubagentContextBreakdownSchema),
  }),
})

const StepThroughputBasisSchema = z.enum(["decode", "step"])

const LatestStepThroughputSchema = z.object({
  messageID: z.string(),
  providerID: z.string(),
  modelID: z.string(),
  outputTokens: z.number().int().nonnegative(),
  durationMs: z.number().positive(),
  generationMs: z.number().positive(),
  firstTokenMs: z.number().nonnegative().nullable(),
  tokensPerSec: z.number().nonnegative(),
  basis: StepThroughputBasisSchema,
})

const SessionThroughputSchema = z.object({
  measuredSteps: z.number().int().positive(),
  totalOutputTokens: z.number().int().nonnegative(),
  totalGenerationMs: z.number().positive(),
  averageTokensPerSec: z.number().nonnegative(),
  averageFirstTokenMs: z.number().nonnegative().nullable(),
  latest: LatestStepThroughputSchema,
})

const SessionContextDiagnosticsReportSchema = z.object({
  sessionID: z.string(),
  messageCount: z.number().int().nonnegative(),
  userMessages: z.number().int().nonnegative(),
  assistantMessages: z.number().int().nonnegative(),
  compactionCount: z.number().int().nonnegative(),
  tokens: z.object({
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
    reasoning: z.number().int().nonnegative(),
    cacheRead: z.number().int().nonnegative(),
    cacheWrite: z.number().int().nonnegative(),
    totalPromptTokens: z.number().int().nonnegative(),
    cacheHitRatePct: z.number(),
  }),
  latestStep: z
    .object({
      messageID: z.string(),
      providerID: z.string(),
      modelID: z.string(),
      finish: z.string().nullable(),
      totalPromptTokens: z.number().int().nonnegative(),
      cacheRead: z.number().int().nonnegative(),
      cacheHitRatePct: z.number(),
    })
    .optional(),
  throughput: SessionThroughputSchema.optional(),
  payloadChars: z.object({
    userTextChars: z.number().int().nonnegative(),
    assistantTextChars: z.number().int().nonnegative(),
    toolInputChars: z.number().int().nonnegative(),
    toolOutputChars: z.number().int().nonnegative(),
    totalToolCalls: z.number().int().nonnegative(),
    failedToolCalls: z.number().int().nonnegative(),
  }),
  cacheHealth: z.object({
    status: z.enum(["healthy", "degraded", "cold", "insufficient_data"]),
    multiTurnSteps: z.number().int().nonnegative(),
    stalledCacheSteps: z.number().int().nonnegative(),
    uncachedInputTokens: z.number().int().nonnegative(),
  }),
  topToolsByOutputChars: z.array(ToolOutputBreakdownSchema),
  composition: SessionContextCompositionSchema,
})

type ToolOutputBreakdown = z.infer<typeof ToolOutputBreakdownSchema>
export type ContextCategoryBreakdown = z.infer<typeof ContextCategoryBreakdownSchema>
export type LoadedSkillContextBreakdown = z.infer<typeof LoadedSkillContextBreakdownSchema>
export type ActiveToolContextBreakdown = z.infer<typeof ActiveToolContextBreakdownSchema>
export type SubagentContextStatus = z.infer<typeof SubagentContextStatusSchema>
export type SubagentContextBreakdown = z.infer<typeof SubagentContextBreakdownSchema>
export type SessionContextComposition = z.infer<typeof SessionContextCompositionSchema>
export type LatestStepThroughput = z.infer<typeof LatestStepThroughputSchema>
export type SessionContextDiagnosticsReport = z.infer<typeof SessionContextDiagnosticsReportSchema>

export interface SubagentContextSeed {
  readonly sessionID: string
  readonly agentID: string
  readonly kind: string
  readonly title: string
  readonly status: SubagentContextStatus
  readonly model: string
  readonly steps: number
  readonly ownContextTokens: number
  readonly totalPromptTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly cacheReadTokens: number
  readonly cacheHitRatePct: number | null
  readonly aliases?: readonly string[]
}

export interface ContextCompositionAnalysisInput {
  /** Active messages in the post-compaction window (defaults to `messages` filtered for pending delivery). */
  readonly activeMessages?: readonly Message.WithParts[]
  /** Persisted Byte-0 system + wire-tool prefix snapshot when available. */
  readonly activePrefix?: SystemPrompt.ActivePrefixSnapshot
  /** First admitted catalog for the active assistant and loader in this window. */
  readonly skillBaseline?: SessionRuntimeContext.PersistedSkillSurfaceBaseline & { toolID: string }
  /** Authoritative model capacity limits when resolved from the provider catalog + effective config. */
  readonly modelLimits?: {
    readonly contextLimitTokens: number | null
    readonly usableLimitTokens: number | null
  }
  /** True when inspecting a delegated worker/subagent session directly so caller prompts count as `user`. */
  readonly sessionIsDelegatedChild?: boolean
  /** Child subagent/task session metrics resolved via batched SQL. */
  readonly subagents?: readonly SubagentContextSeed[]
  /** Persisted tool request Part ID to the dispatched or observed child sessions. */
  readonly subagentToolTargets?: ReadonlyMap<string, readonly string[]>
}

const SKILL_TOOL_IDS = new Set<string>(["skill", "mission_skill", "skill_market"])

const SUBAGENT_COORDINATION_TOOL_IDS = new Set<string>([
  "delegate_agent",
  "dispatch_agent",
  "dispatch_agents",
  "cancel_subagent",
  "read_agent_message",
  "respond_agent_coordination",
  "panel_create_task",
  "panel_query_task",
  "panel_query_task_artifacts",
  "panel_read_task_artifact",
  "panel_read_task_message",
  "panel_read_task_dispatch_evidence",
  "panel_send_task_message",
  "panel_resume_task",
  "panel_extend_task_acceptance",
  "panel_cancel_task",
  ...DispatchAdapterContractRegistry.ids,
])

const HOST_CONTROL_USER_AUTHORS = new Set<string>([
  "orchestrator",
  "goal-controller",
  "hook",
  "compaction",
  "OpenCorvus runtime recovery",
])

const SQL_IN_CHUNK_SIZE = 200
const MAX_ACTIVE_TOOLS_REPORTED = 12

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function computeCacheHitRatePct(inputTokens: number, cacheRead: number, cacheWrite: number): {
  totalPromptTokens: number
  cacheHitRatePct: number
} {
  const totalPromptTokens = inputTokens + cacheRead + cacheWrite
  const cacheHitRatePct = totalPromptTokens > 0 ? round1((cacheRead / totalPromptTokens) * 100) : 0
  return { totalPromptTokens, cacheHitRatePct }
}

export function classifyContextToolKind(toolName: string): "skill" | "subagent" | "tool" {
  const normalized = toolName.trim()
  if (SKILL_TOOL_IDS.has(normalized)) return "skill"
  if (SUBAGENT_COORDINATION_TOOL_IDS.has(normalized)) return "subagent"
  return "tool"
}

function textWeightAndChars(text: string): { weight: number; chars: number } {
  if (!text) return { weight: 0, chars: 0 }
  return {
    weight: Token.weightCounts(Token.countScripts(text)),
    chars: text.length,
  }
}

function jsonValueWeightAndChars(value: unknown): { weight: number; chars: number } {
  const chars = RequestBudget.estimateJsonValueChars(value)
  if (chars === 0) return { weight: 0, chars: 0 }
  return {
    weight: RequestBudget.estimateJsonValueTokens(value),
    chars,
  }
}

/**
 * Largest Remainder Method (Hamilton apportionment): distributes an integer
 * `targetTotal` across non-negative `weights` so every zero weight receives `0`
 * and the returned non-negative integers sum to `targetTotal` with zero drift.
 */
export function apportionIntegerTokens(targetTotal: number, weights: readonly number[]): number[] {
  const count = weights.length
  if (count === 0) return []
  const total = Math.max(0, Math.round(targetTotal))
  if (total === 0) return new Array<number>(count).fill(0)

  let sumWeights = 0
  for (let i = 0; i < count; i += 1) {
    const w = weights[i]!
    if (Number.isFinite(w) && w > 0) sumWeights += w
  }
  if (sumWeights <= 0) {
    const fallback = new Array<number>(count).fill(0)
    fallback[0] = total
    return fallback
  }

  const floors = new Array<number>(count).fill(0)
  const remainders: Array<{ index: number; remainder: number; weight: number }> = []
  let floorSum = 0
  for (let i = 0; i < count; i += 1) {
    const raw = weights[i]!
    const w = Number.isFinite(raw) && raw > 0 ? raw : 0
    if (w === 0) continue
    const exact = (total * w) / sumWeights
    const whole = Math.floor(exact)
    floors[i] = whole
    floorSum += whole
    remainders.push({ index: i, remainder: exact - whole, weight: w })
  }

  let leftover = total - floorSum
  if (leftover > 0 && remainders.length > 0) {
    remainders.sort(
      (left, right) =>
        right.remainder - left.remainder || right.weight - left.weight || left.index - right.index,
    )
    for (let k = 0; k < leftover; k += 1) {
      const winner = remainders[k % remainders.length]!
      floors[winner.index]! += 1
    }
  }
  return floors
}

function splitInjectedMemoryBlock(memoryText: string): {
  userPreferenceText: string
  projectMemoryText: string
  policyOnlyCoreText: string
} {
  if (!memoryText) {
    return { userPreferenceText: "", projectMemoryText: "", policyOnlyCoreText: "" }
  }
  const prefHeaders = [
    "## Global USER_MEMORY.MD",
    "Global USER_MEMORY.MD is available through memory.global_read",
  ]
  let prefStart = -1
  for (const header of prefHeaders) {
    const idx = memoryText.indexOf(header)
    if (idx >= 0 && (prefStart < 0 || idx < prefStart)) {
      prefStart = idx
    }
  }
  if (prefStart < 0) {
    return { userPreferenceText: "", projectMemoryText: memoryText, policyOnlyCoreText: "" }
  }

  const nextMarkers = [
    "\n\n## Project MEMORY.MD",
    "\n\nProject MEMORY.MD is available through memory.project_read",
    "\n\n## Workspace .opencorvus/MEMORY.md",
    "\n\n## Memory Policy",
    "\n</project-memory>",
  ]
  let prefEnd = memoryText.length
  for (const marker of nextMarkers) {
    const idx = memoryText.indexOf(marker, prefStart + 1)
    if (idx >= 0 && idx < prefEnd) {
      prefEnd = idx
    }
  }

  const before = memoryText.slice(0, prefStart)
  const userPreferenceText = memoryText.slice(prefStart, prefEnd)
  const after = memoryText.slice(prefEnd)
  const combinedRest = `${before}${after}`
  const hasActualProjectMemory =
    combinedRest.includes("## Project MEMORY.MD") ||
    combinedRest.includes("Project MEMORY.MD is available through memory.project_read") ||
    combinedRest.includes("## Workspace .opencorvus/MEMORY.md")

  if (!hasActualProjectMemory) {
    return {
      userPreferenceText,
      projectMemoryText: "",
      policyOnlyCoreText: combinedRest,
    }
  }
  return {
    userPreferenceText,
    projectMemoryText: combinedRest,
    policyOnlyCoreText: "",
  }
}

function partitionSystem0Slices(input: {
  system0: string
  skillStableSection?: string
  memoryRange?: { start: number; length: number }
}): {
  coreText: string
  userPreferenceText: string
  memoryText: string
  skillText: string
} {
  const { system0 } = input
  const tagged: Array<{ start: number; end: number; kind: "skill" | "memory" }> = []
  const section = input.skillStableSection
  const skillStart = section ? system0.indexOf(section) : -1
  if (section && skillStart >= 0) tagged.push({ start: skillStart, end: skillStart + section.length, kind: "skill" })
  const range = input.memoryRange
  if (range && range.length > 0 && range.start >= 0) {
    const end = range.start + range.length
    if (end <= system0.length && tagged.every(seg => end <= seg.start || range.start >= seg.end)) {
      tagged.push({ start: range.start, end, kind: "memory" })
    }
  }
  if (!tagged.length) {
    return { coreText: system0, userPreferenceText: "", memoryText: "", skillText: "" }
  }
  tagged.sort((a, b) => a.start - b.start)

  let cursor = 0
  const coreChunks: string[] = []
  let skillText = ""
  let rawMemoryText = ""
  for (const seg of tagged) {
    if (seg.start > cursor) coreChunks.push(system0.slice(cursor, seg.start))
    const chunk = system0.slice(seg.start, seg.end)
    if (seg.kind === "skill") skillText += chunk
    else rawMemoryText += chunk
    cursor = seg.end
  }
  if (cursor < system0.length) coreChunks.push(system0.slice(cursor))

  const splitMem = splitInjectedMemoryBlock(rawMemoryText)
  if (splitMem.policyOnlyCoreText) {
    coreChunks.push(splitMem.policyOnlyCoreText)
  }

  return {
    coreText: coreChunks.join(""),
    userPreferenceText: splitMem.userPreferenceText,
    memoryText: splitMem.projectMemoryText,
    skillText,
  }
}

interface LeafAccumulator {
  preWeight: number
  postWeight: number
  chars: number
}

function createLeaf(): LeafAccumulator {
  return { preWeight: 0, postWeight: 0, chars: 0 }
}

function addLeaf(leaf: LeafAccumulator, weight: number, chars: number, isPostAnchor: boolean): void {
  if (weight > 0) {
    if (isPostAnchor) leaf.postWeight += weight
    else leaf.preWeight += weight
  }
  if (chars > 0) leaf.chars += chars
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function nonEmptyTrimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function parseJsonRecord(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== "string") return asRecord(raw)
  const trimmed = raw.trim()
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return undefined
  try {
    return asRecord(JSON.parse(trimmed))
  } catch {
    return undefined
  }
}

function runtimeContextPartKind(part: Message.Part): string | undefined {
  if (!isHostRuntimeContextPart(part) || part.type !== "text") return undefined
  const meta = asRecord(part.metadata)
  if (!meta) return undefined
  const rc = meta[RUNTIME_CONTEXT_METADATA_KEY]
  const parsed = RuntimeContextMetadataSchema.safeParse(rc)
  if (parsed.success) return parsed.data.kind
  return "ephemeral_handles"
}

function extractSkillLoadIdentity(part: Message.ToolPart): { name: string; hasFile: boolean } {
  const inputRec = asRecord(part.state.input)
  const metaRec = "metadata" in part.state ? asRecord(part.state.metadata) : undefined
  const name = nonEmptyTrimmed(metaRec?.name) || nonEmptyTrimmed(inputRec?.name)
  const file = nonEmptyTrimmed(metaRec?.file) || nonEmptyTrimmed(inputRec?.file)
  return { name, hasFile: Boolean(file) }
}

function resolveSubagentTargetsForToolPart(input: {
  part: Message.ToolPart
  knownSubagentsByKey: ReadonlyMap<string, string>
  knownSubagentsByAgentID: ReadonlyMap<string, readonly string[]>
  explicitTargets?: ReadonlyMap<string, readonly string[]>
}): string[] {
  const { part, knownSubagentsByKey, knownSubagentsByAgentID, explicitTargets } = input
  const normalizeTargets = (candidates: readonly string[]): string[] => {
    const resolved: string[] = []
    for (const candidate of candidates) {
      const trimmed = candidate.trim()
      if (!trimmed) continue
      const canonical = knownSubagentsByKey.get(trimmed)
      if (canonical && !resolved.includes(canonical)) {
        resolved.push(canonical)
      }
    }
    return resolved
  }

  const fromExplicit = explicitTargets?.get(part.id)
  if (fromExplicit) return normalizeTargets(fromExplicit)

  const metaRec = "metadata" in part.state ? asRecord(part.state.metadata) : undefined
  const inputRec = asRecord(part.state.input)

  const directCandidates: string[] = []
  const pushCandidate = (raw: unknown, prefix = "") => {
    const text = nonEmptyTrimmed(raw)
    if (!text) return
    directCandidates.push(prefix ? `${prefix}${text}` : text)
    if (prefix) directCandidates.push(text)
  }

  pushCandidate(metaRec?.childSessionID)
  pushCandidate(metaRec?.sessionID)
  pushCandidate(metaRec?.session_id)
  pushCandidate(metaRec?.taskID, "task:")
  pushCandidate(metaRec?.task_id, "task:")
  pushCandidate(inputRec?.session_id)
  pushCandidate(inputRec?.task_id, "task:")

  if (Array.isArray(inputRec?.session_ids)) {
    for (const sid of inputRec.session_ids) pushCandidate(sid)
  }
  if (part.state.status === "completed") {
    const outputRec = parseJsonRecord(rawToolResultOutput(part.state.output, part.state.metadata))
    if (outputRec) {
      pushCandidate(outputRec.session_id)
      pushCandidate(outputRec.sessionID)
      pushCandidate(outputRec.child_session_id)
      pushCandidate(outputRec.task_id, "task:")
      pushCandidate(asRecord(outputRec.task)?.id, "task:")
      if (Array.isArray(outputRec.subagents)) {
        for (const item of outputRec.subagents) {
          const itemRec = asRecord(item)
          pushCandidate(itemRec?.sessionID)
          pushCandidate(itemRec?.session_id)
        }
      }
    }
  }

  const matchedDirect = normalizeTargets(directCandidates)
  if (matchedDirect.length > 0) return matchedDirect

  const targetAgent =
    nonEmptyTrimmed(inputRec?.agent) ||
    nonEmptyTrimmed(inputRec?.target_agent_id) ||
    (DispatchAdapterContractRegistry.isID(part.tool) ? part.tool : "")
  if (targetAgent) {
    const byAgent = knownSubagentsByAgentID.get(targetAgent)
    if (byAgent && byAgent.length === 1) return [...byAgent]
  }

  return []
}

function cleanSubagentDisplayTitle(title: string, agentID: string): string {
  const trimmed = title.trim()
  if (!trimmed) return agentID
  const stripped = trimmed.replace(/^Delegated(?:\s*\(fork\))?:\s*/i, "").trim()
  return stripped || trimmed
}

function buildContextComposition(input: {
  allMessagesCompactionCount: number
  outputText: (part: Message.ToolPart, text: string) => string
  options?: ContextCompositionAnalysisInput
  fallbackMessages: readonly Message.WithParts[]
}): SessionContextComposition {
  const options = input.options
  const rawWindow = options?.activeMessages ?? input.fallbackMessages
  const activeMessages = rawWindow.filter((msg) => !Message.isPendingInput(msg))
  const coveredDiagnostics = CompactionCoverage.coveredDiagnostics([...activeMessages])

  // Locate the latest post-compaction non-summary assistant step with positive single-request prompt tokens.
  const activeCheckpoint = latestActiveCompactionCheckpoint(activeMessages)
  let anchorAssistantIndex = -1
  let anchorStepStartPartIndex = 0
  let anchorPromptTokens: number | undefined
  for (let i = activeMessages.length - 1; i >= 0; i -= 1) {
    const msg = activeMessages[i]!
    if (!isPostCompactionAssistantStep(msg, activeCheckpoint)) continue
    const request = lastFinishedRequest(msg)
    const reqTokens = request?.tokens ?? msg.info.tokens
    const promptTok = reqTokens.input + reqTokens.cache.read + reqTokens.cache.write
    if (promptTok > 0) {
      anchorAssistantIndex = i
      // A later step may already be streaming without a new prompt measurement.
      const end = request?.index ?? msg.parts.length
      anchorStepStartPartIndex = Math.max(0, msg.parts.findLastIndex((part, index) =>
        index < end && (part.type === "step-start" || part.type === "step-finish"),
      ))
      anchorPromptTokens = promptTok
      break
    }
  }

  const hasAnchor = anchorAssistantIndex >= 0 && anchorPromptTokens !== undefined && anchorPromptTokens > 0
  const isMessagePostAnchor = (msgIndex: number) => hasAnchor && msgIndex > anchorAssistantIndex
  const isAssistantPartPostAnchor = (msgIndex: number, partIndex: number) =>
    hasAnchor && (msgIndex > anchorAssistantIndex || (msgIndex === anchorAssistantIndex && partIndex >= anchorStepStartPartIndex))

  // Leaf accumulators (disjoint partition of the active context window).
  const systemCore = createLeaf()
  const systemUserPreference = createLeaf()
  const systemMemory = createLeaf()
  const systemRuntime = createLeaf()
  const userText = createLeaf()
  const userMedia = createLeaf()
  const assistantText = createLeaf()
  const assistantReasoning = createLeaf()
  const compactionSummary = createLeaf()
  const skillCatalog = createLeaf()
  const skillSchema = createLeaf()
  const toolSchema = createLeaf()
  const subagentSchema = createLeaf()
  const subagentCoordinationOverhead = createLeaf()

  const loadedSkills = new Map<
    string,
    { leaf: LeafAccumulator; calls: number; filesLoaded: number }
  >()
  const activeTools = new Map<
    string,
    { leaf: LeafAccumulator; calls: number; errors: number }
  >()

  const subagentSeeds = options?.subagents ?? []
  const subagentHandoffs = new Map<string, LeafAccumulator>()
  const knownSubagentsByKey = new Map<string, string>()
  const knownSubagentsByAgentID = new Map<string, string[]>()

  for (const seed of subagentSeeds) {
    subagentHandoffs.set(seed.sessionID, createLeaf())
    knownSubagentsByKey.set(seed.sessionID, seed.sessionID)
    for (const alias of seed.aliases ?? []) {
      if (alias.trim()) knownSubagentsByKey.set(alias.trim(), seed.sessionID)
    }
    const list = knownSubagentsByAgentID.get(seed.agentID) ?? []
    if (!list.includes(seed.sessionID)) list.push(seed.sessionID)
    knownSubagentsByAgentID.set(seed.agentID, list)
  }

  // 1. Prefix attribution (System0 + Wire Tools) — always pre-anchor when an anchor exists.
  const activePrefix = options?.activePrefix
  const hasActivePrefix = Boolean(activePrefix)
  let exposedRegularToolCount = 0

  if (activePrefix) {
    const slices = partitionSystem0Slices({
      system0: activePrefix.system0,
      skillStableSection: options?.skillBaseline?.stableSection,
      memoryRange: activePrefix.projectMemoryRange,
    })
    const coreMeasure = textWeightAndChars(slices.coreText)
    const prefMeasure = textWeightAndChars(slices.userPreferenceText)
    const memMeasure = textWeightAndChars(slices.memoryText)
    const skillMeasure = textWeightAndChars(slices.skillText)
    addLeaf(systemCore, coreMeasure.weight, coreMeasure.chars, false)
    addLeaf(systemUserPreference, prefMeasure.weight, prefMeasure.chars, false)
    addLeaf(systemMemory, memMeasure.weight, memMeasure.chars, false)
    addLeaf(skillCatalog, skillMeasure.weight, skillMeasure.chars, false)

    for (const [toolName, toolDef] of Object.entries(activePrefix.tools)) {
      const cached = RequestBudget.cachedToolPayload(toolName, toolDef)
      const kind = classifyContextToolKind(toolName)
      if (kind === "skill") {
        addLeaf(skillSchema, cached.tokensEst, cached.chars, false)
      } else if (kind === "subagent") {
        addLeaf(subagentSchema, cached.tokensEst, cached.chars, false)
      } else {
        exposedRegularToolCount += 1
        addLeaf(toolSchema, cached.tokensEst, cached.chars, false)
      }
    }
  }

  // 2. Active Message & Part attribution.
  let activeUserMessageCount = 0
  let activeUserMediaParts = 0
  let activeAssistantSteps = 0
  let activeCompactionSummaries = 0

  const ensureRegularTool = (toolName: string) => {
    let entry = activeTools.get(toolName)
    if (!entry) {
      entry = { leaf: createLeaf(), calls: 0, errors: 0 }
      activeTools.set(toolName, entry)
    }
    return entry
  }

  // App context and process notifications consume space without invoking a tool.
  const toolText = (part: Message.TextPart) =>
    part.source === "mcp_app" || part.source === "task_tool" ? ensureRegularTool(part.source).leaf : undefined

  for (let msgIndex = 0; msgIndex < activeMessages.length; msgIndex += 1) {
    const msg = activeMessages[msgIndex]!

    if (msg.info.role === "user") {
      const postAnchor = isMessagePostAnchor(msgIndex)
      const wakeup = SessionRuntimeContext.backgroundHandoff(msg.info)
      const isSubagentWake = msg.info.author === "subagent"
      const isProcessWake = msg.info.author === "process"
      const isHostControlAuthor =
        !options?.sessionIsDelegatedChild && HOST_CONTROL_USER_AUTHORS.has(msg.info.author)

      const canonicalWakeupChild = wakeup?.kind === "subagent" ? knownSubagentsByKey.get(wakeup.childSessionID) : undefined

      let hasActualUserContent = false

      for (const part of msg.parts) {
        const rcKind = runtimeContextPartKind(part)
        if (rcKind !== undefined && part.type === "text") {
          const measure = textWeightAndChars(part.text)
          if (rcKind === "skills_catalog") {
            addLeaf(skillCatalog, measure.weight, measure.chars, postAnchor)
          } else {
            addLeaf(systemRuntime, measure.weight, measure.chars, postAnchor)
          }
          continue
        }

        if (part.type === "text") {
          const measure = textWeightAndChars(part.text)
          const context = toolText(part)
          if (context) {
            addLeaf(context, measure.weight, measure.chars, postAnchor)
          } else if (part.kind === "control" || part.source === "system" || isHostControlAuthor) {
            addLeaf(systemRuntime, measure.weight, measure.chars, postAnchor)
          } else if (isSubagentWake) {
            if (canonicalWakeupChild && subagentHandoffs.has(canonicalWakeupChild)) {
              addLeaf(subagentHandoffs.get(canonicalWakeupChild)!, measure.weight, measure.chars, postAnchor)
            } else {
              addLeaf(subagentCoordinationOverhead, measure.weight, measure.chars, postAnchor)
            }
          } else if (isProcessWake) {
            addLeaf(ensureRegularTool("process").leaf, measure.weight, measure.chars, postAnchor)
          } else {
            hasActualUserContent = true
            addLeaf(userText, measure.weight, measure.chars, postAnchor)
          }
          continue
        }

        if (part.type === "file") {
          hasActualUserContent = true
          activeUserMediaParts += 1
          const mediaTokens = RequestBudget.estimateMediaPartTokens(part as unknown as Record<string, unknown>)
          const labelChars = (part.filename ?? part.mime).length
          addLeaf(userMedia, mediaTokens, labelChars, postAnchor)
        }
      }

      if (hasActualUserContent) activeUserMessageCount += 1
      continue
    }

    // Assistant message
    const isSummary = CompactionHandoff.isCheckpoint(msg)
    if (!coveredDiagnostics.has(msg.info.id)) {
      const diagnostics = AssistantDiagnostics.project(msg.info)
      if (diagnostics) {
        const diagText = `<assistant-diagnostics>${JSON.stringify(diagnostics)}</assistant-diagnostics>`
        const measure = textWeightAndChars(diagText)
        addLeaf(systemRuntime, measure.weight, measure.chars, isAssistantPartPostAnchor(msgIndex, 0))
      }
    }

    if (isSummary) {
      activeCompactionSummaries += 1
      const continuationParts = Message.compactionContinuationTextParts(msg.parts)
      const postAnchor = isMessagePostAnchor(msgIndex)
      for (const part of continuationParts) {
        const measure = textWeightAndChars(part.text)
        addLeaf(compactionSummary, measure.weight, measure.chars, postAnchor)
      }
      continue
    }

    activeAssistantSteps += 1
    for (let partIndex = 0; partIndex < msg.parts.length; partIndex += 1) {
      const part = msg.parts[partIndex]!
      const postAnchor = isAssistantPartPostAnchor(msgIndex, partIndex)

      if (part.type === "text") {
        const measure = textWeightAndChars(part.text)
        addLeaf(toolText(part) ?? assistantText, measure.weight, measure.chars, postAnchor)
        continue
      }

      if (part.type === "reasoning") {
        const measure = textWeightAndChars(part.text)
        addLeaf(assistantReasoning, measure.weight, measure.chars, postAnchor)
        continue
      }

      if (part.type === "source-url") {
        const measure = textWeightAndChars(`${part.title ?? ""} ${part.url}`)
        addLeaf(assistantText, measure.weight, measure.chars, postAnchor)
        continue
      }

      if (part.type === "source-document") {
        const measure = textWeightAndChars(`${part.title} ${part.filename ?? ""}`)
        addLeaf(assistantText, measure.weight, measure.chars, postAnchor)
        continue
      }

      if (part.type === "source-file") {
        const measure = textWeightAndChars(`<source-file path=${JSON.stringify(part.path)} />`)
        addLeaf(assistantText, measure.weight, measure.chars, postAnchor)
        continue
      }

      if (part.type === "tool") {
        if (part.metadata?.origin === "mcp-app") continue

        const inputMeasure = jsonValueWeightAndChars(part.state.input ?? {})
        let outputWeight = 0
        let outputChars = 0

        if (part.state.status === "completed") {
          const outMeasure = textWeightAndChars(input.outputText(part, part.state.output))
          outputWeight += outMeasure.weight
          outputChars += outMeasure.chars
          for (const attachment of part.state.attachments ?? []) {
            outputWeight += RequestBudget.estimateMediaPartTokens(attachment as unknown as Record<string, unknown>)
            outputChars += (attachment.filename ?? attachment.mime).length
          }
        } else if (part.state.status === "error") {
          const errText = toolFailureModelText(part, part.state, Message.observedFileChanges(part))
          const errMeasure = textWeightAndChars(errText)
          outputWeight += errMeasure.weight
          outputChars += errMeasure.chars
        }

        const totalPartWeight = inputMeasure.weight + outputWeight
        const totalPartChars = inputMeasure.chars + outputChars
        const isFailed =
          (part.state.status === "error" || part.state.status === "completed") &&
          toolExecutionStatus(part.state, part.tool) === "error"

        const toolCategory = classifyContextToolKind(part.tool)
        if (toolCategory === "skill") {
          const { name: skillName, hasFile } = extractSkillLoadIdentity(part)
          if (skillName) {
            let entry = loadedSkills.get(skillName)
            if (!entry) {
              entry = { leaf: createLeaf(), calls: 0, filesLoaded: 0 }
              loadedSkills.set(skillName, entry)
            }
            entry.calls += 1
            if (hasFile) entry.filesLoaded += 1
            addLeaf(entry.leaf, totalPartWeight, totalPartChars, postAnchor)
          } else {
            addLeaf(skillCatalog, totalPartWeight, totalPartChars, postAnchor)
          }
        } else if (toolCategory === "subagent") {
          const targets = resolveSubagentTargetsForToolPart({
            part,
            knownSubagentsByKey,
            knownSubagentsByAgentID,
            explicitTargets: options?.subagentToolTargets,
          })
          if (targets.length > 0) {
            const splitWeight = totalPartWeight / targets.length
            const baseChars = Math.floor(totalPartChars / targets.length)
            const extraChars = totalPartChars - baseChars * targets.length
            for (let idx = 0; idx < targets.length; idx += 1) {
              const targetID = targets[idx]!
              const leaf = subagentHandoffs.get(targetID)
              if (leaf) {
                addLeaf(leaf, splitWeight, baseChars + (idx < extraChars ? 1 : 0), postAnchor)
              } else {
                addLeaf(
                  subagentCoordinationOverhead,
                  splitWeight,
                  baseChars + (idx < extraChars ? 1 : 0),
                  postAnchor,
                )
              }
            }
          } else {
            addLeaf(subagentCoordinationOverhead, totalPartWeight, totalPartChars, postAnchor)
          }
        } else {
          const bucket = ensureRegularTool(part.tool)
          bucket.calls += 1
          if (isFailed) bucket.errors += 1
          addLeaf(bucket.leaf, totalPartWeight, totalPartChars, postAnchor)
        }
      }
    }
  }

  // 3. Calibration & exact integer apportionment across all atomic leaves.
  const orderedLeaves: LeafAccumulator[] = [
    systemCore,
    systemUserPreference,
    systemMemory,
    systemRuntime,
    userText,
    userMedia,
    assistantText,
    assistantReasoning,
    compactionSummary,
    skillCatalog,
    skillSchema,
    toolSchema,
    subagentSchema,
    subagentCoordinationOverhead,
  ]
  const skillEntries = [...loadedSkills.entries()]
  for (const [, entry] of skillEntries) orderedLeaves.push(entry.leaf)
  const toolEntries = [...activeTools.entries()]
  for (const [, entry] of toolEntries) orderedLeaves.push(entry.leaf)
  const subagentHandoffEntries = [...subagentHandoffs.entries()]
  for (const [, leaf] of subagentHandoffEntries) orderedLeaves.push(leaf)

  let rawWeightTotal = 0
  let preWeightTotal = 0
  let postWeightTotal = 0
  for (const leaf of orderedLeaves) {
    rawWeightTotal += leaf.preWeight + leaf.postWeight
    preWeightTotal += leaf.preWeight
    postWeightTotal += leaf.postWeight
  }
  const rawEstimatedTokens = Math.round(rawWeightTotal)

  const leafTokens = new Map<LeafAccumulator, number>()
  let calibrated = false

  if (hasAnchor && anchorPromptTokens !== undefined && anchorPromptTokens > 0) {
    calibrated = true
    let preTokens: number[]
    if (hasActivePrefix || preWeightTotal >= anchorPromptTokens) {
      preTokens = apportionIntegerTokens(
        anchorPromptTokens,
        orderedLeaves.map((leaf) => leaf.preWeight),
      )
    } else {
      // Legacy session without persisted active_prefix_snapshot: preserve actual
      // message token magnitudes and attribute the unrecorded prefix gap to systemCore.
      const msgTarget = Math.min(anchorPromptTokens, Math.round(preWeightTotal))
      preTokens = apportionIntegerTokens(
        msgTarget,
        orderedLeaves.map((leaf) => leaf.preWeight),
      )
      preTokens[0] = (preTokens[0] ?? 0) + (anchorPromptTokens - msgTarget)
    }

    const postTarget = Math.round(postWeightTotal)
    const postTokens = apportionIntegerTokens(
      postTarget,
      orderedLeaves.map((leaf) => leaf.postWeight),
    )

    for (let i = 0; i < orderedLeaves.length; i += 1) {
      leafTokens.set(orderedLeaves[i]!, (preTokens[i] ?? 0) + (postTokens[i] ?? 0))
    }
  } else {
    const rawTokens = apportionIntegerTokens(
      rawEstimatedTokens,
      orderedLeaves.map((leaf) => leaf.preWeight + leaf.postWeight),
    )
    for (let i = 0; i < orderedLeaves.length; i += 1) {
      leafTokens.set(orderedLeaves[i]!, rawTokens[i] ?? 0)
    }
  }

  const tok = (leaf: LeafAccumulator) => leafTokens.get(leaf) ?? 0

  // 4. Roll up detail structs and top-level categories (exact integer sums by construction).
  const systemCoreTokens = tok(systemCore)
  const systemUserPreferenceTokens = tok(systemUserPreference)
  const systemMemoryTokens = tok(systemMemory)
  const systemRuntimeTokens = tok(systemRuntime)
  const systemTokens = systemCoreTokens + systemUserPreferenceTokens + systemMemoryTokens + systemRuntimeTokens
  const systemChars = systemCore.chars + systemUserPreference.chars + systemMemory.chars + systemRuntime.chars

  const userTextTokens = tok(userText)
  const userMediaTokens = tok(userMedia)
  const userTokens = userTextTokens + userMediaTokens
  const userChars = userText.chars + userMedia.chars

  const assistantTextTokens = tok(assistantText)
  const assistantReasoningTokens = tok(assistantReasoning)
  const assistantTokens = assistantTextTokens + assistantReasoningTokens
  const assistantChars = assistantText.chars + assistantReasoning.chars

  const compactionTokens = tok(compactionSummary)
  const compactionChars = compactionSummary.chars

  const skillCatalogTokens = tok(skillCatalog)
  const skillSchemaTokens = tok(skillSchema)
  let skillLoadedTokens = 0
  let skillLoadedChars = 0
  for (const [, entry] of skillEntries) {
    skillLoadedTokens += tok(entry.leaf)
    skillLoadedChars += entry.leaf.chars
  }
  const skillTokens = skillCatalogTokens + skillSchemaTokens + skillLoadedTokens
  const skillChars = skillCatalog.chars + skillSchema.chars + skillLoadedChars

  const toolSchemaTokens = tok(toolSchema)
  let activeRegularToolCalls = 0
  let activeFailedRegularToolCalls = 0
  let toolCallTokens = 0
  let toolCallChars = 0
  for (const [, entry] of toolEntries) {
    activeRegularToolCalls += entry.calls
    activeFailedRegularToolCalls += entry.errors
    toolCallTokens += tok(entry.leaf)
    toolCallChars += entry.leaf.chars
  }
  const toolTokens = toolSchemaTokens + toolCallTokens
  const toolChars = toolSchema.chars + toolCallChars

  const subagentSchemaTokens = tok(subagentSchema)
  let subagentHandoffTokens = tok(subagentCoordinationOverhead)
  let subagentHandoffChars = subagentCoordinationOverhead.chars
  for (const [, leaf] of subagentHandoffEntries) {
    subagentHandoffTokens += tok(leaf)
    subagentHandoffChars += leaf.chars
  }
  const subagentTokens = subagentSchemaTokens + subagentHandoffTokens
  const subagentChars = subagentSchema.chars + subagentHandoffChars

  const totalTokens =
    systemTokens +
    userTokens +
    assistantTokens +
    compactionTokens +
    skillTokens +
    toolTokens +
    subagentTokens

  const pctOfTotal = (value: number) => (totalTokens > 0 ? round1((value / totalTokens) * 100) : 0)

  const mountedSkills = options?.skillBaseline
    ? SessionRuntimeContext.visibleContext(activeMessages, options.skillBaseline).skills.length
    : 0

  const skillsBreakdown: LoadedSkillContextBreakdown[] = skillEntries
    .map(([name, entry]) => {
      const itemTokens = tok(entry.leaf)
      return {
        name,
        calls: entry.calls,
        filesLoaded: entry.filesLoaded,
        tokens: itemTokens,
        chars: entry.leaf.chars,
        sharePct: skillTokens > 0 ? round1((itemTokens / skillTokens) * 100) : 0,
      }
    })
    .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || a.name.localeCompare(b.name))

  const toolsBreakdown: ActiveToolContextBreakdown[] = toolEntries
    .map(([tool, entry]) => {
      const itemTokens = tok(entry.leaf)
      return {
        tool,
        calls: entry.calls,
        errors: entry.errors,
        tokens: itemTokens,
        chars: entry.leaf.chars,
        sharePct: toolTokens > 0 ? round1((itemTokens / toolTokens) * 100) : 0,
      }
    })
    .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || a.tool.localeCompare(b.tool))
    .slice(0, MAX_ACTIVE_TOOLS_REPORTED)

  let runningSubagents = 0
  let ownContextPeakTokens = 0
  let ownTotalTokens = 0
  const subagentsBreakdown: SubagentContextBreakdown[] = subagentSeeds.map((seed) => {
    if (seed.status === "running") runningSubagents += 1
    if (seed.ownContextTokens > ownContextPeakTokens) ownContextPeakTokens = seed.ownContextTokens
    ownTotalTokens += seed.totalTokens
    const handoffLeaf = subagentHandoffs.get(seed.sessionID)
    return {
      sessionID: seed.sessionID,
      agentID: seed.agentID,
      kind: seed.kind,
      title: cleanSubagentDisplayTitle(seed.title, seed.agentID),
      status: seed.status,
      model: seed.model,
      steps: seed.steps,
      parentContextTokens: handoffLeaf ? tok(handoffLeaf) : 0,
      parentContextChars: handoffLeaf ? handoffLeaf.chars : 0,
      ownContextTokens: seed.ownContextTokens,
      totalPromptTokens: seed.totalPromptTokens,
      outputTokens: seed.outputTokens,
      totalTokens: seed.totalTokens,
      cacheReadTokens: seed.cacheReadTokens,
      cacheHitRatePct: seed.cacheHitRatePct,
    }
  })

  const includeCompactionCategory =
    compactionTokens > 0 || activeCompactionSummaries > 0 || input.allMessagesCompactionCount > 0

  const categories: ContextCategoryBreakdown[] = [
    {
      key: "system",
      tokens: systemTokens,
      chars: systemChars,
      sharePct: pctOfTotal(systemTokens),
      itemCount:
        (systemCoreTokens > 0 ? 1 : 0) +
        (systemUserPreferenceTokens > 0 ? 1 : 0) +
        (systemMemoryTokens > 0 ? 1 : 0) +
        (systemRuntimeTokens > 0 ? 1 : 0),
    },
    {
      key: "user",
      tokens: userTokens,
      chars: userChars,
      sharePct: pctOfTotal(userTokens),
      itemCount: activeUserMessageCount,
    },
    {
      key: "assistant",
      tokens: assistantTokens,
      chars: assistantChars,
      sharePct: pctOfTotal(assistantTokens),
      itemCount: activeAssistantSteps,
    },
    ...(includeCompactionCategory
      ? [
          {
            key: "compaction" as const,
            tokens: compactionTokens,
            chars: compactionChars,
            sharePct: pctOfTotal(compactionTokens),
            itemCount: Math.max(activeCompactionSummaries, input.allMessagesCompactionCount),
          },
        ]
      : []),
    {
      key: "skill",
      tokens: skillTokens,
      chars: skillChars,
      sharePct: pctOfTotal(skillTokens),
      itemCount: skillEntries.length,
    },
    {
      key: "tool",
      tokens: toolTokens,
      chars: toolChars,
      sharePct: pctOfTotal(toolTokens),
      itemCount: activeRegularToolCalls,
    },
    {
      key: "subagent",
      tokens: subagentTokens,
      chars: subagentChars,
      sharePct: pctOfTotal(subagentTokens),
      itemCount: subagentsBreakdown.length,
    },
  ]

  const contextLimitTokens =
    options?.modelLimits?.contextLimitTokens && options.modelLimits.contextLimitTokens > 0
      ? options.modelLimits.contextLimitTokens
      : null
  const usableLimitTokens =
    options?.modelLimits?.usableLimitTokens && options.modelLimits.usableLimitTokens > 0
      ? options.modelLimits.usableLimitTokens
      : null

  return {
    totalTokens,
    rawEstimatedTokens,
    calibrated,
    hasActivePrefix,
    contextLimitTokens,
    usableLimitTokens,
    categories,
    systemDetail: {
      coreTokens: systemCoreTokens,
      userPreferenceTokens: systemUserPreferenceTokens,
      memoryTokens: systemMemoryTokens,
      runtimeTokens: systemRuntimeTokens,
    },
    userDetail: {
      activeMessages: activeUserMessageCount,
      textTokens: userTextTokens,
      mediaTokens: userMediaTokens,
      mediaParts: activeUserMediaParts,
    },
    assistantDetail: {
      activeSteps: activeAssistantSteps,
      textTokens: assistantTextTokens,
      reasoningTokens: assistantReasoningTokens,
    },
    skillDetail: {
      mountedSkills,
      loadedSkillsCount: skillEntries.length,
      catalogTokens: skillCatalogTokens,
      schemaTokens: skillSchemaTokens,
      loadedTokens: skillLoadedTokens,
      skills: skillsBreakdown,
    },
    toolDetail: {
      exposedTools: exposedRegularToolCount,
      activeToolCalls: activeRegularToolCalls,
      failedToolCalls: activeFailedRegularToolCalls,
      schemaTokens: toolSchemaTokens,
      callTokens: toolCallTokens,
      tools: toolsBreakdown,
    },
    subagentDetail: {
      totalSubagents: subagentsBreakdown.length,
      runningSubagents,
      schemaTokens: subagentSchemaTokens,
      handoffTokens: subagentHandoffTokens,
      ownContextPeakTokens,
      ownTotalTokens,
      subagents: subagentsBreakdown,
    },
  }
}

export function analyzeMessages(
  sessionID: string,
  messages: readonly Message.WithParts[],
  compositionOptions?: ContextCompositionAnalysisInput,
): SessionContextDiagnosticsReport {
  let userMessages = 0
  let assistantMessages = 0
  let compactionCount = 0

  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let cacheRead = 0
  let cacheWrite = 0

  let userTextChars = 0
  let assistantTextChars = 0
  let toolInputChars = 0
  let toolOutputChars = 0
  let totalToolCalls = 0
  let failedToolCalls = 0

  let latestStep: SessionContextDiagnosticsReport["latestStep"]
  const measuredStepThroughputs: Array<
    ResolvedStepThroughput & { messageID: string; providerID: string; modelID: string }
  > = []
  let multiTurnSteps = 0
  let stalledCacheSteps = 0
  let previousAgent: string | undefined
  const byTool = new Map<string, { calls: number; errors: number; outputChars: number }>()

  // Receipt sizes are original code-point counts. Both views measure the
  // replayed text in the same UTF-16 units as other message bodies.
  const pruned = new WeakMap<Message.ToolPart, string>()
  function outputText(part: Message.ToolPart, text: string) {
    const receipt = part.contextPruning
    if (!receipt) return text
    const prior = pruned.get(part)
    if (prior !== undefined) return prior
    const { output } = ToolContextPruning.project({ type: "text", value: text }, receipt.policy, receipt.version)
    const projected = ToolContextPruning.textBlocks(output).join("")
    pruned.set(part, projected)
    return projected
  }

  function recordStep(info: Message.Assistant, singleReq: Message.Assistant["tokens"]) {
    const stepCache = computeCacheHitRatePct(singleReq.input, singleReq.cache.read, singleReq.cache.write)
    // Summaries and missing usage break continuity even when the route stays the same.
    const measured = !info.summary && stepCache.totalPromptTokens > 0
    if (
      measured && latestStep && previousAgent && previousAgent === info.agent &&
      latestStep.providerID === info.providerID && latestStep.modelID === info.modelID
    ) {
      multiTurnSteps++
      if (
        stepCache.totalPromptTokens > latestStep.totalPromptTokens &&
        singleReq.cache.read <= latestStep.cacheRead &&
        stepCache.cacheHitRatePct < 50
      ) stalledCacheSteps++
    }
    previousAgent = measured ? info.agent : undefined
    latestStep = {
      messageID: info.id,
      providerID: info.providerID,
      modelID: info.modelID,
      finish: info.finish ?? null,
      totalPromptTokens: stepCache.totalPromptTokens,
      cacheRead: singleReq.cache.read,
      cacheHitRatePct: stepCache.cacheHitRatePct,
    }
  }

  for (const msg of messages) {
    if (msg.info.role === "user") {
      userMessages += 1
      for (const part of msg.parts) {
        if (part.type === "text") userTextChars += part.text.length
      }
      continue
    }

    assistantMessages += 1
    if (CompactionHandoff.isCheckpoint(msg)) compactionCount += 1

    const t = msg.info.tokens
    inputTokens += t.input
    outputTokens += t.output
    reasoningTokens += t.reasoning
    cacheRead += t.cache.read
    cacheWrite += t.cache.write

    // A retained assistant accumulates billing totals but each finish records one request.
    let hasStep = false
    for (const part of msg.parts) {
      if (part.type === "step-finish") {
        recordStep(msg.info, part.tokens)
        if (!msg.info.summary) {
          const resolved = resolveStepThroughput(part.tokens, part.timing)
          if (resolved) {
            measuredStepThroughputs.push({
              ...resolved,
              messageID: msg.info.id,
              providerID: msg.info.providerID,
              modelID: msg.info.modelID,
            })
          }
        }
        hasStep = true
      } else if (part.type === "text") {
        assistantTextChars += part.text.length
      } else if (part.type === "tool") {
        totalToolCalls += 1
        toolInputChars += RequestBudget.estimateJsonValueChars(part.state.input ?? {})
        const stats = byTool.get(part.tool) ?? { calls: 0, errors: 0, outputChars: 0 }
        stats.calls += 1
        if (part.state.status === "completed") {
          const chars = outputText(part, part.state.output).length
          toolOutputChars += chars
          stats.outputChars += chars
        }
        if (
          (part.state.status === "error" || part.state.status === "completed") &&
          toolExecutionStatus(part.state, part.tool) === "error"
        ) {
          failedToolCalls += 1
          stats.errors += 1
        }
        byTool.set(part.tool, stats)
      }
    }
    if (!hasStep) recordStep(msg.info, t)
  }

  const aggCache = computeCacheHitRatePct(inputTokens, cacheRead, cacheWrite)
  const uncachedInputTokens = inputTokens + cacheWrite
  const cacheHealthStatus: SessionContextDiagnosticsReport["cacheHealth"]["status"] =
    multiTurnSteps === 0
      ? "insufficient_data"
      : aggCache.cacheHitRatePct >= 75 && stalledCacheSteps === 0
        ? "healthy"
        : aggCache.cacheHitRatePct >= 25
          ? "degraded"
          : "cold"
  const topToolsByOutputChars: ToolOutputBreakdown[] = [...byTool.entries()]
    .map(([tool, stats]) => ({
      tool,
      calls: stats.calls,
      errors: stats.errors,
      outputChars: stats.outputChars,
      sharePct: toolOutputChars > 0 ? round1((stats.outputChars / toolOutputChars) * 100) : 0,
    }))
    .sort((a, b) => b.outputChars - a.outputChars || b.calls - a.calls || a.tool.localeCompare(b.tool))
    .slice(0, 10)

  const composition = buildContextComposition({
    allMessagesCompactionCount: compactionCount,
    outputText,
    options: compositionOptions,
    fallbackMessages: messages,
  })

  const throughput = summarizeStepThroughputs(measuredStepThroughputs) ?? undefined

  return {
    sessionID,
    messageCount: messages.length,
    userMessages,
    assistantMessages,
    compactionCount,
    tokens: {
      input: inputTokens,
      output: outputTokens,
      reasoning: reasoningTokens,
      cacheRead,
      cacheWrite,
      totalPromptTokens: aggCache.totalPromptTokens,
      cacheHitRatePct: aggCache.cacheHitRatePct,
    },
    ...(latestStep ? { latestStep } : {}),
    ...(throughput ? { throughput } : {}),
    payloadChars: {
      userTextChars,
      assistantTextChars,
      toolInputChars,
      toolOutputChars,
      totalToolCalls,
      failedToolCalls,
    },
    cacheHealth: {
      status: cacheHealthStatus,
      multiTurnSteps,
      stalledCacheSteps,
      uncachedInputTokens,
    },
    topToolsByOutputChars,
    composition,
  }
}

// ── Durable Database Resolution for `inspect(sessionID)` ──

interface ChildSessionUsageSummary {
  steps: number
  ownContextTokens: number
  totalPromptTokens: number
  outputTokens: number
  totalTokens: number
  cacheReadTokens: number
  cacheHitRatePct: number | null
  model: string
  agent: string
  hasIncompleteAssistant: boolean
  hasAssistantError: boolean
}

function batchSummarizeChildSessionUsage(
  sessionIDs: readonly string[],
  reportOwners?: Map<string, string | undefined>,
): Map<string, ChildSessionUsageSummary> {
  const summaries = new Map<string, ChildSessionUsageSummary>()
  if (sessionIDs.length === 0) return summaries

  const uniqueIDs = [...new Set(sessionIDs)]
  const latestRequest = new Map<string, string>()

  Database.readSnapshot((db) => {
    for (let offset = 0; offset < uniqueIDs.length; offset += SQL_IN_CHUNK_SIZE) {
      const chunk = uniqueIDs.slice(offset, offset + SQL_IN_CHUNK_SIZE)
      const rows = db
        .select({
          id: MessageTable.id,
          sessionID: MessageTable.session_id,
          usage: sql`json_extract(${MessageTable.data}, '$.summary', '$.agent', '$.providerID', '$.modelID',
            '$.time.completed', '$.finish', '$.tokens')`.mapWith((raw: string) => {
            const [summary, agent, providerID, modelID, completed, finish, tokens]: unknown[] = JSON.parse(raw)
            return { summary, agent, providerID, modelID, completed, finish, tokens }
          }),
          errorType: sql<string | null>`json_type(${MessageTable.data}, '$.error')`,
          marker: sql<number>`exists (select 1 from ${PartTable} where ${PartTable.message_id} = ${MessageTable.id}
            and json_extract(${PartTable.data}, '$.type') = 'compaction')`,
          structuredType: sql<string | null>`json_type(${MessageTable.data}, '$.structured')`,
        })
        .from(MessageTable)
        .where(and(inArray(MessageTable.session_id, chunk), localAssistantSql()))
        .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
        .all()

      for (const row of rows) {
        if (reportOwners?.has(row.id)) reportOwners.set(row.id, row.sessionID)
        const data = row.usage
        let acc = summaries.get(row.sessionID)
        if (!acc) {
          acc = {
            steps: 0,
            ownContextTokens: 0,
            totalPromptTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            cacheReadTokens: 0,
            cacheHitRatePct: null,
            model: "",
            agent: "",
            hasIncompleteAssistant: false,
            hasAssistantError: false,
          }
          summaries.set(row.sessionID, acc)
        }

        const isSummary = data.summary === true
        if (!isSummary) {
          acc.steps += 1
          const msgAgent = nonEmptyTrimmed(data.agent)
          if (msgAgent) acc.agent = msgAgent
        }

        const providerID = nonEmptyTrimmed(data.providerID)
        const modelID = nonEmptyTrimmed(data.modelID)
        if (providerID && modelID) acc.model = `${providerID}/${modelID}`
        else if (modelID) acc.model = modelID

        acc.hasIncompleteAssistant = data.completed === null
        acc.hasAssistantError = row.errorType !== null && row.errorType !== "null"

        const tok = asRecord(data.tokens)
        const cache = asRecord(tok?.cache)
        const inp = Number(tok?.input ?? 0) || 0
        const out = Number(tok?.output ?? 0) || 0
        const reas = Number(tok?.reasoning ?? 0) || 0
        const cRead = Number(cache?.read ?? 0) || 0
        const cWrite = Number(cache?.write ?? 0) || 0
        const promptSum = inp + cRead + cWrite
        const msgTotal = Number(tok?.total ?? 0) || promptSum + out + reas

        acc.totalPromptTokens += promptSum
        acc.outputTokens += out
        acc.totalTokens += msgTotal
        acc.cacheReadTokens += cRead

        if (isSummary) {
          // A completed checkpoint replaces the old window even if its provider omitted usage.
          // The checkpoint contract needs presence only, including an explicit JSON null.
          if (row.marker && data.completed !== null && CompactionHandoff.isValidSummaryMessage({
            role: "assistant", summary: isSummary, finish: data.finish,
            error: acc.hasAssistantError, structured: row.structuredType ?? undefined,
          })) {
            latestRequest.delete(row.sessionID)
            acc.ownContextTokens = out
          }
        } else if (promptSum > 0) {
          latestRequest.set(row.sessionID, row.id)
          acc.ownContextTokens = promptSum + out
        }
      }
    }

    // Batch-read only `step-finish` parts for the single latest non-summary assistant message per child session.
    const latestMessageIDs = [...latestRequest.values()]
    const lastStepWindow = new Map<string, number>()
    for (let offset = 0; offset < latestMessageIDs.length; offset += SQL_IN_CHUNK_SIZE) {
      const chunk = latestMessageIDs.slice(offset, offset + SQL_IN_CHUNK_SIZE)
      const partRows = db
        .select({
          messageID: PartTable.message_id,
          tokens: sql`json_extract(${PartTable.data}, '$.tokens')`.mapWith((raw: string) => asRecord(JSON.parse(raw))),
        })
        .from(PartTable)
        .where(
          and(
            inArray(PartTable.message_id, chunk),
            sql`json_extract(${PartTable.data}, '$.type') = 'step-finish'`,
          ),
        )
        .orderBy(asc(PartTable.time_created), asc(PartTable.id))
        .all()

      for (const partRow of partRows) {
        const tok = partRow.tokens
        const cache = asRecord(tok?.cache)
        const pPrompt =
          (Number(tok?.input ?? 0) || 0) +
          (Number(cache?.read ?? 0) || 0) +
          (Number(cache?.write ?? 0) || 0)
        const pOut = Number(tok?.output ?? 0) || 0
        if (pPrompt > 0) lastStepWindow.set(partRow.messageID, pPrompt + pOut)
      }
    }

    for (const [sid, acc] of summaries) {
      acc.cacheHitRatePct =
        acc.totalPromptTokens > 0 ? round1((acc.cacheReadTokens / acc.totalPromptTokens) * 100) : null

      const messageID = latestRequest.get(sid)
      const measured = messageID && lastStepWindow.get(messageID)
      if (measured) acc.ownContextTokens = measured
    }
  })

  return summaries
}

// An unfinished assistant is recovery evidence. It proves neither liveness nor completion.
function inactiveUsageStatus(
  usage: Pick<ChildSessionUsageSummary, "steps" | "hasAssistantError" | "hasIncompleteAssistant"> | undefined,
): SubagentContextStatus {
  if (usage?.hasAssistantError) return "error"
  return usage && usage.steps > 0 && !usage.hasIncompleteAssistant ? "completed" : "idle"
}

function mapLedgerStatusToSubagentStatus(
  row: ConversationAgentSessionLedgerRow,
  usage: ChildSessionUsageSummary | undefined,
  managedStatus?: ManagedSubagentRunStatus,
): SubagentContextStatus {
  if (managedStatus === "running" || SessionStatus.isActive(row.sessionID)) return "running"
  if (managedStatus === "error") return "error"
  // Historical streaming and retry events survive the release of their owner.
  const status = row.latestStatus
  if (status?.type === "terminal") {
    if (status.reason === "error" || status.reason === "aborted") return "error"
    if (status.reason === "completed" || status.reason === "coordinated") return "completed"
  }
  return managedStatus === "completed" ? "completed" : inactiveUsageStatus(usage)
}

function resolveSubagentsForSession(session: Session.Info, activeMessages: readonly Message.WithParts[]): {
  seeds: SubagentContextSeed[]
  toolTargets: Map<string, readonly string[]>
} {
  const toolTargets = new Map<string, string[]>()
  const taskID = taskIDForSession(session.id)

  // Mode 1: Expert Squad Task (`orchestrator` or `root` session).
  if (taskID && (session.kind === "orchestrator" || session.kind === "root")) {
    const ledgerRows = listTaskConversationAgentSessions(taskID).filter((row) => {
      if (row.sessionID === session.id) return false
      if (row.stage === "root" || row.stage === "system") return false
      if (session.kind === "orchestrator" && row.stage === "orchestrator") return false
      return true
    })

    for (const { payload } of listDispatchLineage(taskID)) {
      if (payload.orchestrator_session_id !== session.id) continue
      const members = toolTargets.get(payload.tool_part_id)
      if (members) members.push(payload.child_session_id)
      else toolTargets.set(payload.tool_part_id, [payload.child_session_id])
    }

    // All evidence modes select the same final message IDs, even when the output
    // contains only an excerpt. Resolve just those IDs in the existing usage read.
    const reads = new Map<string, string[]>()
    const reportOwners = new Map<string, string | undefined>()
    for (const message of activeMessages) {
      if (message.info.role !== "assistant") continue
      for (const part of message.parts) {
        if (part.type !== "tool" || part.tool !== "read_agent_message" || part.state.status !== "completed") continue
        const ids: string[] = []
        const sources = asRecord(part.state.input)?.sources
        if (Array.isArray(sources)) {
          for (const source of sources) {
            if (source?.kind !== "dispatch_result" || typeof source.message_id !== "string") continue
            ids.push(source.message_id)
            reportOwners.set(source.message_id, undefined)
          }
        }
        reads.set(part.id, ids)
      }
    }
    const usageMap = batchSummarizeChildSessionUsage(ledgerRows.map((row) => row.sessionID), reportOwners)
    for (const [partID, ids] of reads) {
      toolTargets.set(partID, ids.map(id => reportOwners.get(id)).filter((id): id is string => id !== undefined))
    }
    const seeds: SubagentContextSeed[] = ledgerRows.map((row) => {
      const usage = usageMap.get(row.sessionID)
      const agentID = row.agentID || row.stage
      return {
        sessionID: row.sessionID,
        agentID,
        kind: row.stage,
        title: row.title || agentID,
        status: mapLedgerStatusToSubagentStatus(row, usage),
        model: usage?.model ?? "",
        steps: usage?.steps ?? 0,
        ownContextTokens: usage?.ownContextTokens ?? 0,
        totalPromptTokens: usage?.totalPromptTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        totalTokens: usage?.totalTokens ?? 0,
        cacheReadTokens: usage?.cacheReadTokens ?? 0,
        cacheHitRatePct: usage?.cacheHitRatePct ?? null,
      }
    })
    return { seeds, toolTargets }
  }

  // Mode 2: Mission session (`kind === "mission"`): aggregate child Tasks + any direct child sessions.
  if (session.kind === "mission") {
    const missionMeta = asRecord(session.metadata?.mission)
    const missionID = nonEmptyTrimmed(missionMeta?.id)
    const seeds: SubagentContextSeed[] = []
    if (missionID) {
      const missionTasks = [...listMissionTasks({
        projectID: session.projectID,
        missionID,
        sessionID: session.id,
      })].reverse()

      const sessionIDsByTask = new Map<string, string[]>()
      const allTaskSessionIDs: string[] = []
      for (const task of missionTasks) {
        const sids = sessionIDsForTask(task.id)
        sessionIDsByTask.set(task.id, sids)
        allTaskSessionIDs.push(...sids)
      }
      const usageMap = batchSummarizeChildSessionUsage(allTaskSessionIDs)

      for (const task of missionTasks) {
        const sids = sessionIDsByTask.get(task.id) ?? []
        let steps = 0
        let ownContextPeak = 0
        let totalPromptTokens = 0
        let outputTokens = 0
        let totalTokens = 0
        let cacheReadTokens = 0
        let model = ""
        let hasIncompleteAssistant = false
        let hasAssistantError = false
        for (const sid of sids) {
          const u = usageMap.get(sid)
          if (!u) continue
          steps += u.steps
          if (u.ownContextTokens > ownContextPeak) ownContextPeak = u.ownContextTokens
          totalPromptTokens += u.totalPromptTokens
          outputTokens += u.outputTokens
          totalTokens += u.totalTokens
          cacheReadTokens += u.cacheReadTokens
          if (u.model) model = u.model
          if (u.hasIncompleteAssistant) hasIncompleteAssistant = true
          if (u.hasAssistantError) hasAssistantError = true
        }
        const status = task.activity_status === "running"
          ? "running"
          : inactiveUsageStatus({ steps, hasAssistantError, hasIncompleteAssistant })
        const key = `task:${task.id}`
        seeds.push({
          sessionID: key,
          agentID: "task",
          kind: "task",
          title: task.title || task.id,
          status,
          model,
          steps,
          ownContextTokens: ownContextPeak,
          totalPromptTokens,
          outputTokens,
          totalTokens,
          cacheReadTokens,
          cacheHitRatePct:
            totalPromptTokens > 0 ? round1((cacheReadTokens / totalPromptTokens) * 100) : null,
          aliases: [task.id, ...(task.session_id ? [task.session_id] : [])],
        })
      }
    }
    return { seeds, toolTargets }
  }

  // Mode 3: Standalone conversation (`coding` / `chat` / `work`) or worker with child subagents.
  const treeRows = listConversationAgentSessionsForSessionTree({
    sessionID: session.id,
    projectID: session.projectID,
  }).filter(
    (row) =>
      row.sessionID !== session.id &&
      row.stage !== "root" &&
      row.stage !== "system" &&
      !sideChatIdentity(row.metadata),
  )

  const managedBySession = new Map(
    SubagentRuntime.listManagedRuns(session.id).map((run) => [run.sessionID, run]),
  )
  const usageMap = batchSummarizeChildSessionUsage(treeRows.map((row) => row.sessionID))

  const seeds: SubagentContextSeed[] = treeRows.map((row) => {
    const usage = usageMap.get(row.sessionID)
    const managed = managedBySession.get(row.sessionID)
    const delegation = asRecord(row.metadata?.delegation)
    const profileID = nonEmptyTrimmed(delegation?.profileID)
    const readOnly = delegation?.readOnly === true || managed?.readOnly === true
    const resolvedAssistantAgent =
      (row.agentID && row.agentID !== "assistant" ? row.agentID : "") ||
      usage?.agent ||
      nonEmptyTrimmed(delegation?.parentAgent) ||
      managed?.agent ||
      row.agentID ||
      "subagent"
    const roleLabel =
      row.stage !== "assistant"
        ? row.agentID || row.stage
        : readOnly || profileID === "delegated-read-only"
          ? `${resolvedAssistantAgent} (read-only)`
          : resolvedAssistantAgent
    const fallbackModel = managed ? `${managed.model.providerID}/${managed.model.modelID}` : ""
    return {
      sessionID: row.sessionID,
      agentID: roleLabel,
      kind: row.stage,
      title: row.title || managed?.title || roleLabel,
      status: mapLedgerStatusToSubagentStatus(row, usage, managed?.status),
      model: usage?.model || fallbackModel,
      steps: usage?.steps ?? 0,
      ownContextTokens: usage?.ownContextTokens ?? 0,
      totalPromptTokens: usage?.totalPromptTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      totalTokens: usage?.totalTokens ?? 0,
      cacheReadTokens: usage?.cacheReadTokens ?? 0,
      cacheHitRatePct: usage?.cacheHitRatePct ?? null,
    }
  })

  return { seeds, toolTargets }
}

async function resolveModelLimitsForSession(input: {
  sessionID: string
  activePrefix?: SystemPrompt.ActivePrefixSnapshot
  messages: readonly Message.WithParts[]
}): Promise<{ contextLimitTokens: number | null; usableLimitTokens: number | null }> {
  if (!ProjectInstanceContext.tryUse()) {
    return { contextLimitTokens: null, usableLimitTokens: null }
  }
  let providerID = input.activePrefix?.providerID ?? ""
  let modelID = input.activePrefix?.modelID ?? ""
  if (!providerID || !modelID) {
    for (let i = input.messages.length - 1; i >= 0; i -= 1) {
      const info = input.messages[i]!.info
      if (info.role === "assistant" && info.summary !== true && info.providerID && info.modelID) {
        providerID = info.providerID
        modelID = info.modelID
        break
      }
      if (info.role === "user" && info.model.providerID && info.model.modelID) {
        providerID = info.model.providerID
        modelID = info.model.modelID
        break
      }
    }
  }
  if (!providerID || !modelID) {
    return { contextLimitTokens: null, usableLimitTokens: null }
  }
  try {
    const config = await EffectiveConfig.effective({ sessionID: input.sessionID })
    const model = await Provider.getModel(providerID, modelID, { config })
    const rawLimit =
      model.limit.context > 0
        ? model.limit.context
        : model.limit.input && model.limit.input > 0
          ? model.limit.input
          : null
    const usable = ContextBudget.usable({ config, model })
    return {
      contextLimitTokens: rawLimit,
      usableLimitTokens: rawLimit !== null || config.compaction?.max_context_tokens !== undefined ? usable : null,
    }
  } catch {
    return { contextLimitTokens: null, usableLimitTokens: null }
  }
}

export async function inspect(sessionID: string): Promise<SessionContextDiagnosticsReport> {
  const allMessages = await Session.messages({ sessionID })
  const activeMessages = await Message.filterCompacted(allMessages.toReversed())

  const session = await Session.get(sessionID).catch(() => undefined)
  const activePrefix = SystemPrompt.activePrefix(sessionID)
  const agent = activeMessages.findLast(({ info }) => info.role === "assistant" && !info.summary)?.info.agent
  const toolID = agent === "mission" ? "mission_skill" : "skill"
  const baseline = agent && SessionRuntimeContext.loadSkillSurfaceBaseline(sessionID, agent, toolID)
  const { seeds: subagents, toolTargets: subagentToolTargets } = session
    ? resolveSubagentsForSession(session, activeMessages)
    : { seeds: [], toolTargets: new Map<string, readonly string[]>() }
  const modelLimits = await resolveModelLimitsForSession({
    sessionID,
    activePrefix,
    messages: activeMessages.length > 0 ? activeMessages : allMessages,
  })
  const sessionIsDelegatedChild = Boolean(
    session && session.parentID && session.kind !== "orchestrator" && session.kind !== "mission",
  )

  return analyzeMessages(sessionID, allMessages, {
    activeMessages,
    activePrefix,
    skillBaseline: baseline ? { ...baseline, toolID } : undefined,
    modelLimits,
    sessionIsDelegatedChild,
    subagents,
    subagentToolTargets,
  })
}

export function formatReport(report: SessionContextDiagnosticsReport): string {
  const hitRate = (usage: { totalPromptTokens: number; cacheHitRatePct: number }) =>
    usage.totalPromptTokens > 0 ? `${usage.cacheHitRatePct}%` : "unavailable"
  const comp = report.composition
  const limitLabel = comp.contextLimitTokens ? ` / ${comp.contextLimitTokens.toLocaleString()}` : ""
  const lines = [
    `Session Context Diagnostics: ${report.sessionID}`,
    `Messages: ${report.messageCount} (user=${report.userMessages}, assistant=${report.assistantMessages}, compactions=${report.compactionCount})`,
    `Active context: ~${comp.totalTokens.toLocaleString()}${limitLabel} tokens (${comp.calibrated ? "calibrated" : "estimated"})`,
    `Tokens: prompt=${report.tokens.totalPromptTokens.toLocaleString()} (input=${report.tokens.input.toLocaleString()}, cache_read=${report.tokens.cacheRead.toLocaleString()}, cache_write=${report.tokens.cacheWrite.toLocaleString()}, hit_rate=${hitRate(report.tokens)}) | output=${report.tokens.output.toLocaleString()} | reasoning=${report.tokens.reasoning.toLocaleString()}`,
    `Payload chars: user=${report.payloadChars.userTextChars.toLocaleString()}, assistant=${report.payloadChars.assistantTextChars.toLocaleString()}, tool_in=${report.payloadChars.toolInputChars.toLocaleString()}, tool_out=${report.payloadChars.toolOutputChars.toLocaleString()} (calls=${report.payloadChars.totalToolCalls}, errors=${report.payloadChars.failedToolCalls})`,
    `Cache health: status=${report.cacheHealth.status} (multi_turn_steps=${report.cacheHealth.multiTurnSteps}, stalled=${report.cacheHealth.stalledCacheSteps}, uncached_input=${report.cacheHealth.uncachedInputTokens.toLocaleString()})`,
  ]
  if (report.latestStep) {
    lines.push(
      `Latest step: ${report.latestStep.messageID} (${report.latestStep.providerID}/${report.latestStep.modelID}, finish=${report.latestStep.finish ?? "open"}, prompt=${report.latestStep.totalPromptTokens.toLocaleString()}, hit_rate=${hitRate(report.latestStep)})`,
    )
  }
  if (report.throughput) {
    const latest = report.throughput.latest
    const ttft = latest.firstTokenMs !== null ? `, ttft=${Math.round(latest.firstTokenMs)}ms` : ""
    const avg =
      report.throughput.measuredSteps > 1
        ? ` | avg=${report.throughput.averageTokensPerSec} tok/s (${report.throughput.measuredSteps} steps)`
        : ""
    lines.push(
      `Throughput: latest=${latest.tokensPerSec} tok/s (${latest.outputTokens.toLocaleString()} tok / ${Math.round(latest.generationMs)}ms, basis=${latest.basis}${ttft})${avg}`,
    )
  }
  if (comp.categories.length > 0) {
    lines.push("Active context composition:")
    for (const cat of comp.categories) {
      if (cat.key === "system") {
        lines.push(
          `  - system: ~${cat.tokens.toLocaleString()} tokens (${cat.sharePct}%), core=~${comp.systemDetail.coreTokens.toLocaleString()}, personal_preferences=~${comp.systemDetail.userPreferenceTokens.toLocaleString()}, project_memory=~${comp.systemDetail.memoryTokens.toLocaleString()}, runtime=~${comp.systemDetail.runtimeTokens.toLocaleString()}`,
        )
      } else {
        lines.push(`  - ${cat.key}: ~${cat.tokens.toLocaleString()} tokens (${cat.sharePct}%), items=${cat.itemCount}`)
      }
    }
  }
  if (comp.skillDetail.skills.length > 0) {
    lines.push("Loaded skills in active context:")
    for (const sk of comp.skillDetail.skills) {
      lines.push(`  - ${sk.name}: ~${sk.tokens.toLocaleString()} tokens (${sk.sharePct}%), calls=${sk.calls}`)
    }
  }
  if (comp.subagentDetail.subagents.length > 0) {
    lines.push("Subagents:")
    for (const sa of comp.subagentDetail.subagents) {
      lines.push(
        `  - ${sa.agentID} [${sa.title}] (${sa.status}): handoff=~${sa.parentContextTokens.toLocaleString()} tok, own_context=~${sa.ownContextTokens.toLocaleString()} tok, total=${sa.totalTokens.toLocaleString()} tok, steps=${sa.steps}`,
      )
    }
  }
  if (report.topToolsByOutputChars.length > 0) {
    lines.push("Top tools by output volume:")
    for (const item of report.topToolsByOutputChars) {
      lines.push(
        `  - ${item.tool}: ${item.outputChars.toLocaleString()} chars (${item.sharePct}%), calls=${item.calls}, errors=${item.errors}`,
      )
    }
  }
  return lines.join("\n")
}

export const SessionContextDiagnostics = {
  ReportSchema: SessionContextDiagnosticsReportSchema,
  CompositionSchema: SessionContextCompositionSchema,
  analyzeMessages,
  apportionIntegerTokens,
  classifyContextToolKind,
  inspect,
  formatReport,
}
