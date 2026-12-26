import { sliceUtf16 } from "@/util/utf8"
import { reviewJudgment } from "./review-judgment"
import { Log } from "@/util/log"
import { canonicalWireSha256 } from "@/util/canonical-digest"
import { diagnosticExcerpt } from "@/util/utf8"

const log = Log.create({ service: "workbench.board" })
import {
  listCurrentGoals,
  listTaskRows,
  resolveCurrentGoalMembershipContext,
  viewTask,
  viewInteraction,
  viewBuildHostObservationArtifact,
  findTask,
  type ArtifactRow,
  type TaskRow,
  listInteractions,
} from "@/engine/store"
import {
  EngineArtifactTable,
  EngineChannelBindingTable,
  EngineGoalTable,
  EngineInteractionRequestTable,
  EngineProgressSnapshotTable,
  EngineTaskTable,
} from "@/engine"
import { ProtocolEventTable, protocolEventBelongsToTask } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { Database, and, desc, eq, getColumns, inArray, sql } from "@/storage/db"
import { INCIDENT_INDEX, INCIDENT_MESSAGE_LIMIT, INCIDENT_PAYLOAD_SQL } from "@/storage/migrations/incident-index-v25"
import { CONVERSATION_TAIL_MESSAGE_LIMIT, conversationExecutionWindow } from "@/conversation/history-window"
import { timelineOrderKey } from "@/timeline/order"
import { compileBrief } from "./brief"
import { Project } from "@/project/project"
import {
  listTaskConversationAgentSessions,
  sessionInvocationTopologyForTask,
  taskExecutionProjectionForTask,
  type ConversationAgentSessionLedgerRow,
} from "@/orchestrator/task-event"
import { parseAcceptanceSpecs } from "@/acceptance/types"
import { requirementIDsFromAcceptanceSpecs } from "@/requirements/traceability"
import { ArchitectContractGraphSchema } from "@/architect/contract-graph"
import type { RequirementSet } from "@/requirements/types"
import { deriveDeliverySliceFacts } from "./delivery-slice-facts"
import { parseDispatchLineagePayload } from "@/engine/dispatch-lineage-facts"
import { IntegrityReviewArtifactPayloadSchema } from "@/integrity/review-artifact"
import { VisualReviewArtifactPayloadSchema } from "@/visual-qa/persist"
import { FactCheckReviewArtifactSchema } from "@/fact-check/schema"
import { parseProcessRecoveryFactContext } from "@/engine/process-recovery-fact"
import { projectTaskTeamSnapshot } from "@/engine/team-collaboration"
import { StreamRequestIdentity } from "@/session/stream-request"

const BOARD_HISTORY_LIMIT = 256
const CONTROL_BOARD_BYTES = 1024 * 1024
const BOARD_SUMMARY_LIMIT = 4000
const BOARD_ARTIFACT_STRING_LIMIT = 1200
const BOARD_ARTIFACT_ARRAY_LIMIT = 8
const BOARD_ARTIFACT_OBJECT_DEPTH_LIMIT = 3

function artifactPayloadRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {}
}

function boardVersion(digest: string) {
  return `W/"task-board-v1:${digest}"`
}

function versionedBoard<T extends object>(projection: T) {
  const digest = canonicalWireSha256("opencorvus.task-board-json.v1", projection)
  return { ...projection, snapshotVersion: boardVersion(digest) }
}

function artifactMetadata(item: Pick<ArtifactRow, "id" | "task_id" | "catalog_revision" | "payload_sha256" | "kind" | "label" | "time_created" | "time_updated">) {
  return {
    id: item.id,
    taskID: item.task_id,
    locator: {
      source: "engine_artifact" as const,
      artifact_id: item.id,
      catalog_revision: item.catalog_revision,
      expected_sha256: item.payload_sha256,
    },
    kind: item.kind,
    label: item.label,
    time: {
      created: item.time_created,
      updated: item.time_updated,
    },
  }
}

