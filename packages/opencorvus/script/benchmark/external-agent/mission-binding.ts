import z from "zod"
import type {
  ActivityBoard,
  Board,
  Mission,
  Status,
  SessionReceipt,
  TraceEvent,
  InteractionEvidence,
  TranscriptMessage,
  Snapshot,
  RowMetadata,
} from "./evidence-model"
import { canonicalTranscriptOrder } from "./observation"
import { type ProviderUsageRow } from "./provider-usage"

export function auditMissionRunBinding(input: {
  resultProfile: string
  resultModel: string
  resultMissionID: unknown
  resultMissionSessionID: unknown
  resultTaskIDs: unknown
  wakeRequest: { expertSquadIDs: string[]; model: string; productPillar: string }
  wakeResponse: { missionID: string; sessionID: string; created: boolean; productPillar: string }
  missionSession: SessionReceipt
  missionRecord: Mission
  missionStatus: Status
  projectGitInit: { created: boolean }
  taskBoards: Array<{ task_id: string; board: Board }>
}) {
  const projectID = input.missionSession?.projectID
  const requestedSquads = Array.isArray(input.wakeRequest?.expertSquadIDs)
    ? [...input.wakeRequest.expertSquadIDs].sort()
    : []
  const heldSquads = Array.isArray(input.missionSession?.metadata?.mission?.visibleExpertSquadIDs)
    ? [...input.missionSession.metadata.mission.visibleExpertSquadIDs].sort()
    : []
  const resultTaskIDs = Array.isArray(input.resultTaskIDs) ? [...input.resultTaskIDs].map(String).sort() : []
  const recordTaskIDs = Array.isArray(input.missionRecord?.tasks)
    ? input.missionRecord.tasks.map((task) => String(task.id)).sort()
    : []
  const statusTaskIDs = Array.isArray(input.missionStatus?.tasks)
    ? input.missionStatus.tasks.map((task) => String(task.taskID)).sort()
    : []
  const boardTaskIDs = input.taskBoards.map((item) => String(item.task_id)).sort()
  const taskBindings = input.taskBoards.map((item) => ({
    task_id: item.task_id,
    identity:
      item.task_id === item.board?.task?.id &&
      item.task_id === item.board?.executionProjection?.taskID &&
      input.missionStatus?.tasks?.find((task) => task.taskID === item.task_id)?.executionProjection?.taskID ===
        item.task_id &&
      typeof projectID === "string" &&
      projectID.length > 0 &&
      item.board.task.sessionID !== input.resultMissionSessionID &&
      typeof item.board.task.sessionID === "string" &&
      item.board.task.projectID === input.missionSession.projectID &&
      item.board.task.metadata?.actor === "mission" &&
      item.board.task.metadata.mission?.id === input.resultMissionID &&
      item.board.task.metadata.mission?.session_id === input.resultMissionSessionID &&
      item.board.observation?.taskID === item.task_id &&
      item.board.observation.settled,
    source: item.board?.task?.source ?? null,
    bound_profile: item.board?.task?.packageRevisionBinding?.id ?? null,
    board_status: item.board?.task?.status ?? null,
    record_status:
      input.missionRecord?.tasks?.find((task) => String(task.id) === String(item.task_id))?.activityStatus ?? null,
    status_status:
      input.missionStatus?.tasks?.find((task) => String(task.taskID) === String(item.task_id))?.status ?? null,
  }))
  const exactTaskSet =
    new Set(resultTaskIDs).size === resultTaskIDs.length &&
    JSON.stringify(resultTaskIDs) === JSON.stringify(recordTaskIDs) &&
    JSON.stringify(resultTaskIDs) === JSON.stringify(statusTaskIDs) &&
    JSON.stringify(resultTaskIDs) === JSON.stringify(boardTaskIDs)
  const exactSquad =
    JSON.stringify(requestedSquads) === JSON.stringify([input.resultProfile]) &&
    JSON.stringify(heldSquads) === JSON.stringify([input.resultProfile])
  return {
    passed:
      Array.isArray(input.resultTaskIDs) &&
      Array.isArray(input.missionRecord?.tasks) &&
      Array.isArray(input.missionStatus?.tasks) &&
      input.wakeRequest?.model === input.resultModel &&
      input.wakeRequest?.productPillar === "work" &&
      input.wakeResponse?.created === true &&
      input.wakeResponse?.productPillar === "work" &&
      input.projectGitInit?.created === true &&
      input.wakeResponse?.missionID === input.resultMissionID &&
      input.wakeResponse?.sessionID === input.resultMissionSessionID &&
      input.missionSession?.metadata?.mission?.id === input.resultMissionID &&
      input.missionSession?.id === input.resultMissionSessionID &&
      input.missionSession?.kind === "mission" &&
      input.missionSession?.metadata?.mission?.productPillar === "work" &&
      input.missionRecord?.missionID === input.resultMissionID &&
      input.missionRecord?.sessionID === input.resultMissionSessionID &&
      input.missionStatus?.missionID === input.resultMissionID &&
      input.missionStatus?.sessionID === input.resultMissionSessionID &&
      exactSquad &&
      exactTaskSet &&
      taskBindings.every(
        (binding) =>
          binding.identity &&
          binding.source === "mission" &&
          binding.bound_profile === input.resultProfile &&
          binding.board_status === binding.record_status &&
          binding.board_status === binding.status_status,
      ),
    requested_squads: requestedSquads,
    held_squads: heldSquads,
    task_ids: resultTaskIDs,
    task_bindings: taskBindings,
  }
}

