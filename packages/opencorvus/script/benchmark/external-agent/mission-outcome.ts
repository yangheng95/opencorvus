import z from "zod"
import { sameTaskObservationAnchor, type TaskObservationAnchor } from "../../../src/engine/task-observation-schema"
import type { ActivityBoard, Execution, Mission, Status, TranscriptMessage } from "./evidence-model"
import { MissionCompletionInput, MissionCompletionReceipt } from "../../../src/mission/completion"

export function auditTaskOutcome(lifecycleStatus: unknown, transcript: TranscriptMessage[], execution?: Execution) {
  const infrastructureFailures: Array<{ operation: string | null; message: string | null }> = []
  for (const message of transcript) {
    for (const part of message.parts ?? []) {
      const state = part.state && typeof part.state === "object" ? part.state : undefined
      const raw = state?.output
      let output: unknown = raw
      if (typeof raw === "string") {
        try {
          output = JSON.parse(raw)
        } catch {}
      }
      if (output && typeof output === "object" && "kind" in output && output.kind === "infrastructure_failure") {
        infrastructureFailures.push({
          operation: "operation" in output && typeof output.operation === "string" ? output.operation : null,
          message: "message" in output && typeof output.message === "string" ? output.message : null,
        })
      }
    }
  }
  const settlement = execution?.taskID ? executionSettlement(execution) : undefined
  const failures = settlement?.execution_failures ?? []
  const naturalSettled =
    lifecycleStatus === "inactive" &&
    !infrastructureFailures.length &&
    !failures.length &&
    Boolean(settlement && settlement.occurrence_count > 0 && !settlement.unsettled_occurrences.length)
  return {
    passed: naturalSettled,
    scored_terminal: naturalSettled,
    lifecycle_status: lifecycleStatus,
    execution_failures: failures,
    infrastructure_failures: infrastructureFailures,
    outcome: naturalSettled ? "completed" : "invalid_terminal",
  }
}

export type TaskInfrastructureIncident = {
  id: string | null
  operation: string | null
  state: string | null
  reason: string | null
}

const TASK_INFRASTRUCTURE_ARTIFACT_KIND = "task-infrastructure-error"

const incidentRows = z.array(z.object({ id: z.string(), source: z.string(), errorName: z.string().nullish() }))
const artifactSnapshot = z.object({
  rows: z.object({
    engine_artifact: z.array(
      z.object({
        id: z.string(),
        kind: z.string(),
        payload: z.unknown().optional(),
      }),
    ),
  }),
})
const incidentPayload = z.object({
  operation: z.string().optional(),
  context: z.object({ state: z.string().optional(), gateReason: z.string().optional() }).optional(),
})

function infrastructureIncidentsFromSnapshot(snapshot: unknown): TaskInfrastructureIncident[] | undefined {
  const parsed = artifactSnapshot.safeParse(snapshot)
  if (!parsed.success) return undefined
  return parsed.data.rows.engine_artifact
    .filter((row) => row.kind === TASK_INFRASTRUCTURE_ARTIFACT_KIND)
    .map((row) => {
      let raw = row.payload
      if (typeof raw === "string") {
        try {
          raw = JSON.parse(raw)
        } catch {
          raw = null
        }
      }
      // The artifact itself establishes the incident even if its details are malformed.
      const payload = incidentPayload.safeParse(raw).data
      return {
        id: row.id,
        operation: payload?.operation ?? null,
        state: payload?.context?.state ?? null,
        reason: payload?.context?.gateReason ?? null,
      }
    })
}

const incidentBoard = z.object({ processIncidents: incidentRows })
const incidentCollection = z.union([
  incidentBoard,
  z.object({
    launch_mode: z.literal("mission"),
    tasks: z.array(z.object({ board: incidentBoard })),
  }),
])

function infrastructureIncidentsFromBoard(board: unknown): TaskInfrastructureIncident[] | undefined {
  const parsed = incidentCollection.safeParse(board)
  if (!parsed.success) return undefined
  const rows =
    "tasks" in parsed.data
      ? parsed.data.tasks.flatMap((item) => item.board.processIncidents)
      : parsed.data.processIncidents
  return rows
    .filter((row) => row.source === "infrastructure")
    .map((row) => ({
      id: row.id,
      operation: null,
      state: null,
      reason: row.errorName ?? null,
    }))
}