export function compileBoard(input: { taskID: string }) {
  const { artifacts, ...board } = Database.readSnapshot(() =>
    buildBoard(input.taskID, listTaskConversationAgentSessions(input.taskID), "control"),
  )
  const entries = artifacts.map(item => ({
    ...artifactMetadata(item),
    payload: undefined as Record<string, unknown> | undefined,
  }))
  const projection = {
    ...board,
    executionProjection: {
      ...board.executionProjection,
      stopBoundaries: board.executionProjection.stopBoundaries.slice(-BOARD_HISTORY_LIMIT),
      occurrences: conversationExecutionWindow(board.executionProjection.occurrences)
        .filter((item, index, all) => index >= all.length - BOARD_HISTORY_LIMIT || item.latest?.status.type !== "terminal")
        .map(item => ({ ...item, events: item.events.slice(-CONVERSATION_TAIL_MESSAGE_LIMIT) })),
    },
    artifacts: entries,
  }
  // Reserve the wire cost of current state, including the fixed-width version.
  // Shed oldest history before considering optional artifact previews.
  let remaining = CONTROL_BOARD_BYTES - Buffer.byteLength(JSON.stringify({
    ...projection, snapshotVersion: boardVersion("0".repeat(64)),
  }))
  const execution = projection.executionProjection
  for (const history of [
    ...execution.occurrences.map(item => item.events),
    execution.stopBoundaries,
    projection.channels,
    projection.processIncidents,
    entries,
  ]) {
    if (remaining >= 0) break
    let count = 0
    while (remaining < 0 && count < history.length) {
      remaining += Buffer.byteLength(JSON.stringify(history[count])) + Number(count + 1 < history.length)
      count++
    }
    history.splice(0, count)
  }
  // Preserve every active execution and pending interaction even under history pressure.
  function retainCurrent<T>(items: T[], current: (item: T) => boolean) {
    let length = items.length
    return items.filter(item => {
      if (remaining >= 0 || current(item)) return true
      remaining += Buffer.byteLength(JSON.stringify(item)) + Number(--length > 0)
      return false
    })
  }
  if (remaining < 0) {
    execution.occurrences = retainCurrent(execution.occurrences, item => item.latest?.status.type !== "terminal")
    projection.interactions = retainCurrent(projection.interactions, item => item.status === "pending")
  }
  if (remaining < 0) throw new RangeError(`Task ${input.taskID} current board state exceeds ${CONTROL_BOARD_BYTES} bytes`)
  const removed = artifacts.length - entries.length
  const firstPreview = Math.max(removed, artifacts.length - CONVERSATION_TAIL_MESSAGE_LIMIT)
  for (let i = artifacts.length - 1; i >= firstPreview && remaining > 0; i--) {
    const item = artifacts[i]!
    const payload = item.kind === "build_host_observation"
      ? compactBuildObservationPayload(item)
      : compactArtifactPayload(item.kind, item.payload)
    if (!payload) continue
    const cost = ',"payload":'.length + Buffer.byteLength(JSON.stringify(payload))
    if (cost > remaining) continue
    entries[i - removed]!.payload = payload as Record<string, unknown>
    remaining -= cost
  }
  return versionedBoard(projection)
}

function recentArtifactIDs(db: Database.TxOrDb, taskID: string, limit = CONVERSATION_TAIL_MESSAGE_LIMIT) {
  const a = EngineArtifactTable
  return db.select({ id: a.id }).from(a).where(eq(a.task_id, taskID))
    .orderBy(desc(a.time_created), desc(a.id)).limit(limit)
}

/** Conversation refreshes never materialize the control board's diagnostic payloads. */
export function compileConversationBoard(taskID: string) {
  return Database.readSnapshot(() => {
    const sessions = listTaskConversationAgentSessions(taskID)
    const { artifacts, executionProjection, ...fields } = buildBoard(taskID, sessions, "conversation")
    const a = EngineArtifactTable
    const recent = Database.use(db => db.select({
      id: a.id, task_id: a.task_id, kind: a.kind, label: a.label,
      catalog_revision: a.catalog_revision, payload_sha256: a.payload_sha256,
      time_created: a.time_created, time_updated: a.time_updated,
    }).from(a).where(inArray(a.id, recentArtifactIDs(db, taskID)))
      .orderBy(desc(a.time_created), desc(a.id)).all())
    const board = versionedBoard({
      ...fields,
      artifacts: recent.reverse().map(artifactMetadata),
      buildObservations: artifacts.filter(item => item.kind === "build_host_observation").map(item => {
        const observation = viewBuildHostObservationArtifact(item)
        return {
          id: item.id, session_id: observation.session_id, task_id: observation.task_id,
          contribution_commit_ref: observation.commit_ref, published_commit_ref: observation.published_commit_ref,
          diff_base_ref: observation.diff_base_ref, diff_head_ref: observation.diff_head_ref, diffs: observation.diffs,
        }
      }),
      executionProjection: {
        ...executionProjection,
        total: executionProjection.occurrences.length,
        occurrences: conversationExecutionWindow(executionProjection.occurrences).map(({ events, ...summary }) => summary),
      },
    })
    return { board, executionProjection, agentSessions: sessions }
  })
}

