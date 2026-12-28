import z from "zod"
import { toolExecutionStatus } from "@opencorvus-ai/transport-protocol"
import { resolveStepThroughput, summarizeStepThroughputs, type ResolvedStepThroughput } from "@opencorvus-ai/util/token-throughput"
import { EffectiveConfig } from "@/config/effective"
import { ProjectInstanceContext } from "@/project/instance-context"
import { skillPrerequisiteWarnings } from "@/skill/eligibility"
import { Skill } from "@/skill/skill"
import { Provider } from "@/provider/provider"
import { CompactionHandoff } from "./compaction-handoff"
import { ContextBudget } from "./context-budget"
import { Session } from "./index"
import { Message } from "./message"
import { isOrdinaryAssistantInfo } from "./message-schema"
import { RequestBudget } from "./request-budget"
import { SessionRuntimeContext } from "./runtime-context"
import { SystemPrompt } from "./system"
import { ToolContextPruning } from "./tool-context-pruning"
import {
  SessionContextCompositionSchema,
  type ContextCompositionAnalysisInput,
  round1,
  classifyContextToolKind,
  apportionIntegerTokens,
  buildContextComposition,
} from "./context-composition"
import { isAuthoredUserTurnMessage } from "./context-analysis"
import { computeCacheHitRatePct, resolveSubagentsForSession } from "./context-subagents"