/**
 * Disqualify a run whose Host recorded a `task-infrastructure-error`.
 *
 * `auditTaskOutcome` reads the Agent-visible transcript, where an infrastructure
 * failure appears only when a Tool returned one. A Task-root ingress that rests
 * in `host_fault` never reaches a Tool: the reduction surfaces one artifact and
 * abandons that scheduling round, so the transcript reads as an ordinary Task
 * and the run scored as if nothing had gone wrong. The Host's own record is the
 * only place that fault exists.
 *
 * It exists in two sealed files at once — the relational snapshot's
 * `engine_artifact` rows and the terminal board's incident list, which the board
 * derives from those same rows and keys by the same artifact id. Reading both
 * and requiring their identities to agree costs nothing and turns a silent
 * disagreement between the two into a checker failure instead of a coin flip
 * over which file the checker happened to read.
 *
 * Fail-closed when neither source is present: an unreadable Host record is not
 * evidence that the Host recorded nothing.
 */
export function auditTaskInfrastructureIncidents(input: { snapshot?: unknown; board?: unknown }) {
  const fromSnapshot = infrastructureIncidentsFromSnapshot(input.snapshot)
  const fromBoard = infrastructureIncidentsFromBoard(input.board)
  const missingSources = [
    ...(fromSnapshot === undefined ? ["runtime_database_snapshot"] : []),
    ...(fromBoard === undefined ? ["terminal_board"] : []),
  ]
  const byID = new Map<string, TaskInfrastructureIncident>()
  for (const incident of [...(fromSnapshot ?? []), ...(fromBoard ?? [])]) {
    const key = incident.id ?? `anonymous:${byID.size}`
    const current = byID.get(key)
    byID.set(key, {
      id: incident.id,
      operation: current?.operation ?? incident.operation,
      state: current?.state ?? incident.state,
      reason: current?.reason ?? incident.reason,
    })
  }
  const incidents = [...byID.values()].sort((left, right) => String(left.id).localeCompare(String(right.id)))
  const countsByReason: Record<string, number> = {}
  for (const incident of incidents) {
    const key = `${incident.operation ?? "unknown"}|${incident.reason ?? "unknown"}`
    countsByReason[key] = (countsByReason[key] ?? 0) + 1
  }
  const identities = (list: TaskInfrastructureIncident[] | undefined) =>
    list === undefined ? undefined : JSON.stringify(list.map((item) => item.id).sort())
  const snapshotIdentities = identities(fromSnapshot)
  const boardIdentities = identities(fromBoard)
  const sourcesAgree =
    snapshotIdentities === undefined || boardIdentities === undefined || snapshotIdentities === boardIdentities
  const violations: string[] = []
  if (missingSources.length === 2) violations.push("no_host_record_available")
  if (!sourcesAgree) violations.push("source_disagreement")
  if (incidents.length > 0) violations.push(`task_infrastructure_error:${incidents.length}`)
  return {
    passed: violations.length === 0,
    incidents,
    counts_by_reason: countsByReason,
    sources: {
      runtime_database_snapshot: fromSnapshot?.length ?? null,
      terminal_board: fromBoard?.length ?? null,
    },
    missing_sources: missingSources,
    sources_agree: sourcesAgree,
    violations,
  }
}

function executionSettlement(projection: Execution) {
  const occurrences = Array.isArray(projection.occurrences) ? projection.occurrences : []
  const stop = projection.stopBoundaries?.at(-1)
  const current = occurrences.filter(
    (row) => !stop || (row.preparedAt ?? row.events?.[0]?.emittedAt ?? Number.NaN) >= stop.settledAt,
  )
  const failures: Array<{ session_id: string; input_message_id: string; reason: string }> = []
  const unsettled = current.flatMap((occurrence, index: number) => {
    const events = Array.isArray(occurrence?.events) ? occurrence.events : []
    const last = events.at(-1)
    const lastStatus = last?.status?.type
    const agent = typeof occurrence?.agent === "string" ? occurrence.agent : null
    if (lastStatus === "terminal" && (last?.status.reason === "aborted" || last?.status.reason === "error")) {
      failures.push({
        session_id: occurrence.sessionID,
        input_message_id: occurrence.inputMessageID,
        reason: last.status.reason,
      })
    }
    if (lastStatus === "terminal" || (agent === "orchestrator" && lastStatus === "idle")) return []
    return [
      {
        index,
        agent,
        session_id: typeof occurrence?.sessionID === "string" ? occurrence.sessionID : null,
        last_status: typeof lastStatus === "string" ? lastStatus : null,
      },
    ]
  })
  return {
    occurrence_count: current.length,
    unsettled_occurrences: unsettled,
    execution_failures: failures,
    stopped: Boolean(stop && !current.length),
  }
}

export function auditTerminalQuiescence(board: Pick<ActivityBoard, "task" | "executionProjection">) {
  const status = board.task.status
  const settlement = board.executionProjection && executionSettlement(board.executionProjection)
  return {
    passed:
      !!settlement &&
      !!board.task.id &&
      board.executionProjection.taskID === board.task.id &&
      status === "inactive" &&
      !board.task.cancellation &&
      !settlement.unsettled_occurrences.length &&
      settlement.occurrence_count > 0,
    lifecycle_status: status,
    ...settlement,
  }
}