function readTaskFacts(
  task: TaskRow,
  directory: string,
  agentSessions: readonly ConversationAgentSessionLedgerRow[],
  purpose: "control" | "conversation",
) {
  const goals = listCurrentGoals(task.id)
  const artifacts = Database.use((db) => {
    const a = EngineArtifactTable
    const facts = inArray(a.kind, [
      "dispatch_lineage", "integrity_review", "visual_review", "fact_check_review",
      "build_host_observation", "requirement_set", "architect_contract_graph",
    ])
    // Keep every fact required by goal/review derivation, even outside the preview window.
    const payload = purpose === "conversation" ? a.payload
      : sql`CASE WHEN ${facts} OR (${a.kind} != 'task-infrastructure-error'
          AND ${inArray(a.id, recentArtifactIDs(db, task.id))}) THEN ${a.payload} END`.mapWith(a.payload)
    return db.select({ ...getColumns(a), payload }).from(a)
      .where(and(eq(a.task_id, task.id), purpose === "conversation" ? facts : sql`(${facts} OR ${inArray(a.id, recentArtifactIDs(db, task.id, BOARD_HISTORY_LIMIT))})`))
      .orderBy(a.time_created, a.id).all()
  })
  const executionProjection = taskExecutionProjectionForTask(task.id, { sessions: agentSessions })
  return {
    goals, artifacts,
    fields: {
      task: viewTask(task, { directory }),
      sessionInvocationTopology: sessionInvocationTopologyForTask(task.id, { sessions: agentSessions }),
      executionProjection,
      ...buildGoalFields(task, goals, artifacts, executionProjection),
    },
  }
}

export function readTaskStatusFacts(task: TaskRow, directory: string) {
  return readTaskFacts(task, directory, listTaskConversationAgentSessions(task.id), "control").fields
}

function buildBoard(taskID: string, agentSessions: readonly ConversationAgentSessionLedgerRow[], purpose: "control" | "conversation") {
  const task = findTask(taskID)
  if (!task) throw new Error(`Task not found: ${taskID}`)
  const { goals, artifacts, fields } = readTaskFacts(task, taskDirectory(task), agentSessions, purpose)
  const { executionProjection } = fields
  const incidents = readInfrastructureIncidents(task.id)
  if (purpose === "control") {
    const recent = new Map(artifacts.slice(-CONVERSATION_TAIL_MESSAGE_LIMIT).map(item => [item.id, item]))
    for (const row of incidents) {
      const item = recent.get(row.id)
      if (item) item.payload = row.payload
    }
  }
  const lastSequence = latestTaskProtocolSequence(task.id)
  const interactions = listInteractions(task.id).toReversed()
  const brief = compileBrief(task, goals)
  const bindings = Database.use((db) =>
    db
      .select()
      .from(EngineChannelBindingTable)
      .where(eq(EngineChannelBindingTable.task_id, task.id))
      .orderBy(desc(EngineChannelBindingTable.time_created), desc(EngineChannelBindingTable.id))
      .limit(CONVERSATION_TAIL_MESSAGE_LIMIT).all().reverse(),
  )
  const pendingInteractions = interactions.filter((item) => item.status === "pending")
  const currentFailure = boardFailure({
    task,
    interactions: pendingInteractions,
  })
  const overview = boardOverview({
    task,
    pendingInteractions,
    currentFailure,
    executionProjection,
  })

  // lastSequence: must use the same sequence space as protocol_event.seq
  // (auto-incrementing integer), NOT timestamps. The panel's monotonic guard
  // compares this against SSE event.sequence — mismatched number spaces
  // would cause ALL SSE events to be silently discarded.
  const teamSnapshot = projectTaskTeamSnapshot(task.id, { messageLimit: 50 })
  const hasTeamData =
    teamSnapshot.members.length > 0 || teamSnapshot.board.items.length > 0 || teamSnapshot.messages.length > 0
  const project = Project.get(task.project_id)
  return {
    lastSequence,
    artifacts: purpose === "control" ? artifacts.slice(-BOARD_HISTORY_LIMIT) : artifacts,
    ...fields,
    ...(hasTeamData ? { team: teamSnapshot } : {}),
    project: project
      ? {
          id: project.id,
          name: project.name,
          worktree: project.worktree,
        }
      : undefined,
    interactions: interactions.filter((item, index) =>
      item.status === "pending" || index >= interactions.length - CONVERSATION_TAIL_MESSAGE_LIMIT,
    ).map(viewInteraction),
    channels: bindings.map((item) => ({
      id: item.id,
      platform: item.platform,
      channel: item.channel,
      thread: item.thread,
      payload: item.payload ?? undefined,
      time: {
        created: item.time_created,
        updated: item.time_updated,
      },
    })),
    processIncidents: taskProcessIncidents(task.id, executionProjection, incidents),
    overview,
    brief: {
      content: brief.content,
      updated_at: brief.updatedAt ?? task.time_updated,
    },
  }
}

function taskDirectory(task: TaskRow) {
  return listTaskRows([task])[0]?.directory ?? ""
}

function latestTaskProtocolSequence(taskID: string) {
  return Database.use(
    (db) =>
      db
        .select({ seq: sql<number>`coalesce(max(seq), 0)` })
        .from(ProtocolEventTable)
        .where(protocolEventBelongsToTask(taskID))
        .get()?.seq ?? 0,
  )
}

