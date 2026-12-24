import z from "zod"
import { toolExecutionStatus } from "@opencorvus-ai/transport-protocol"
import {
  resolveStepThroughput,
  summarizeStepThroughputs,
  type ResolvedStepThroughput,
} from "@opencorvus-ai/util/token-throughput"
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
import { Database, and, asc, inArray, sql } from "@/storage/db"
import { CompactionHandoff } from "./compaction-handoff"
import { ContextBudget } from "./context-budget"
import { Session } from "./index"
import { Message } from "./message"
import { RequestBudget } from "./request-budget"
import { SessionRuntimeContext } from "./runtime-context"
import { localAssistantSql, MessageTable, PartTable } from "./session.sql"
import { SessionStatus } from "./status"
import { SystemPrompt } from "./system"
import { ToolContextPruning } from "./tool-context-pruning"
import {
  SessionContextCompositionSchema,
  type SubagentContextStatus,
  type SubagentContextSeed,
  type ContextCompositionAnalysisInput,
  round1,
  classifyContextToolKind,
  apportionIntegerTokens,
  asRecord,
  nonEmptyTrimmed,
  buildContextComposition,
} from "./context-composition"
export {
  ContextCategoryKeySchema,
  type ContextCategoryBreakdown,
  type LoadedSkillContextBreakdown,
  type ActiveToolContextBreakdown,
  type SubagentContextStatus,
  type SubagentContextBreakdown,
  type SessionContextComposition,
  type SubagentContextSeed,
  type ContextCompositionAnalysisInput,
  classifyContextToolKind,
  apportionIntegerTokens,
} from "./context-composition"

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
export type SessionContextDiagnosticsReport = z.infer<typeof SessionContextDiagnosticsReportSchema>

const SQL_IN_CHUNK_SIZE = 200

function computeCacheHitRatePct(inputTokens: number, cacheRead: number, cacheWrite: number): {
  totalPromptTokens: number
  cacheHitRatePct: number
} {
  const totalPromptTokens = inputTokens + cacheRead + cacheWrite
  const cacheHitRatePct = totalPromptTokens > 0 ? round1((cacheRead / totalPromptTokens) * 100) : 0
  return { totalPromptTokens, cacheHitRatePct }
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
          // Single-table projections strip column qualifiers. The inner part also has an id.
          marker: sql<number>`exists (select 1 from ${PartTable} where ${PartTable.message_id} = ${MessageTable}.id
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
      usableLimitTokens: usable > 0 ? usable : null,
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
  const limitLabel = comp.contextLimitTokens
    ? ` / ${comp.contextLimitTokens.toLocaleString()}`
    : comp.usableLimitTokens
      ? ` / ${comp.usableLimitTokens.toLocaleString()} (runtime budget)`
      : ""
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
