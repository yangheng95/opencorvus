import { and, asc, eq, inArray, sql } from "@/storage/db"
import type { Database } from "@/storage/db"
import { EngineArtifactTable } from "./engine.sql"
import type { AgentCoordinationDecision } from "./agent-coordination-decision"
import { currentTaskIngressEpochInTransaction, coordinationStoppedInTransaction } from "./task-stop-fence"
import {
  AgentCoordinationActionFactSchema,
  AgentCoordinationActionOutcomeFactSchema,
  AgentCoordinationRequestFactSchema,
  AgentCoordinationResponseFactSchema,
  reduceAgentCoordinationFacts,
  reduceAgentCoordinationActionFacts,
  type AgentCoordinationActionFact,
  type AgentCoordinationActionOutcomeFact,
  type AgentCoordinationProjection,
  type AgentCoordinationRequestFact,
  type AgentCoordinationResponseFact,
} from "./agent-coordination-facts"

type AgentCoordinationRequestStatus = "pending" | "responded" | "superseded"

export type AgentCoordinationActionKind = "cancel_worker" | "redispatch_worker" | "ask_user"

type AgentCoordinationActionStatus = "pending" | "completed" | "failed" | "superseded"

type AgentCoordinationRequestPayload = AgentCoordinationRequestFact & {
  status: AgentCoordinationRequestStatus
  responded_at?: number
  response_id?: string
  last_failed_response_id?: string
  last_failed_action_id?: string
  last_action_error?: string
  last_action_failed_at?: number
  cancelled_at?: number
  cancel_reason?: string
}

type AgentCoordinationResponsePayload = AgentCoordinationResponseFact

export type AgentCoordinationActionPayload = AgentCoordinationActionFact & {
  status: AgentCoordinationActionStatus
  completed_at?: number
  failed_at?: number
  error?: string
  result?: Record<string, unknown>
}

export interface AgentCoordinationRequestRow {
  artifactID: string
  taskID: string
  payload: AgentCoordinationRequestPayload
  timeCreated: number
  timeUpdated: number
  createdNow: boolean
}

export interface AgentCoordinationResponseRow {
  artifactID: string
  taskID: string
  payload: AgentCoordinationResponsePayload
  timeCreated: number
  timeUpdated: number
  createdNow?: boolean
}

export interface AgentCoordinationActionRow {
  artifactID: string
  taskID: string
  payload: AgentCoordinationActionPayload
  timeCreated: number
  timeUpdated: number
}

type AgentCoordinationArtifactRow = typeof EngineArtifactTable.$inferSelect

export function requestForInvocationInTransaction(
  db: Database.TxOrDb,
  input: {
    taskID: string
    sessionID: string
    messageID: string
    callID?: string
  },
): AgentCoordinationRequestRow | undefined {
  const rows = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.kind, "agent_coordination_request"),
        sql`json_extract(${EngineArtifactTable.payload}, '$.session_id') = ${input.sessionID}`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.message_id') = ${input.messageID}`,
        sql`coalesce(json_extract(${EngineArtifactTable.payload}, '$.tool_call_id'), '') = ${input.callID ?? ""}`,
      ),
    )
    .all()
  if (rows.length > 1) {
    throw new Error(
      `Agent coordination request invocation ${input.sessionID}/${input.messageID}/${input.callID ?? ""} has ${rows.length} persisted requests`,
    )
  }
  const row = rows[0]
  return row ? requestRowFromArtifact(db, row) : undefined
}

export function operatorSteerRequestInTransaction(
  db: Database.TxOrDb,
  input: {
    taskID: string
    operatorSteerID: string
  },
): AgentCoordinationRequestRow | undefined {
  const rows = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.id, input.operatorSteerID),
        eq(EngineArtifactTable.kind, "agent_coordination_request"),
      ),
    )
    .all()
  if (rows.length > 1) {
    throw new Error(
      `Operator steer request ${input.operatorSteerID} for task ${input.taskID} has ${rows.length} persisted requests`,
    )
  }
  const row = rows[0]
  return row ? requestRowFromArtifact(db, row) : undefined
}

export function requestFactFromArtifact(row: AgentCoordinationArtifactRow): AgentCoordinationRequestFact {
  const parsed = AgentCoordinationRequestFactSchema.safeParse(row.payload)
  if (!parsed.success) throw new Error(`Malformed agent coordination request artifact ${row.id} for task ${row.task_id}`)
  return parsed.data
}

function responseFactFromArtifact(row: AgentCoordinationArtifactRow): AgentCoordinationResponseFact {
  const parsed = AgentCoordinationResponseFactSchema.safeParse(row.payload)
  if (!parsed.success) throw new Error(`Malformed agent coordination response artifact ${row.id} for task ${row.task_id}`)
  return parsed.data
}

export function actionFactFromArtifact(row: AgentCoordinationArtifactRow): AgentCoordinationActionFact {
  const parsed = AgentCoordinationActionFactSchema.safeParse(row.payload)
  if (!parsed.success) throw new Error(`Malformed agent coordination action artifact ${row.id} for task ${row.task_id}`)
  return parsed.data
}

