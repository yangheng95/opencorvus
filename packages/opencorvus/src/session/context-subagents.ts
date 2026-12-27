import { sideChatIdentity } from "@/chat/side-chat-identity"
import { listDispatchLineage } from "@/engine/dispatch-lineage"
import { listMissionTasks, sessionIDsForTask } from "@/engine/store"
import { taskIDForSession } from "@/engine/task-session-lineage"
import {
  listConversationAgentSessionsForSessionTree,
  listTaskConversationAgentSessions,
  type ConversationAgentSessionLedgerRow,
} from "@/orchestrator/task-event"
import { SubagentRuntime, type ManagedSubagentRunStatus } from "@/runtime/subagent-runtime"
import { Database, and, asc, inArray, sql } from "@/storage/db"
import { CompactionHandoff } from "./compaction-handoff"
import { Message } from "./message"
import { localAssistantSql, MessageTable, PartTable } from "./session.sql"
import { SessionStatus } from "./status"
import { type SubagentContextStatus, type SubagentContextSeed, round1, asRecord, nonEmptyTrimmed } from "./context-composition"
import type { Info } from "./session-model"

const SQL_IN_CHUNK_SIZE = 200

export function computeCacheHitRatePct(inputTokens: number, cacheRead: number, cacheWrite: number): {
  totalPromptTokens: number
  cacheHitRatePct: number
} {
  const totalPromptTokens = inputTokens + cacheRead + cacheWrite
  const cacheHitRatePct = totalPromptTokens > 0 ? round1((cacheRead / totalPromptTokens) * 100) : 0
  return { totalPromptTokens, cacheHitRatePct }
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

export function resolveSubagentsForSession(session: Info, activeMessages: readonly Message.WithParts[]): {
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