const ToolOutputBreakdownSchema = z.object({
  tool: z.string(),
  calls: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  outputChars: z.number().int().nonnegative(),
  sharePct: z.number(),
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

const RequestMeasurement = z.object({
  messageID: z.string(),
  providerID: z.string(),
  modelID: z.string(),
  finish: z.string().nullable(),
  totalPromptTokens: z.number().int().nonnegative(),
  cacheRead: z.number().int().nonnegative(),
  cacheHitRatePct: z.number(),
  source: z.enum(["step_finish", "assistant_usage"]),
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
  latestStep: RequestMeasurement.optional().describe("Latest measured ordinary request across all windows"),
  latestCompactionStep: RequestMeasurement.optional().describe("Latest measured compaction request, independent of active occupancy"),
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
type SessionContextDiagnosticsReport = z.infer<typeof SessionContextDiagnosticsReportSchema>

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
  let latestCompactionStep: SessionContextDiagnosticsReport["latestCompactionStep"]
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

  function recordStep(info: Message.Assistant, singleReq: Message.Assistant["tokens"], source: z.infer<typeof RequestMeasurement>["source"]) {
    const stepCache = computeCacheHitRatePct(singleReq.input, singleReq.cache.read, singleReq.cache.write)
    // Summaries and missing usage break continuity even when the route stays the same.
    const ordinary = isOrdinaryAssistantInfo(info)
    const measured = ordinary && stepCache.totalPromptTokens > 0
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
    if (stepCache.totalPromptTokens <= 0) return
    const measurement = {
      source,
      messageID: info.id,
      providerID: info.providerID,
      modelID: info.modelID,
      finish: info.finish ?? null,
      totalPromptTokens: stepCache.totalPromptTokens,
      cacheRead: singleReq.cache.read,
      cacheHitRatePct: stepCache.cacheHitRatePct,
    }
    if (ordinary) latestStep = measurement
    else latestCompactionStep = measurement
  }

  for (const msg of messages) {
    if (msg.info.role === "user") {
      if (isAuthoredUserTurnMessage(msg, compositionOptions)) {
        userMessages += 1
      }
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
        recordStep(msg.info, part.tokens, "step_finish")
        if (isOrdinaryAssistantInfo(msg.info)) {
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
    if (!hasStep) recordStep(msg.info, t, "assistant_usage")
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
    activeMessages: compositionOptions?.activeMessages ?? messages,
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
    ...(latestCompactionStep ? { latestCompactionStep } : {}),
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
      usableLimitTokens: usable > 0 ? usable : null,
    }
  } catch {
    return { contextLimitTokens: null, usableLimitTokens: null }
  }
}

async function inspect(sessionID: string): Promise<SessionContextDiagnosticsReport> {
  const allMessages = await Session.messages({ sessionID })
  const activeMessages = await Message.filterCompacted(allMessages.toReversed())

  const session = await Session.get(sessionID).catch(() => undefined)
  const activePrefix = SystemPrompt.activePrefix(sessionID)
  const agent = activeMessages.findLast(({ info }) => isOrdinaryAssistantInfo(info))?.info.agent
  const toolID = agent === "mission" ? "mission_skill" : "skill"
  const baseline = agent && SessionRuntimeContext.loadSkillSurfaceBaseline(sessionID, agent, toolID)
  const skillBaseline = baseline ? { ...baseline, toolID } : undefined
  const visibleSkills = skillBaseline && SessionRuntimeContext.visibleContext(activeMessages, skillBaseline).skills
  const skillWarnings = visibleSkills?.length && ProjectInstanceContext.tryUse()
    ? await Skill.withCatalogState(({ skills }) => visibleSkills.flatMap(entry => {
        const skill = skills[entry.name]
        if (!skill?.external_ecosystem || SessionRuntimeContext.normalizeSkillCatalogEntries([skill])[0]?.description !== entry.description) return []
        return skillPrerequisiteWarnings(skill)
      }))
    : []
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
    skillBaseline,
    skillWarnings,
    modelLimits,
    sessionIsDelegatedChild,
    subagents,
    subagentToolTargets,
  })
}

function formatReport(report: SessionContextDiagnosticsReport): string {
  const hitRate = (usage: { totalPromptTokens: number; cacheHitRatePct: number }) =>
    usage.totalPromptTokens > 0 ? `${usage.cacheHitRatePct}%` : "unavailable"
  const comp = report.composition
  const limitLabel = comp.contextLimitTokens
    ? ` / ${comp.contextLimitTokens.toLocaleString()}`
    : comp.usableLimitTokens
      ? ` / ${comp.usableLimitTokens.toLocaleString()} (runtime budget)`
      : ""
  const lines = [
    `Session Context Diagnostics: ${report.sessionID}`,
    `Messages: ${report.messageCount} (user=${report.userMessages}, assistant=${report.assistantMessages}, compactions=${report.compactionCount})`,
    `Active context: ~${comp.totalTokens.toLocaleString()}${limitLabel} tokens (${comp.calibrated ? "calibrated" : "estimated"}, ${comp.completeness})`,
    `Tokens: prompt=${report.tokens.totalPromptTokens.toLocaleString()} (input=${report.tokens.input.toLocaleString()}, cache_read=${report.tokens.cacheRead.toLocaleString()}, cache_write=${report.tokens.cacheWrite.toLocaleString()}, hit_rate=${hitRate(report.tokens)}) | output=${report.tokens.output.toLocaleString()} | reasoning=${report.tokens.reasoning.toLocaleString()}`,
    `Payload chars: user=${report.payloadChars.userTextChars.toLocaleString()}, assistant=${report.payloadChars.assistantTextChars.toLocaleString()}, tool_in=${report.payloadChars.toolInputChars.toLocaleString()}, tool_out=${report.payloadChars.toolOutputChars.toLocaleString()} (calls=${report.payloadChars.totalToolCalls}, errors=${report.payloadChars.failedToolCalls})`,
    `Cache health: status=${report.cacheHealth.status} (multi_turn_steps=${report.cacheHealth.multiTurnSteps}, stalled=${report.cacheHealth.stalledCacheSteps}, uncached_input=${report.cacheHealth.uncachedInputTokens.toLocaleString()})`,
  ]
  if (report.latestStep) {
    lines.push(
      `Latest step: ${report.latestStep.messageID} (${report.latestStep.providerID}/${report.latestStep.modelID}, finish=${report.latestStep.finish ?? "open"}, prompt=${report.latestStep.totalPromptTokens.toLocaleString()}, hit_rate=${hitRate(report.latestStep)})`,
    )
  }
  if (report.latestCompactionStep) {
    const step = report.latestCompactionStep
    lines.push(`Latest compaction request: ${step.messageID} (prompt=${step.totalPromptTokens.toLocaleString()})`)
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