function readInfrastructureIncidents(taskID: string) {
  const a = EngineArtifactTable
  return Database.use(db => db.select({
    id: sql<string>`${a.id}`,
    payload: sql.raw(INCIDENT_PAYLOAD_SQL).mapWith(a.payload),
    timeCreated: sql<number>`${a.time_created}`,
  }).from(sql`${a} INDEXED BY ${sql.raw(INCIDENT_INDEX)}`)
    .where(sql`${a.task_id} = ${taskID} AND ${a.kind} = 'task-infrastructure-error'`)
    .orderBy(desc(a.time_created), desc(a.id)).limit(BOARD_HISTORY_LIMIT).all().reverse())
}

function taskProcessIncidents(
  taskID: string,
  executionProjection: ReturnType<typeof taskExecutionProjectionForTask>,
  infrastructureRows: ReturnType<typeof readInfrastructureIncidents>,
) {
  const streamRows = ProtocolStore.listTaskScopedEventRowsByType(taskID, "session.error", {
    order: "emitted_desc",
    limit: BOARD_HISTORY_LIMIT,
  }).map((row) => ({
    eventID: row.id,
    sessionID: row.session_id,
    emittedAt: row.emitted_at,
    payload: row.payload,
  }))
  const streamIncidents = streamRows.map((row) => {
    if (!row.sessionID) throw new Error(`Task ${taskID} process incident ${row.eventID} has no Session identity`)
    const payload = artifactPayloadRecord(row.payload)
    const error = artifactPayloadRecord(payload.error)
    const errorData = artifactPayloadRecord(error.data)
    const occurrence = artifactPayloadRecord(payload.failureOccurrence)
    const errorName = typeof error.name === "string" ? error.name.trim() : ""
    if (!errorName) throw new Error(`Task ${taskID} process incident ${row.eventID} has no canonical error name`)
    const message = [payload.summary, error.message, errorData.message].find(
      (value): value is string => typeof value === "string" && value.trim().length > 0,
    )
    const assistantMessageID =
      typeof occurrence.assistant_message_id === "string" && occurrence.assistant_message_id.trim()
        ? occurrence.assistant_message_id
        : undefined
    return {
      id: row.eventID,
      source: "session_stream" as const,
      sessionID: row.sessionID,
      ...(payload.streamRequest !== undefined
        ? { streamRequest: StreamRequestIdentity.parse(payload.streamRequest) }
        : {}),
      errorName,
      ...(message ? { message: diagnosticExcerpt(message, INCIDENT_MESSAGE_LIMIT) } : {}),
      ...(assistantMessageID ? { assistantMessageID } : {}),
      emittedAt: row.emittedAt,
    }
  })
  const recoveryInputMessageIDs = new Set<string>()
  const infrastructureIncidents = infrastructureRows.map((row) => {
    const payload = artifactPayloadRecord(row.payload)
    const operation = typeof payload.operation === "string" ? payload.operation : "infrastructure"
    const errorName = typeof payload.errorName === "string" ? payload.errorName : "InfrastructureError"
    const base = {
      id: row.id,
      source: "infrastructure" as const,
      ...(typeof payload.sessionID === "string" ? { sessionID: payload.sessionID } : {}),
      errorName,
      message: typeof payload.reason === "string" ? `${operation}: ${payload.reason}` : operation,
      emittedAt: row.timeCreated,
    }
    // The board is a read-only rendering of history. One artifact this build
    // cannot interpret — an older writer's shape, a future writer's shape —
    // must degrade to a plain incident row, never take the whole Task view
    // down: an uninterpretable detail is information, an HTTP 500 is a
    // locked-out Task.
    try {
      const isRecovery =
        operation === "handoff-process-owned-task-execution" || operation === "recover-interrupted-task-execution"
      const recovery = isRecovery ? parseProcessRecoveryFactContext(payload.context, row.id) : undefined
      const affectedExecutions = recovery?.affected_subjects.map((subject) => {
        if (subject.kind !== "affected_created_session") recoveryInputMessageIDs.add(subject.input_message_id)
        return {
          sessionID: subject.session_id,
          ...(subject.kind !== "affected_created_session" ? { inputMessageID: subject.input_message_id } : {}),
        }
      })
      return {
        ...base,
        ...(recovery?.physical_evidence.kind === "managed_process_occurrence"
          ? { processOccurrenceID: recovery.physical_evidence.process_occurrence_id }
          : {}),
        ...(affectedExecutions ? { affectedExecutions } : {}),
      }
    } catch (error) {
      log.warn("Task incident artifact could not be interpreted; rendering it degraded", {
        taskID,
        artifactID: row.id,
        error,
      })
      return {
        ...base,
        errorName: "UnparseableIncidentArtifact",
        message: `${base.message} (context not interpretable by this build)`,
      }
    }
  })
  const lifecycleIncidents = executionProjection.occurrences.flatMap((occurrence) => {
    if (recoveryInputMessageIDs.has(occurrence.inputMessageID)) return []
    const latest = occurrence.latest
    if (
      !latest ||
      latest.status.type !== "terminal" ||
      (latest.status.reason !== "error" && latest.status.reason !== "aborted")
    ) {
      return []
    }
    return [
      {
        id: latest.eventID,
        source: "execution_lifecycle" as const,
        sessionID: occurrence.sessionID,
        inputMessageID: occurrence.inputMessageID,
        errorName: latest.status.reason === "aborted" ? "ExecutionAborted" : "ExecutionError",
        ...(latest.status.error ? { message: diagnosticExcerpt(latest.status.error, INCIDENT_MESSAGE_LIMIT) } : {}),
        emittedAt: latest.emittedAt,
      },
    ]
  })
  const assistantIDs = streamIncidents.flatMap(row => row.assistantMessageID ? [row.assistantMessageID] : [])
  const recovered = new Set<string>()
  if (assistantIDs.length && recoveryInputMessageIDs.size) {
    const rows = Database.use(db => db.all<{ assistantID: string; sessionID: string; inputID: string }>(sql`
      WITH RECURSIVE owners(assistantID, sessionID, id, role, parent) AS (
        SELECT id, session_id, id, json_extract(data, '$.role'), json_extract(data, '$.parentID')
        FROM message WHERE id IN (SELECT value FROM json_each(${JSON.stringify(assistantIDs)}))
        UNION
        SELECT o.assistantID, o.sessionID, m.id, json_extract(m.data, '$.role'), json_extract(m.data, '$.parentID')
        FROM owners o JOIN message m ON m.id = o.parent AND m.session_id = o.sessionID
        WHERE o.role = 'assistant'
      )
      SELECT assistantID, sessionID, id AS inputID FROM owners WHERE role = 'user'
    `))
    for (const row of rows) {
      if (recoveryInputMessageIDs.has(row.inputID)) recovered.add(`${row.sessionID}\0${row.assistantID}`)
    }
  }
  const independentStreamIncidents = streamIncidents.filter(incident =>
    !incident.assistantMessageID || !recovered.has(`${incident.sessionID}\0${incident.assistantMessageID}`))
  return [...independentStreamIncidents, ...infrastructureIncidents, ...lifecycleIncidents].sort(
    (left, right) => left.emittedAt - right.emittedAt || left.id.localeCompare(right.id),
  ).slice(-BOARD_HISTORY_LIMIT)
}