function decodedJSON(value: unknown): RowMetadata | undefined {
  if (typeof value !== "string") return value && typeof value === "object" ? (value as RowMetadata) : undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

/** Rebuild Mission -> child Task -> Session lineage from the sealed relational snapshot. */
export function auditMissionEvidenceLineage(input: {
  snapshot: Snapshot
  missionID: string
  missionSessionID: string
  taskIDs: string[]
  missionTranscript: TranscriptMessage[]
  taskTranscripts: Array<{ task_id: string; transcript: TranscriptMessage[] }>
  flattenedTaskTranscript: TranscriptMessage[]
}) {
  const rows = input.snapshot?.rows ?? {}
  const missing = new Set(Array.isArray(input.snapshot?.missing_tables) ? input.snapshot.missing_tables : [])
  const sessions = Array.isArray(rows.session) ? rows.session : []
  const tasks = Array.isArray(rows.engine_task) ? rows.engine_task : []
  const messageRows = Array.isArray(rows.message) ? rows.message : []
  const transcriptSurfaceRows = Array.isArray(rows.benchmark_transcript_surface)
    ? rows.benchmark_transcript_surface
    : []
  const protocolInboxes = Array.isArray(rows.protocol_inbox) ? rows.protocol_inbox : []
  const protocolReceipts = Array.isArray(rows.protocol_delivery_receipt) ? rows.protocol_delivery_receipt : []
  const expectedTaskIDs = [...input.taskIDs].map(String).sort()
  const transcriptTaskIDs = input.taskTranscripts.map((item) => String(item.task_id)).sort()
  const exactTaskTranscriptSet =
    new Set(transcriptTaskIDs).size === transcriptTaskIDs.length &&
    JSON.stringify(expectedTaskIDs) === JSON.stringify(transcriptTaskIDs)
  const exactFlatten =
    JSON.stringify(canonicalTranscriptOrder(input.taskTranscripts.flatMap((item) => item.transcript))) ===
    JSON.stringify(canonicalTranscriptOrder(input.flattenedTaskTranscript))
  const missionSession = sessions.find((row) => String(row.id) === input.missionSessionID)
  const missionMetadata = decodedJSON(missionSession?.metadata)
  const missionSessionValid =
    missionSession?.kind === "mission" &&
    missionMetadata?.mission?.id === input.missionID &&
    missionMetadata?.mission?.productPillar === "work"
  const ownedTaskIDs = tasks
    .filter((row) => {
      const metadata = decodedJSON(row?.metadata)
      return (
        row?.source === "mission" &&
        metadata?.actor === "mission" &&
        metadata?.mission?.id === input.missionID &&
        metadata?.mission?.session_id === input.missionSessionID
      )
    })
    .map((row) => String(row.id))
    .sort()
  const exactOwnedTaskSet = JSON.stringify(ownedTaskIDs) === JSON.stringify(expectedTaskIDs)
  const taskRows = expectedTaskIDs.map((taskID) => tasks.find((row) => String(row.id) === taskID))
  const taskRowsValid = taskRows.every((row) => {
    const metadata = decodedJSON(row?.metadata)
    return (
      row?.source === "mission" &&
      row?.product_pillar === "work" &&
      typeof row.project_id === "string" &&
      row.project_id.length > 0 &&
      row.project_id === missionSession?.project_id &&
      sessions.some((session) => session.id === row.session_id && session.project_id === row.project_id) &&
      metadata?.actor === "mission" &&
      metadata?.mission?.id === input.missionID &&
      metadata?.mission?.session_id === input.missionSessionID &&
      typeof row?.session_id === "string"
    )
  })
  const messageSessionByID = new Map(messageRows.map((row) => [String(row.id), String(row.session_id)]))
  const messagesMatchSnapshot = (
    transcript: TranscriptMessage[],
    allowed: Set<string>,
    surface: "mission" | "task",
    ownerID: string,
  ) => {
    const transcriptIDs = transcript.map((message) => String(message.info?.id ?? "")).sort()
    const snapshotIDs = transcriptSurfaceRows
      .filter((row) => row.surface === surface && String(row.owner_id) === ownerID)
      .map((row) => String(row.message_id))
      .sort()
    return (
      new Set(transcriptIDs).size === transcriptIDs.length &&
      JSON.stringify(transcriptIDs) === JSON.stringify(snapshotIDs) &&
      transcript.every((message) => {
        const id = String(message.info?.id ?? "")
        const sessionID = String(message.info?.sessionID ?? "")
        return id.length > 0 && allowed.has(sessionID) && messageSessionByID.get(id) === sessionID
      })
    )
  }
  const missionMessagesValid = messagesMatchSnapshot(
    input.missionTranscript,
    new Set([input.missionSessionID]),
    "mission",
    input.missionID,
  )
  const taskMessagesValid = input.taskTranscripts.every((item) => {
    const row = tasks.find((candidate) => String(candidate.id) === String(item.task_id))
    return (
      typeof row?.session_id === "string" &&
      messagesMatchSnapshot(
        item.transcript,
        sessionTree(sessions, missionSession?.project_id, row.session_id),
        "task",
        item.task_id,
      )
    )
  })
  const missionInboxIDs = protocolInboxes
    .filter((row) => row.actor === "session" && String(row.actor_id) === input.missionSessionID)
    .map((row) => String(row.id))
    .sort()
  const terminalReceiptByInbox = new Map(
    protocolReceipts.flatMap((row) => {
      const receipt = decodedJSON(row.receipt)
      return receipt?.kind && receipt.kind !== "retry_wait" ? [[String(row.inbox_id), receipt] as const] : []
    }),
  )
  const pendingMissionInboxIDs = missionInboxIDs.filter((id) => !terminalReceiptByInbox.has(id))
  const deadLetterMissionInboxIDs = missionInboxIDs.filter(
    (id) => terminalReceiptByInbox.get(id)?.kind === "dead_letter",
  )
  const invalidTerminalMissionInboxIDs = missionInboxIDs.filter((id) => {
    const receipt = terminalReceiptByInbox.get(id)
    return receipt && receipt.kind !== "session_wake" && receipt.kind !== "dead_letter"
  })
  const unansweredMissionInboxIDs = missionInboxIDs.filter((id) => {
    const receipt = terminalReceiptByInbox.get(id)
    if (receipt?.kind !== "session_wake") return false
    const user = messageRows.find(
      (row) => String(row.id) === String(receipt.message_id) && String(row.session_id) === input.missionSessionID,
    )
    const assistant = messageRows.find(
      (row) =>
        row.role === "assistant" &&
        String(row.session_id) === input.missionSessionID &&
        String(row.parent_id) === String(receipt.message_id),
    )
    return !(
      user &&
      assistant &&
      typeof assistant.time_completed === "number" &&
      !assistant.error_name &&
      assistant.finish !== "error"
    )
  })
  const violations = [
    ...(["session", "engine_task", "message", "protocol_inbox", "protocol_delivery_receipt"].some(
      (table) => missing.has(table) || !Array.isArray(rows[table]),
    ) || !Array.isArray(rows.benchmark_transcript_surface)
      ? ["snapshot_relational_rows_missing"]
      : []),
    ...(input.snapshot?.mission_id === input.missionID &&
    input.snapshot?.mission_session_id === input.missionSessionID &&
    JSON.stringify([...(input.snapshot?.task_ids ?? [])].map(String).sort()) === JSON.stringify(expectedTaskIDs)
      ? []
      : ["snapshot_receipt_identity_mismatch"]),
    ...(missionSessionValid ? [] : ["mission_session_lineage_mismatch"]),
    ...(taskRowsValid && exactOwnedTaskSet ? [] : ["mission_task_creator_lineage_mismatch"]),
    ...(exactTaskTranscriptSet ? [] : ["task_transcript_set_mismatch"]),
    ...(exactFlatten ? [] : ["task_transcript_flatten_mismatch"]),
    ...(missionMessagesValid ? [] : ["mission_message_session_mismatch"]),
    ...(taskMessagesValid ? [] : ["task_message_session_mismatch"]),
    ...(pendingMissionInboxIDs.length === 0 ? [] : ["mission_scheduler_delivery_pending"]),
    ...(deadLetterMissionInboxIDs.length === 0 ? [] : ["mission_scheduler_delivery_dead_letter"]),
    ...(invalidTerminalMissionInboxIDs.length === 0 ? [] : ["mission_scheduler_delivery_invalid_terminal"]),
    ...(unansweredMissionInboxIDs.length === 0 ? [] : ["mission_scheduler_delivery_unanswered"]),
  ]
  return {
    passed: violations.length === 0,
    mission_session_valid: missionSessionValid,
    task_rows_valid: taskRowsValid,
    owned_task_ids: ownedTaskIDs,
    owned_task_set_matches: exactOwnedTaskSet,
    task_transcript_ids: transcriptTaskIDs,
    task_transcript_flatten_matches: exactFlatten,
    mission_messages_valid: missionMessagesValid,
    task_messages_valid: taskMessagesValid,
    mission_scheduler_inbox_ids: missionInboxIDs,
    pending_mission_scheduler_inbox_ids: pendingMissionInboxIDs,
    dead_letter_mission_scheduler_inbox_ids: deadLetterMissionInboxIDs,
    invalid_terminal_mission_scheduler_inbox_ids: invalidTerminalMissionInboxIDs,
    unanswered_mission_scheduler_inbox_ids: unansweredMissionInboxIDs,
    violations,
  }
}

export function auditMissionEvidenceCollections(input: {
  snapshot: Snapshot
  missionSessionID: string
  taskIDs: string[]
  taskBoards: Array<{
    task_id: string
    board: {
      task: Pick<Board["task"], "id" | "sessionID" | "projectID">
      executionProjection: Pick<ActivityBoard["executionProjection"], "taskID" | "occurrences">
      interactions: InteractionEvidence[]
    }
  }>
  taskInteractions: Array<{ task_id: string; interactions: Array<InteractionEvidence> }>
  flattenedInteractions: Array<InteractionEvidence>
  resultInteractions: Array<InteractionEvidence>
  providerLedger: ProviderUsageRow[]
  taskTrace: TraceEvent[]
}) {
  const canonicalInteractions = (items: Array<InteractionEvidence>) =>
    [...items].sort(
      (left, right) =>
        String(left.task_id ?? "").localeCompare(String(right.task_id ?? "")) ||
        String(left.id ?? left.interactionID ?? "").localeCompare(String(right.id ?? right.interactionID ?? "")),
    )
  const taskIDs = [...input.taskIDs].map(String).sort()
  const interactionTaskIDs = input.taskInteractions.map((item) => String(item.task_id)).sort()
  const boardTaskIDs = input.taskBoards.map((item) => String(item.task_id)).sort()
  const fileFlattened = canonicalInteractions(
    input.taskInteractions.flatMap((item) =>
      item.interactions.map((interaction) => ({ ...interaction, task_id: item.task_id })),
    ),
  )
  const boardFlattened = canonicalInteractions(
    input.taskBoards.flatMap((item) =>
      (Array.isArray(item.board?.interactions) ? item.board.interactions : []).map((interaction) => ({
        ...interaction,
        task_id: item.task_id,
      })),
    ),
  )
  const interactionsMatch =
    JSON.stringify(taskIDs) === JSON.stringify(interactionTaskIDs) &&
    JSON.stringify(taskIDs) === JSON.stringify(boardTaskIDs) &&
    JSON.stringify(fileFlattened) === JSON.stringify(canonicalInteractions(input.flattenedInteractions)) &&
    JSON.stringify(fileFlattened) === JSON.stringify(canonicalInteractions(input.resultInteractions)) &&
    JSON.stringify(fileFlattened) === JSON.stringify(boardFlattened)
  const snapshotRows = input.snapshot?.rows ?? {}
  const snapshotLedgerPresent =
    Array.isArray(snapshotRows.provider_usage_event) &&
    !(Array.isArray(input.snapshot?.missing_tables) && input.snapshot.missing_tables.includes("provider_usage_event"))
  const snapshotLedger = (Array.isArray(snapshotRows.provider_usage_event) ? snapshotRows.provider_usage_event : [])
    .filter(
      (row) =>
        row.purpose !== "provider-connectivity" &&
        (!input.snapshot.provider_preflight || row.session_id !== input.snapshot.provider_preflight.sessionID),
    )
    .sort(
      (left, right) =>
        Number(left.occurred_at ?? 0) - Number(right.occurred_at ?? 0) ||
        String(left.id).localeCompare(String(right.id)),
    )
  const ledgerMatches =
    snapshotLedgerPresent &&
    input.providerLedger.length > 0 &&
    JSON.stringify(snapshotLedger) === JSON.stringify(input.providerLedger)
  const sessions = Array.isArray(snapshotRows.session) ? snapshotRows.session : []
  const tasks = Array.isArray(snapshotRows.engine_task) ? snapshotRows.engine_task : []
  const allowedSessions = new Set<string>([input.missionSessionID])
  const missionProject = sessions.find((row) => row.id === input.missionSessionID)?.project_id
  const invalidRoots: string[] = []
  for (const taskID of taskIDs) {
    const saved = tasks.find((row) => row.id === taskID)
    const board = input.taskBoards.find((item) => item.task_id === taskID)?.board
    const root = saved?.session_id
    if (
      !root ||
      !missionProject ||
      saved.project_id !== missionProject ||
      board?.task.id !== taskID ||
      board.task.sessionID !== root ||
      board.task.projectID !== missionProject ||
      board.executionProjection?.taskID !== taskID ||
      !sessions.some((row) => row.id === root && row.project_id === missionProject)
    ) {
      invalidRoots.push(taskID)
      continue
    }
    const tree = sessionTree(sessions, missionProject, root)
    if (
      !board.executionProjection.occurrences.every((row) => tree.has(row.sessionID)) ||
      [...tree].some((id) => allowedSessions.has(id))
    )
      invalidRoots.push(taskID)
    for (const id of tree) allowedSessions.add(id)
  }
  const knownPurposes = new Set(["session", "vcs-commit-message", "metric-judge", "acceptance-translation", "other"])
  const ledgerSessionsMatch = input.providerLedger.every((row) =>
    row.purpose === "session"
      ? typeof row.session_id === "string" && allowedSessions.has(row.session_id)
      : knownPurposes.has(row.purpose) && row.session_id === null && row.agent_id === null,
  )
  const traceSessionIDs = new Set(
    input.taskTrace.map((event) => event.sessionID).filter((value): value is string => typeof value === "string"),
  )
  const taskUsageTraceMatches = input.providerLedger.every(
    (row) =>
      row.purpose !== "session" ||
      row.session_id === input.missionSessionID ||
      (typeof row.session_id === "string" && traceSessionIDs.has(row.session_id)),
  )
  const violations = [
    ...invalidRoots.map((id) => "task_execution_session_lineage_mismatch:" + id),
    ...(interactionsMatch ? [] : ["mission_task_interactions_mismatch"]),
    ...(ledgerMatches ? [] : ["provider_ledger_snapshot_mismatch"]),
    ...(ledgerSessionsMatch ? [] : ["provider_ledger_session_lineage_mismatch"]),
    ...(taskUsageTraceMatches ? [] : ["task_provider_usage_trace_coverage_mismatch"]),
  ]
  return {
    passed: violations.length === 0,
    interactions_match: interactionsMatch,
    provider_ledger_snapshot_matches: ledgerMatches,
    provider_ledger_session_lineage_matches: ledgerSessionsMatch,
    task_provider_usage_trace_coverage_matches: taskUsageTraceMatches,
    traced_task_session_ids: [...traceSessionIDs].sort(),
    allowed_session_ids: [...allowedSessions].sort(),
    violations,
  }
}

/** Workflow choices belong to individual dispatches. A Task can use more than one. */
export function missionWorkflowEvidence(tasks: Array<{ task_id: string; board: Pick<ActivityBoard, "artifacts"> }>) {
  const workflowBindings = tasks.flatMap(({ task_id, board }) =>
    board.artifacts
      .filter((artifact) => artifact.kind === "dispatch_lineage")
      .map((artifact) => {
        const { dispatch_id, workflow_binding } = z
          .object({
            dispatch_id: z.string(),
            workflow_binding: z.looseObject({ kind: z.string(), workflow_id: z.string().optional() }),
          })
          .parse(artifact.payload)
        if (artifact.taskID !== task_id || !dispatch_id || !workflow_binding) {
          throw new Error(`Incomplete dispatch workflow evidence for Task ${task_id}`)
        }
        return { task_id, dispatch_id, workflow_binding }
      }),
  )
  const selectedWorkflowIDs = workflowBindings.map(({ task_id, dispatch_id, workflow_binding }) => ({
    task_id,
    dispatch_id,
    workflow_id: workflow_binding.kind === "virtual_workflow" ? workflow_binding.workflow_id : null,
  }))
  return { workflowBindings, selectedWorkflowIDs }
}

function sessionTree(
  sessions: NonNullable<NonNullable<Snapshot["rows"]>["session"]>,
  projectID: string | undefined,
  rootID: string,
) {
  const result = new Set([rootID])
  let changed = true
  while (changed) {
    changed = false
    for (const row of sessions) {
      if (row.project_id === projectID && result.has(String(row.parent_id)) && !result.has(String(row.id))) {
        result.add(String(row.id))
        changed = true
      }
    }
  }
  return result
}