export function outcomeFactFromArtifact(row: AgentCoordinationArtifactRow): AgentCoordinationActionOutcomeFact {
  const parsed = AgentCoordinationActionOutcomeFactSchema.safeParse(row.payload)
  if (!parsed.success) throw new Error(`Malformed agent coordination outcome artifact ${row.id} for task ${row.task_id}`)
  return parsed.data
}

export function coordinationBoundary(db: Database.TxOrDb, taskID: string) {
  const epoch = currentTaskIngressEpochInTransaction(db, taskID)
  return {
    epoch,
    supersedes(fact: AgentCoordinationRequestFact | AgentCoordinationActionFact) {
      return epoch !== fact.execution_epoch || coordinationStoppedInTransaction(db, taskID, fact.request_id)
    },
  }
}

export function coordinationProjectionInTransaction(
  db: Database.TxOrDb,
  request: AgentCoordinationRequestFact,
): AgentCoordinationProjection {
  const rows = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, request.task_id),
        inArray(EngineArtifactTable.kind, [
          "agent_coordination_response",
          "agent_coordination_action",
          "agent_coordination_action_outcome",
        ]),
        sql`json_extract(${EngineArtifactTable.payload}, '$.request_id') = ${request.request_id}`,
      ),
    )
    .orderBy(asc(EngineArtifactTable.time_created), asc(EngineArtifactTable.id))
    .all()
  const boundary = coordinationBoundary(db, request.task_id)
  return reduceAgentCoordinationFacts({
    request,
    responses: rows.filter((row) => row.kind === "agent_coordination_response").map(responseFactFromArtifact),
    actions: rows.filter((row) => row.kind === "agent_coordination_action").map(actionFactFromArtifact),
    outcomes: rows.filter((row) => row.kind === "agent_coordination_action_outcome").map(outcomeFactFromArtifact),
    currentExecutionEpoch: boundary.epoch,
    superseded: boundary.supersedes(request),
  })
}

export function requestRowsFromArtifacts(
  db: Database.TxOrDb,
  rows: readonly AgentCoordinationArtifactRow[],
): AgentCoordinationRequestRow[] {
  if (rows.length === 0) return []
  const requests = rows.map((row) => ({ row, fact: requestFactFromArtifact(row) }))
  const requestIDs = requests.map(({ fact }) => fact.request_id)
  const frontierOutcomes = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, requests[0]!.fact.task_id),
        eq(EngineArtifactTable.kind, "agent_coordination_action_outcome"),
        sql`${EngineArtifactTable.id} IN (
          SELECT (
            SELECT candidate.id
            FROM engine_artifact candidate INDEXED BY engine_agent_coordination_outcome_request_idx
            WHERE candidate.task_id=${requests[0]!.fact.task_id}
              AND candidate.kind='agent_coordination_action_outcome'
              AND json_extract(candidate.payload,'$.request_id')=selected.value
              AND json_extract(candidate.payload,'$.status')='failed'
            ORDER BY candidate.time_created DESC, candidate.id DESC
            LIMIT 1
          )
          FROM json_each(${JSON.stringify(requestIDs)}) selected
        )`,
      ),
    )
    .all()
  if (frontierOutcomes.length > requests.length) {
    throw new Error(`Agent coordination pending frontier contains more terminal outcomes than requests`)
  }
  const actionIDs = frontierOutcomes.map((row) => outcomeFactFromArtifact(row).action_id)
  const actionRows =
    actionIDs.length === 0
      ? []
      : db
          .select()
          .from(EngineArtifactTable)
          .where(
            and(
              eq(EngineArtifactTable.task_id, requests[0]!.fact.task_id),
              eq(EngineArtifactTable.kind, "agent_coordination_action"),
              inArray(EngineArtifactTable.id, actionIDs),
            ),
          )
          .all()
  const responseIDs = actionRows.map((row) => actionFactFromArtifact(row).response_id)
  const responseRows =
    responseIDs.length === 0
      ? []
      : db
          .select()
          .from(EngineArtifactTable)
          .where(
            and(
              eq(EngineArtifactTable.task_id, requests[0]!.fact.task_id),
              eq(EngineArtifactTable.kind, "agent_coordination_response"),
              inArray(EngineArtifactTable.id, responseIDs),
            ),
          )
          .all()
  const outcomeByRequest = new Map<string, AgentCoordinationActionOutcomeFact>()
  for (const row of frontierOutcomes) {
    const fact = outcomeFactFromArtifact(row)
    if (outcomeByRequest.has(fact.request_id)) {
      throw new Error(`Agent coordination request ${fact.request_id} has multiple pending frontier outcomes`)
    }
    outcomeByRequest.set(fact.request_id, fact)
  }
  const actionByID = new Map(actionRows.map((row) => [row.id, actionFactFromArtifact(row)]))
  const responseByID = new Map(responseRows.map((row) => [row.id, responseFactFromArtifact(row)]))
  return requests.map(({ row, fact }) => {
    const lastFailedOutcome = outcomeByRequest.get(fact.request_id)
    const lastFailedAction = lastFailedOutcome ? actionByID.get(lastFailedOutcome.action_id) : undefined
    const lastFailedResponse = lastFailedAction ? responseByID.get(lastFailedAction.response_id) : undefined
    if (lastFailedOutcome && (!lastFailedAction || !lastFailedResponse)) {
      throw new Error(`Agent coordination request ${fact.request_id} has an incomplete pending frontier`)
    }
    const projection: AgentCoordinationProjection = {
      status: "pending",
      frontierID: lastFailedOutcome?.outcome_id ?? fact.request_id,
      previousFailedOutcomeID: lastFailedOutcome?.outcome_id,
      lastFailedResponse,
      lastFailedAction,
      lastFailedOutcome,
      failedAttempts: lastFailedOutcome ? 1 : 0,
    }
    return {
      artifactID: row.id,
      taskID: row.task_id,
      payload: projectedRequestPayload(fact, projection),
      timeCreated: row.time_created,
      timeUpdated: row.time_updated,
      createdNow: false,
    }
  })
}