export function clipBoard(input: string) {
  if (input.length <= BOARD_SUMMARY_LIMIT) return input
  return `${sliceUtf16(input, 0, BOARD_SUMMARY_LIMIT)}\n...[truncated]`
}

export function clipArtifactString(input: string) {
  if (input.length <= BOARD_ARTIFACT_STRING_LIMIT) return input
  const retained = sliceUtf16(input, 0, BOARD_ARTIFACT_STRING_LIMIT)
  return `${retained}\n...[truncated ${input.length - retained.length} chars]`
}

function compactArtifactValue(input: unknown, depth = 0): unknown {
  if (typeof input === "string") return clipArtifactString(input)
  if (input == null || typeof input !== "object") return input
  if (Array.isArray(input)) {
    const items = input.slice(0, BOARD_ARTIFACT_ARRAY_LIMIT).map((item) => compactArtifactValue(item, depth + 1))
    if (input.length <= BOARD_ARTIFACT_ARRAY_LIMIT) return items
    return {
      items,
      truncated: true,
      total: input.length,
    }
  }
  if (depth >= BOARD_ARTIFACT_OBJECT_DEPTH_LIMIT) {
    return {
      truncated: true,
      keys: Object.keys(input as Record<string, unknown>).slice(0, BOARD_ARTIFACT_ARRAY_LIMIT),
    }
  }
  return Object.fromEntries(
    Object.entries(input as Record<string, unknown>).map(([key, value]) => [
      key,
      compactArtifactValue(value, depth + 1),
    ]),
  )
}

function compactArtifactPayload(kind: string, input: unknown) {
  if (!input || typeof input !== "object") return undefined
  const item = input as Record<string, unknown>
  if (kind === "log") {
    return {
      command: typeof item.command === "string" ? item.command : undefined,
      code: typeof item.code === "number" ? item.code : undefined,
      output: typeof item.output === "string" ? clipBoard(item.output) : undefined,
    }
  }
  return compactArtifactValue(item)
}

