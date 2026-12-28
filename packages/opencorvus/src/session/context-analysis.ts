import z from "zod"
import { RUNTIME_CONTEXT_METADATA_KEY, RuntimeContextMetadataSchema } from "@opencorvus-ai/transport-protocol"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { Token } from "@/util/token"
import { Message } from "./message"
import { rawToolResultOutput } from "./tool-result-normalization"
import { RequestBudget } from "./request-budget"
import { isHostRuntimeContextPart } from "./runtime-context-part"
import { SessionRuntimeContext } from "./runtime-context"
import type { SystemPrompt } from "./system"
import { ExternalSkillEcosystem } from "@/util/external-homes"

const ContextCategoryKeySchema = z.enum([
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
  completeness: z.enum(["complete", "partial"]).describe("A partial estimate lacks both the active prefix and a current-window prompt measurement."),
  provenance: z.object({
    source: z.enum(["message_estimate", "prefix_estimate", "request_calibrated"]),
    checkpointMessageID: z.string().optional(),
    anchorMessageID: z.string().optional(),
    anchorPromptTokens: z.number().int().positive().optional(),
  }),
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
    prerequisiteWarnings: z.array(z.object({
      code: z.literal("undeclared_external_prerequisites"),
      skillName: z.string(),
      ecosystem: ExternalSkillEcosystem,
    })).describe("Prerequisites unverified in the current catalog for visible external Skills"),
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
  readonly skillWarnings?: SessionContextComposition["skillDetail"]["prerequisiteWarnings"]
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

export const HOST_CONTROL_USER_AUTHORS = new Set<string>([
  "orchestrator",
  "goal-controller",
  "hook",
  "compaction",
  "OpenCorvus runtime recovery",
])

/**
 * Determine whether a persisted role="user" message represents a real
 * participant-authored turn rather than an internal host/orchestrator wake or
 * system control envelope. Shared between context composition and turn-count
 * diagnostics so session statistics never inflate turns for control wakes.
 */
export function isAuthoredUserTurnMessage(
  msg: {
    info: { role: string; author?: string; extra?: Record<string, unknown> }
    parts: ReadonlyArray<{ type: string; kind?: unknown; source?: unknown }>
  },
  options?: { sessionIsDelegatedChild?: boolean },
): boolean {
  if (msg.info.role !== "user") return false
  if (msg.info.extra && typeof msg.info.extra === "object" && "orchestrator_control_ingress" in msg.info.extra) {
    return false
  }
  if (!options?.sessionIsDelegatedChild && msg.info.author && HOST_CONTROL_USER_AUTHORS.has(msg.info.author)) {
    return false
  }
  if (msg.info.author === "subagent" || msg.info.author === "process") {
    return false
  }
  if (
    msg.parts.length > 0 &&
    msg.parts.every(
      (part) =>
        part.type === "text" && (part.kind === "control" || part.source === "system"),
    )
  ) {
    return false
  }
  return true
}

export const MAX_ACTIVE_TOOLS_REPORTED = 12

export function round1(value: number): number {
  return Math.round(value * 10) / 10
}

export function classifyContextToolKind(toolName: string): "skill" | "subagent" | "tool" {
  const normalized = toolName.trim()
  if (SKILL_TOOL_IDS.has(normalized)) return "skill"
  if (SUBAGENT_COORDINATION_TOOL_IDS.has(normalized)) return "subagent"
  return "tool"
}

export function textWeightAndChars(text: string): { weight: number; chars: number } {
  if (!text) return { weight: 0, chars: 0 }
  return {
    weight: Token.weightCounts(Token.countScripts(text)),
    chars: text.length,
  }
}

export function jsonValueWeightAndChars(value: unknown): { weight: number; chars: number } {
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
      (left, right) => right.remainder - left.remainder || right.weight - left.weight || left.index - right.index,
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
  const prefHeaders = ["## Global USER_MEMORY.MD", "Global USER_MEMORY.MD is available through memory.global_read"]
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

export function partitionSystem0Slices(input: {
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
    if (end <= system0.length && tagged.every((seg) => end <= seg.start || range.start >= seg.end)) {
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

export interface LeafAccumulator {
  preWeight: number
  postWeight: number
  chars: number
}

export function createLeaf(): LeafAccumulator {
  return { preWeight: 0, postWeight: 0, chars: 0 }
}

export function addLeaf(leaf: LeafAccumulator, weight: number, chars: number, isPostAnchor: boolean): void {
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

export function runtimeContextPartKind(part: Message.Part): string | undefined {
  if (!isHostRuntimeContextPart(part) || part.type !== "text") return undefined
  const meta = asRecord(part.metadata)
  if (!meta) return undefined
  const rc = meta[RUNTIME_CONTEXT_METADATA_KEY]
  const parsed = RuntimeContextMetadataSchema.safeParse(rc)
  if (parsed.success) return parsed.data.kind
  return "ephemeral_handles"
}

export function extractSkillLoadIdentity(part: Message.ToolPart): { name: string; hasFile: boolean } {
  const inputRec = asRecord(part.state.input)
  const metaRec = "metadata" in part.state ? asRecord(part.state.metadata) : undefined
  const name = nonEmptyTrimmed(metaRec?.name) || nonEmptyTrimmed(inputRec?.name)
  const file = nonEmptyTrimmed(metaRec?.file) || nonEmptyTrimmed(inputRec?.file)
  return { name, hasFile: Boolean(file) }
}

export function resolveSubagentTargetsForToolPart(input: {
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

export function cleanSubagentDisplayTitle(title: string, agentID: string): string {
  const trimmed = title.trim()
  if (!trimmed) return agentID
  const stripped = trimmed.replace(/^Delegated(?:\s*\(fork\))?:\s*/i, "").trim()
  return stripped || trimmed
}