function projectedRequestPayload(
  request: AgentCoordinationRequestFact,
  projection: AgentCoordinationProjection,
): AgentCoordinationRequestPayload {
  return {
    ...request,
    status: projection.status,
    ...(projection.response
      ? { responded_at: projection.response.created_at, response_id: projection.response.response_id }
      : {}),
    ...(projection.previousFailedOutcomeID
      ? {
          last_failed_response_id: projection.lastFailedResponse?.response_id,
          last_failed_action_id: projection.lastFailedAction?.action_id,
          last_action_error: projection.lastFailedOutcome?.error,
          last_action_failed_at: projection.lastFailedOutcome?.created_at,
        }
      : {}),
    ...(projection.status === "superseded"
      ? {
          cancelled_at: request.created_at,
          cancel_reason: "superseded by a Task stop or later execution",
        }
      : {}),
  }
}

export function requestRowFromArtifact(db: Database.TxOrDb, row: AgentCoordinationArtifactRow): AgentCoordinationRequestRow {
  const request = requestFactFromArtifact(row)
  const payload = projectedRequestPayload(request, coordinationProjectionInTransaction(db, request))
  return {
    artifactID: row.id,
    taskID: row.task_id,
    payload,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
    createdNow: false,
  }
}

export function responseRowFromArtifact(row: AgentCoordinationArtifactRow): AgentCoordinationResponseRow {
  const payload = responseFactFromArtifact(row)
  return {
    artifactID: row.id,
    taskID: row.task_id,
    payload,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}

export function actionKindForDecision(decision: AgentCoordinationDecision): AgentCoordinationActionKind {
  if (decision === "cancel_worker") return "cancel_worker"
  if (decision === "redispatch") return "redispatch_worker"
  return decision
}

export function projectedActionPayload(
  action: AgentCoordinationActionFact,
  outcomes: readonly AgentCoordinationActionOutcomeFact[],
  superseded: boolean,
): AgentCoordinationActionPayload {
  const projection = reduceAgentCoordinationActionFacts({
    action,
    outcomes,
    currentExecutionEpoch: action.execution_epoch,
    superseded,
  })
  const terminal = projection.terminalOutcome
  const result = Object.assign(
    {},
    ...(action.redispatch_binding ? [{ redispatch_binding: action.redispatch_binding }] : []),
    projection.result,
  ) as Record<string, unknown>
  return {
    ...action,
    status: projection.status,
    ...(Object.keys(result).length > 0 ? { result } : {}),
    ...(terminal?.status === "completed" ? { completed_at: terminal.created_at } : {}),
    ...(terminal?.status === "failed" || projection.status === "superseded"
      ? {
          failed_at: terminal?.created_at ?? action.created_at,
          error: terminal?.error ?? "superseded by a Task stop or later execution",
        }
      : {}),
  }
}

export function actionRowFromArtifact(db: Database.TxOrDb, row: AgentCoordinationArtifactRow): AgentCoordinationActionRow {
  const action = actionFactFromArtifact(row)
  const outcomeRows = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, action.task_id),
        eq(EngineArtifactTable.kind, "agent_coordination_action_outcome"),
        sql`json_extract(${EngineArtifactTable.payload}, '$.action_id') = ${action.action_id}`,
      ),
    )
    .all()
  const payload = projectedActionPayload(
    action,
    outcomeRows.map(outcomeFactFromArtifact),
    coordinationBoundary(db, action.task_id).supersedes(action),
  )
  return {
    artifactID: row.id,
    taskID: row.task_id,
    payload,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}

export function assertAgentCoordinationActionPayload(payload: AgentCoordinationActionFact): void {
  if (!AgentCoordinationActionFactSchema.safeParse(payload).success) {
    throw new Error(`Malformed agent coordination action payload: ${payload.action_id}`)
  }
}