export function auditMissionOutcome(input: {
  missionRecord: Pick<Mission, "missionID" | "sessionID" | "interruptible" | "outcome"> & {
    tasks: Pick<Mission["tasks"][number], "id" | "activityStatus">[]
  }
  missionStatus: Pick<Status, "missionID" | "sessionID" | "status"> & {
    tasks: (Pick<Status["tasks"][number], "taskID" | "status"> & { executionProjection: Execution })[]
  }
  missionTranscript: TranscriptMessage[]
  taskTranscripts: Array<{
    task_id: string
    lifecycle_status: unknown
    observation?: TaskObservationAnchor
    transcript: TranscriptMessage[]
  }>
}) {
  const statusTasks = Array.isArray(input.missionStatus?.tasks) ? input.missionStatus.tasks : []
  const recordTasks = Array.isArray(input.missionRecord?.tasks) ? input.missionRecord.tasks : []
  const statusByID = new Map<string, (typeof statusTasks)[number]>(
    statusTasks.map((task) => [String(task.taskID), task]),
  )
  const recordIDs = recordTasks.map((task) => String(task.id)).sort()
  const statusIDs = statusTasks.map((task) => String(task.taskID)).sort()
  const transcriptIDs = input.taskTranscripts.map((task) => task.task_id).sort()
  const childTasks = input.taskTranscripts.map((task) => {
    const status = statusByID.get(task.task_id)
    return {
      task_id: task.task_id,
      ...auditTaskOutcome(
        task.lifecycle_status,
        task.transcript,
        status?.executionProjection?.taskID === task.task_id ? status.executionProjection : undefined,
      ),
    }
  })
  const missionInactive =
    !!input.missionRecord?.missionID &&
    input.missionRecord.missionID === input.missionStatus?.missionID &&
    input.missionRecord.sessionID === input.missionStatus.sessionID &&
    input.missionStatus.status === "inactive" &&
    input.missionRecord.interruptible === false
  const exactTaskSet =
    new Set(recordIDs).size === recordIDs.length &&
    JSON.stringify(recordIDs) === JSON.stringify(statusIDs) &&
    JSON.stringify(recordIDs) === JSON.stringify(transcriptIDs)
  const taskStatusesTerminal =
    recordTasks.every((task) => task.activityStatus === "inactive") &&
    statusTasks.every((task) => String(task.status) === "inactive")
  const childrenScorable = childTasks.every((task) => task.scored_terminal)
  const transcriptSessionIDs = [
    ...new Set(input.missionTranscript.map((message) => String(message.info?.sessionID ?? ""))),
  ].sort()
  const missionSessionID = String(input.missionRecord?.sessionID ?? "")
  const transcriptSessionMatches =
    missionSessionID.length > 0 && transcriptSessionIDs.length === 1 && transcriptSessionIDs[0] === missionSessionID
  const assistants = input.missionTranscript.filter((message) => message.info?.role === "assistant")
  const users = input.missionTranscript.filter((message) => message.info?.role === "user")
  const latestAssistant = assistants.at(-1)
  const latestUser = users.at(-1)
  const assistantSettled = typeof latestAssistant?.info?.time?.completed === "number"
  const assistantRepliesToLatestUser =
    typeof latestUser?.info?.id === "string" &&
    latestAssistant?.info?.parentID === latestUser.info.id &&
    input.missionTranscript.at(-1)?.info?.id === latestAssistant?.info?.id
  const assistantHealthy =
    assistantSettled &&
    assistantRepliesToLatestUser &&
    latestAssistant?.info?.error === undefined &&
    latestAssistant?.info?.finish !== "error"
  const currentTurn = input.missionTranscript.slice(
    input.missionTranscript.findLastIndex((message) => message.info?.role === "user"),
  )
  const completionCalls = currentTurn.flatMap((message) =>
    (message.parts ?? []).flatMap((part) => {
      if (
        message.info?.role !== "assistant" ||
        part.type !== "tool" ||
        part.tool !== "panel_complete_mission" ||
        part.state?.status !== "completed"
      )
        return []
      const operation = MissionCompletionInput.safeParse(part.state.input)
      if (!operation.success) return []
      let decoded: unknown
      try {
        decoded = typeof part.state.output === "string" ? JSON.parse(part.state.output) : part.state.output
      } catch {
        return []
      }
      const receipt = MissionCompletionReceipt.safeParse(decoded)
      if (!receipt.success) return []
      return [{ message, part, operation: operation.data, output: receipt.data }]
    }),
  )
  const completion = completionCalls.length === 1 ? completionCalls[0] : undefined
  const acceptedTaskIDs = Array.isArray(completion?.output?.task_acceptances)
    ? completion.output.task_acceptances.map((item) => String(item.task_id)).sort()
    : []
  const acceptedTaskEvidenceValid = Array.isArray(completion?.output?.task_acceptances)
    ? completion.output.task_acceptances.every(
        (item) =>
          item.task_observation.taskID === item.task_id &&
          item.task_observation.settled &&
          input.taskTranscripts.some(
            (task) =>
              task.task_id === item.task_id &&
              task.observation &&
              sameTaskObservationAnchor(task.observation, item.task_observation),
          ) &&
          Array.isArray(item?.evidence_locators) &&
          item.evidence_locators.length > 0,
      )
    : false
  const completionReceiptMatches =
    input.missionRecord?.outcome?.kind === "accepted"
      ? completionCalls.length === 1 &&
        completion?.output?.kind === "mission_completed" &&
        completion.output.mission_id === input.missionRecord?.missionID &&
        completion.output.mission_session_id === missionSessionID &&
        completion.output.assistant_message_id === completion.message.info?.id &&
        completion.output.tool_call_id === completion.part.callID &&
        completion.output.tool_part_id === completion.part.id &&
        completion.output.summary === completion.operation.summary &&
        JSON.stringify(completion.operation.task_acceptances.map((item) => item.task_id).sort()) ===
          JSON.stringify(acceptedTaskIDs) &&
        completion.output.summary === input.missionRecord.outcome.summary &&
        completion.output.assistant_message_id === input.missionRecord.outcome.messageID &&
        completion.output.tool_call_id === input.missionRecord.outcome.toolCallID &&
        completion.output.tool_part_id === input.missionRecord.outcome.toolPartID &&
        completion.output.time_recorded === input.missionRecord.outcome.timeRecorded &&
        acceptedTaskEvidenceValid &&
        JSON.stringify(acceptedTaskIDs) === JSON.stringify(recordIDs)
      : completionCalls.length === 0
  const scoredTerminal =
    missionInactive &&
    exactTaskSet &&
    taskStatusesTerminal &&
    childrenScorable &&
    transcriptSessionMatches &&
    assistantHealthy &&
    completionReceiptMatches
  return {
    passed: scoredTerminal,
    scored_terminal: scoredTerminal,
    mission_completed: input.missionRecord?.outcome?.kind === "accepted",
    explicit_complete_mission: completionCalls.length === 1,
    completion_receipt_matches: completionReceiptMatches,
    mission_transcript_session_ids: transcriptSessionIDs,
    mission_assistant_settled: assistantSettled,
    mission_assistant_replies_to_latest_user: assistantRepliesToLatestUser,
    mission_assistant_healthy: assistantHealthy,
    mission_status: input.missionStatus?.status ?? null,
    child_task_count: childTasks.length,
    child_tasks: childTasks,
    status_task_ids: [...statusByID.keys()].sort(),
  }
}