function compactBuildObservationPayload(row: typeof EngineArtifactTable.$inferSelect) {
  const observation = viewBuildHostObservationArtifact(row)
  return {
    task_id: observation.task_id,
    session_id: observation.session_id,
    final_message_id: observation.final_message_id,
    execution_mode: observation.execution_mode,
    contribution_commit_ref: observation.commit_ref,
    published_commit_ref: observation.published_commit_ref,
    primary_base_commit_ref: observation.primary_base_commit_ref,
    primary_terminal_commit_ref: observation.primary_terminal_commit_ref,
    diff_base_ref: observation.diff_base_ref,
    diff_head_ref: observation.diff_head_ref,
    diffs: observation.diffs,
    observed_artifact_locators: observation.observed_artifact_locators,
    source_artifact_locators: observation.source_artifact_locators,
  }
}

function boardFailure(input: {
  task: TaskRow
  interactions: Array<typeof EngineInteractionRequestTable.$inferSelect>
}) {
  const interaction = input.interactions[0]
  if (interaction) {
    return {
      source: "interaction" as const,
      title: interaction.title ?? "Interaction requires attention",
      summary:
        input.interactions.length > 1
          ? `${clipBoard(interaction.body ?? "")}\n\n${input.interactions.length} pending interactions need attention.`
          : clipBoard(interaction.body ?? ""),
      checks: undefined,
    }
  }
  return undefined
}

function boardOverview(input: {
  task: TaskRow
  pendingInteractions: Array<typeof EngineInteractionRequestTable.$inferSelect>
  currentFailure:
    | {
        source: "task" | "interaction"
        title: string
        summary: string
      }
    | undefined
  executionProjection: ReturnType<typeof taskExecutionProjectionForTask>
}) {
  const running = input.task.activity_status === "running"
  const stopping = input.task.stopping
  const headline =
    input.pendingInteractions.length > 0
      ? "Waiting on human input"
      : stopping
        ? "Stopping active work"
        : running
          ? "Task is actively progressing"
          : "Ready for follow-up"
  const activeExecutionCount = input.executionProjection.occurrences.filter(
    (occurrence) => occurrence.latest?.status.type === "streaming" || occurrence.latest?.status.type === "retry",
  ).length
  const summary =
    input.pendingInteractions.length > 0
      ? `${input.pendingInteractions.length} interaction${input.pendingInteractions.length > 1 ? "s" : ""} need attention before the task can continue.`
      : stopping
        ? "Stopping the current execution wave."
        : activeExecutionCount > 0
          ? `${activeExecutionCount} execution occurrence${activeExecutionCount > 1 ? "s are" : " is"} currently active.`
          : running
            ? "Task is processing the current instruction."
            : "Task is idle and ready for your next message."
  const nextStep =
    input.pendingInteractions.length > 0
      ? {
          kind: "resolve_blocker" as const,
          title: "Resolve the pending interaction",
          detail: "Reply to the permission or question request to unblock the task.",
        }
      : running || stopping
        ? {
            kind: "observe" as const,
            title: "Monitor active execution",
            detail: "Watch progress, handle blockers quickly, and keep follow-up instructions concise.",
          }
        : {
            kind: "message" as const,
            title: "Add the next instruction",
            detail: "Send a follow-up message to continue working in this task.",
          }

  return {
    headline,
    summary,
    currentFailure: input.currentFailure,
    nextStep,
    controls: {
      canCancel: running || stopping,
    },
  }
}

type ReviewAssociationProjection = {
  deliverySliceRevisionIDs: string[]
  judgment: "accepted" | "rejected" | "inconclusive"
}

function reviewAssociationProjection(
  artifact: ArtifactRow,
  dispatches: Array<{ sessionID: string; deliverySliceRevisionIDs: string[] }>,
): ReviewAssociationProjection | undefined {
  if (artifact.kind === "integrity_review") {
    const payload = IntegrityReviewArtifactPayloadSchema.parse(artifact.payload)
    const judgment =
      reviewJudgment("integrity_review",payload.verdict)
    return { deliverySliceRevisionIDs: payload.goal_ids, judgment }
  }
  if (artifact.kind === "visual_review") {
    const payload = VisualReviewArtifactPayloadSchema.parse(artifact.payload)
    const judgment =
      reviewJudgment("visual_review",payload.review.accepted)
    return { deliverySliceRevisionIDs: payload.goal_ids, judgment }
  }
  if (artifact.kind === "fact_check_review") {
    const payload = FactCheckReviewArtifactSchema.parse(artifact.payload)
    const deliverySliceRevisionIDs = dispatches
      .filter((dispatch) => dispatch.sessionID === payload.fact_check_session_id)
      .flatMap((dispatch) => dispatch.deliverySliceRevisionIDs)
    const judgment =
      reviewJudgment("fact_check_review",payload.review.overall_verdict)
    return { deliverySliceRevisionIDs: [...new Set(deliverySliceRevisionIDs)], judgment }
  }
  return undefined
}

function normalizedBoardPath(input: string) {
  return input
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/^\/+|\/+$/g, "")
}

