import z from "zod"
import {
  RUNTIME_CONTEXT_METADATA_KEY,
  RuntimeContextMetadataSchema,
  toolExecutionStatus,
} from "@opencorvus-ai/transport-protocol"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import {
  isPostCompactionAssistantStep,
  lastFinishedRequest,
  latestActiveCompactionCheckpoint,
} from "@/runtime/turn-budget"
import { Token } from "@/util/token"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import { CompactionCoverage } from "./compaction-coverage"
import { CompactionHandoff } from "./compaction-handoff"
import { Message } from "./message"
import { rawToolResultOutput } from "./tool-result-normalization"
import { RequestBudget } from "./request-budget"
import { isHostRuntimeContextPart } from "./runtime-context-part"
import { SessionRuntimeContext } from "./runtime-context"
import type { SystemPrompt } from "./system"
import { toolFailureModelText } from "./tool-failure-cause"

export const ContextCategoryKeySchema = z.enum([
  "system",
  "unattributed_prefix",
  "user",
  "assistant",
  "compaction",
  "skill",
  "tool",
  "subagent",
])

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

export const SessionContextCompositionSchema = z.object({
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

export type ContextCategoryBreakdown = z.infer<typeof ContextCategoryBreakdownSchema>

export type LoadedSkillContextBreakdown = z.infer<typeof LoadedSkillContextBreakdownSchema>

export type ActiveToolContextBreakdown = z.infer<typeof ActiveToolContextBreakdownSchema>

export type SubagentContextStatus = z.infer<typeof SubagentContextStatusSchema>

export type SubagentContextBreakdown = z.infer<typeof SubagentContextBreakdownSchema>

export type SessionContextComposition = z.infer<typeof SessionContextCompositionSchema>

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

const MAX_ACTIVE_TOOLS_REPORTED = 12

export function round1(value: number): number {
  return Math.round(value * 10) / 10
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

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function nonEmptyTrimmed(value: unknown): string {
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

export function buildContextComposition(input: {
  allMessagesCompactionCount: number
  outputText: (part: Message.ToolPart, text: string) => string
  options?: ContextCompositionAnalysisInput
  activeMessages: readonly Message.WithParts[]
}): SessionContextComposition {
  const options = input.options
  const activeMessages = input.activeMessages.filter((msg) => !Message.isPendingInput(msg))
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
  let unattributedPrefixTokens = 0

  if (hasAnchor && anchorPromptTokens !== undefined && anchorPromptTokens > 0) {
    calibrated = true
    let preTokens: number[]
    if (hasActivePrefix || preWeightTotal >= anchorPromptTokens) {
      preTokens = apportionIntegerTokens(
        anchorPromptTokens,
        orderedLeaves.map((leaf) => leaf.preWeight),
      )
    } else {
      // Without a recorded prefix, only the size of the residual is known.
      const msgTarget = Math.min(anchorPromptTokens, Math.round(preWeightTotal))
      preTokens = apportionIntegerTokens(
        msgTarget,
        orderedLeaves.map((leaf) => leaf.preWeight),
      )
      unattributedPrefixTokens = anchorPromptTokens - msgTarget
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
    unattributedPrefixTokens +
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

  if (unattributedPrefixTokens > 0) {
    categories.push({
      key: "unattributed_prefix",
      tokens: unattributedPrefixTokens,
      chars: 0,
      sharePct: pctOfTotal(unattributedPrefixTokens),
      itemCount: 1,
    })
  }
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