export function auditMissionQuiescence(input: {
  missionRecord: {
    interruptible: boolean
    outcome?: { kind: string }
    pendingInteractions?: number
    tasks: { id: string }[]
  }
  missionStatus: { status: string; tasks: { taskID: string; status: string; executionProjection: Execution }[] }
  taskBoards: Array<{ task_id: string; board: ActivityBoard }>
}) {
  const recordIDs = Array.isArray(input.missionRecord?.tasks)
    ? input.missionRecord.tasks.map((task) => String(task.id)).sort()
    : []
  const statusTasks = Array.isArray(input.missionStatus?.tasks) ? input.missionStatus.tasks : []
  const statusIDs = statusTasks.map((task) => String(task.taskID)).sort()
  const boardIDs = input.taskBoards.map((task) => task.task_id).sort()
  const taskAudits = input.taskBoards.map((task) => ({
    task_id: task.task_id,
    ...auditTerminalQuiescence(task.board),
    bound:
      task.board.task.id === task.task_id &&
      statusTasks.find((row) => row.taskID === task.task_id)?.executionProjection?.taskID === task.task_id,
  }))
  const exactTaskSet =
    new Set(recordIDs).size === recordIDs.length &&
    JSON.stringify(recordIDs) === JSON.stringify(statusIDs) &&
    JSON.stringify(recordIDs) === JSON.stringify(boardIDs)
  const missionInactive =
    input.missionStatus?.status === "inactive" &&
    input.missionRecord?.interruptible === false &&
    Number(input.missionRecord?.pendingInteractions ?? 0) === 0
  const taskStatusesTerminal = statusTasks.every((task) => String(task.status) === "inactive")
  return {
    passed:
      missionInactive && exactTaskSet && taskStatusesTerminal && taskAudits.every((task) => task.bound && task.passed),
    mission_status: input.missionStatus?.status ?? null,
    mission_completed: input.missionRecord?.outcome?.kind === "accepted",
    task_count: taskAudits.length,
    task_audits: taskAudits,
  }
}