function ownedPathContainsFile(ownedPaths: readonly string[], file: string) {
  const normalizedFile = normalizedBoardPath(file)
  return ownedPaths.some((ownedPath) => {
    const normalizedOwnedPath = normalizedBoardPath(ownedPath)
    if (normalizedOwnedPath === ".") return normalizedFile.length > 0
    return (
      normalizedOwnedPath.length > 0 &&
      (normalizedFile === normalizedOwnedPath || normalizedFile.startsWith(`${normalizedOwnedPath}/`))
    )
  })
}

function buildGoalFields(
  task: TaskRow,
  goals: Array<typeof EngineGoalTable.$inferSelect>,
  artifacts: ArtifactRow[],
  executionProjection: ReturnType<typeof taskExecutionProjectionForTask>,
) {
  const membership = resolveCurrentGoalMembershipContext(task.id)
  const identityByRevisionID = new Map(membership.goals.map((context) => [context.deliverySliceRevisionID, context]))
  const activeExecutionSessionIDs = new Set(
    executionProjection.occurrences
      .filter((occurrence) => occurrence.latest?.status.type !== "terminal")
      .map((occurrence) => occurrence.sessionID),
  )
  const dispatchLineages = artifacts
    .filter((artifact) => artifact.kind === "dispatch_lineage")
    .map((artifact) => ({
      artifact,
      payload: parseDispatchLineagePayload(artifact.payload, artifact.id),
    }))
  const taskWorkflowDispatches = dispatchLineages.map((lineage) => ({
    artifactID: lineage.artifact.id,
    sessionID: lineage.payload.child_session_id,
    deliverySliceRevisionIDs: lineage.payload.delivery_slice_revision_ids,
  }))
  const reviewProjections = artifacts.flatMap((artifact) => {
    const projection = reviewAssociationProjection(artifact, taskWorkflowDispatches)
    return projection ? [{ artifact, projection }] : []
  })
  const buildObservations = artifacts
    .filter((artifact) => artifact.kind === "build_host_observation")
    .map((artifact) => viewBuildHostObservationArtifact(artifact))
  const contributionForRevision = (deliverySliceRevisionID: string, ownedPaths: readonly string[]) => {
    const subjectSessionIDs = new Set(
      taskWorkflowDispatches
        .filter((dispatch) => dispatch.deliverySliceRevisionIDs.includes(deliverySliceRevisionID))
        .map((dispatch) => dispatch.sessionID),
    )
    const observations = buildObservations.filter(
      (observation) =>
        observation.session_id &&
        subjectSessionIDs.has(observation.session_id) &&
        observation.diffs.some((diff) => ownedPathContainsFile(ownedPaths, diff.file)),
    )
    const filesByPath = new Map<
      string,
      { file: string; status: string; additions: number; deletions: number; isBinary: boolean }
    >()
    for (const observation of observations) {
      for (const diff of observation.diffs) {
        if (!ownedPathContainsFile(ownedPaths, diff.file)) continue
        filesByPath.set(normalizedBoardPath(diff.file), {
          file: diff.file,
          status: diff.status,
          additions: diff.additions,
          deletions: diff.deletions,
          isBinary: diff.is_binary,
        })
      }
    }
    return {
      observationArtifactIDs: observations.map((observation) => observation.id),
      sessionIDs: [
        ...new Set(observations.flatMap((observation) => (observation.session_id ? [observation.session_id] : []))),
      ],
      files: [...filesByPath.values()].sort((left, right) => left.file.localeCompare(right.file)),
      contributionCommitRefs: [
        ...new Set(observations.flatMap((observation) => (observation.commit_ref ? [observation.commit_ref] : []))),
      ],
      publishedCommitRefs: [
        ...new Set(
          observations.flatMap((observation) =>
            observation.published_commit_ref ? [observation.published_commit_ref] : [],
          ),
        ),
      ],
      diffRefs: observations.flatMap((observation) =>
        observation.diff_base_ref && observation.diff_head_ref
          ? [{ base: observation.diff_base_ref, head: observation.diff_head_ref }]
          : [],
      ),
    }
  }
  const factsForRevision = (deliverySliceRevisionID: string) => {
    const subjectDispatches = taskWorkflowDispatches.filter((dispatch) =>
      dispatch.deliverySliceRevisionIDs.includes(deliverySliceRevisionID),
    )
    const activeSessionIDs = subjectDispatches
      .filter((dispatch) => activeExecutionSessionIDs.has(dispatch.sessionID))
      .map((dispatch) => dispatch.sessionID)
    const applicableDispatchArtifactIDs = new Set(subjectDispatches.map((dispatch) => dispatch.artifactID))
    const scopedReviewProjections = reviewProjections.filter(({ projection }) =>
      projection.deliverySliceRevisionIDs.includes(deliverySliceRevisionID),
    )
    const scopedArtifacts = [
      ...artifacts.filter((artifact) => applicableDispatchArtifactIDs.has(artifact.id)),
      ...scopedReviewProjections.map(({ artifact }) => artifact),
    ]
    const reviewAssociations = scopedReviewProjections.map(({ artifact, projection }) => ({
      artifactID: artifact.id,
      deliverySliceRevisionID,
      judgment: projection.judgment,
    }))
    return deriveDeliverySliceFacts({
      deliverySliceRevisionID,
      associatedSessionIDs: subjectDispatches.map((dispatch) => dispatch.sessionID),
      activeSessionIDs,
      evidenceArtifactIDs: scopedArtifacts.map((artifact) => artifact.id),
      reviewAssociations,
    })
  }
  const boardGoals = goals.map((goal) => {
    const identity = identityByRevisionID.get(goal.id)
    if (!identity) throw new Error(`Current Delivery Slice revision ${goal.id} has no membership identity`)
    return {
      goalID: goal.id,
      deliverySliceID: identity.deliverySliceID,
      deliverySliceRevisionID: identity.deliverySliceRevisionID,
      revision: identity.revision,
      ...(identity.priorRevisionID ? { priorRevisionID: identity.priorRevisionID } : {}),
      orderKey: timelineOrderKey({
        domain: "board_goal",
        time: goal.time_created,
        id: goal.id,
      }),
      goalTitle: goal.title,
      goalObjective: goal.objective?.trim() ? goal.objective.trim() : undefined,
      kind: goal.kind,
      ownedPaths: goal.owned_paths,
      ...factsForRevision(goal.id),
      contribution: contributionForRevision(goal.id, goal.owned_paths),
      orderIndex: goal.order_index,
      acceptanceSpecs: parseAcceptanceSpecs(goal.acceptance_specs, `engine_goal ${goal.id}.acceptance_specs`),
      priority: (goal.priority ?? "blocking") as "blocking" | "advisory",
    }
  })
  return {
    goals: boardGoals,
    requirements: buildRequirementSetRequirements(artifacts, goals),
    architect: buildArchitectSummary(artifacts),
  }
}

function buildRequirementSetRequirements(
  artifacts: ArtifactRow[],
  goals: Array<Pick<typeof EngineGoalTable.$inferSelect, "id" | "requirement_set_artifact_id" | "acceptance_specs">>,
) {
  return artifacts
    .filter((artifact) => artifact.kind === "requirement_set")
    .flatMap((artifact) => {
      const requirementSet = artifact.payload as unknown as RequirementSet
      return requirementSet.requirements.map((requirement) => {
        const claimingGoals = goals.filter(
          (goal) =>
            goal.requirement_set_artifact_id === artifact.id &&
            requirementIDsFromAcceptanceSpecs(
              parseAcceptanceSpecs(goal.acceptance_specs, `engine_goal(${goal.id}).acceptance_specs`),
            ).includes(requirement.id),
        )
        const claimingDeliverySliceRevisionIDs = claimingGoals.map((goal) => goal.id)
        return {
          id: `${artifact.id}:${requirement.id}`,
          description: requirement.description,
          type: requirement.type === "explicit" ? ("explicit" as const) : ("inferred" as const),
          priority: "blocking" as const,
          acceptance: {
            accepted: false,
            claimingDeliverySliceRevisionIDs,
            acceptedDeliverySliceRevisionIDs: [] as string[],
          },
        }
      })
    })
}

/** Build architect summary from the Architect Contract Graph artifact. */
function buildArchitectSummary(artifacts: ArtifactRow[]) {
  const graphs = artifacts
    .filter((artifact) => artifact.kind === "architect_contract_graph")
    .map((artifact) => ({
      artifactID: artifact.id,
      graph: ArchitectContractGraphSchema.parse((artifact.payload as { graph?: unknown } | null | undefined)?.graph),
    }))
  if (graphs.length === 0) return undefined
  const categories = [...new Set(graphs.flatMap(({ graph }) => graph.contracts.map((contract) => contract.kind)))]
  const contractCount = graphs.reduce((count, { graph }) => count + graph.contracts.length, 0)
  return {
    summary: `${graphs.length} ContractGraph artifact(s) and ${contractCount} interface contracts; every artifact remains visible.`,
    contractCount,
    categories,
    decisions: graphs.flatMap(({ artifactID, graph }) => [
      ...graph.contracts.map((contract) => ({
        key: `${artifactID}:${contract.kind}`,
        value: `${contract.name}: ${contract.summary}`,
        reason: `artifact=${artifactID}; producer=${contract.producer_goal_id}; consumers=${contract.consumer_goal_ids.join(", ") || "(none)"}`,
        goalID: contract.producer_goal_id,
      })),
    ]),
  }
}
