import { Identifier } from "@/id/id"
import { and, asc, eq, inArray, sql } from "@/storage/db"
import { Database } from "@/storage/db"
import { EngineArtifactTable } from "./engine.sql"
import {
  currentTaskIngressEpochInTransaction,
  coordinationCoveredByStop,
  isTaskStoppingInTransaction,
} from "./task-stop-fence"
import { type AgentCoordinationActionFact, type AgentCoordinationActionOutcomeFact } from "./agent-coordination-facts"
import { taskDeletedInTransaction } from "./store"
import { AgentCoordinationActionSupersededError } from "./agent-coordination-errors"
import {
  type AgentCoordinationActionKind,
  type AgentCoordinationRequestRow,
  type AgentCoordinationResponseRow,
  type AgentCoordinationActionRow,
  actionFactFromArtifact,
  outcomeFactFromArtifact,
  coordinationBoundary,
  requestRowsFromArtifacts,
  requestRowFromArtifact,
  responseRowFromArtifact,
  projectedActionPayload,
  actionRowFromArtifact,
} from "./coordination-projection"

export function listPendingAgentCoordinationRequests(
  taskID: string,
  transaction?: Database.TxOrDb,
  options?: { sessionID?: string; limit?: number },
): AgentCoordinationRequestRow[] {
  const read = (db: Database.TxOrDb) => {
    const epoch = currentTaskIngressEpochInTransaction(db, taskID)
    const limit = options?.limit ?? 64
    const rows = db
      .select()
      .from(EngineArtifactTable)
      .where(pendingAgentCoordinationPredicate(taskID, epoch, options?.sessionID))
      .orderBy(asc(EngineArtifactTable.time_created), asc(EngineArtifactTable.id))
      .limit(limit)
      .all()
    return requestRowsFromArtifacts(db, rows).filter((row) => row.payload.status === "pending")
  }
  return transaction ? read(transaction) : Database.use(read)
}

function pendingAgentCoordinationPredicate(
  taskID: string,
  epoch: number,
  sessionID?: string,
) {
  return and(
    eq(EngineArtifactTable.task_id, taskID),
    eq(EngineArtifactTable.kind, "agent_coordination_request"),
    sql`json_extract(${EngineArtifactTable.payload}, '$.execution_epoch') = ${epoch}`,
    sql`NOT ${coordinationCoveredByStop(taskID, sql`${EngineArtifactTable.id}`)}`,
    ...(sessionID ? [sql`json_extract(${EngineArtifactTable.payload}, '$.session_id') = ${sessionID}`] : []),
    sql`NOT EXISTS (
      SELECT 1 FROM engine_artifact action INDEXED BY engine_agent_coordination_action_request_idx
      WHERE action.task_id=${EngineArtifactTable.task_id}
        AND action.kind='agent_coordination_action'
        AND json_extract(action.payload,'$.request_id')=${EngineArtifactTable.id}
        AND NOT EXISTS (
          SELECT 1 FROM engine_artifact failed INDEXED BY engine_agent_coordination_outcome_action_idx
          WHERE failed.task_id=action.task_id
            AND failed.kind='agent_coordination_action_outcome'
            AND json_extract(failed.payload,'$.action_id')=action.id
            AND json_extract(failed.payload,'$.status')='failed'
        )
    )`,
  )
}

export function countPendingAgentCoordinationRequests(taskID: string): number {
  return Database.use((db) => {
    const epoch = currentTaskIngressEpochInTransaction(db, taskID)
    return (
      db
        .select({ count: sql<number>`count(*)` })
        .from(EngineArtifactTable)
        .where(pendingAgentCoordinationPredicate(taskID, epoch))
        .get()?.count ?? 0
    )
  })
}

export function findAgentCoordinationRequest(input: {
  taskID: string
  requestID: string
}): AgentCoordinationRequestRow | undefined {
  return Database.use((db) => {
    const row = db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.id, input.requestID),
          eq(EngineArtifactTable.kind, "agent_coordination_request"),
        ),
      )
      .get()
    return row ? requestRowFromArtifact(db, row) : undefined
  })
}

export function findAgentCoordinationResponse(input: {
  taskID: string
  responseID: string
}): AgentCoordinationResponseRow | undefined {
  const row = Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.id, input.responseID),
          eq(EngineArtifactTable.kind, "agent_coordination_response"),
        ),
      )
      .get(),
  )
  if (!row) return undefined
  return responseRowFromArtifact(row)
}

export function findAgentCoordinationAction(input: {
  taskID: string
  actionID: string
}): AgentCoordinationActionRow | undefined {
  return Database.use((db) => {
    const row = db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.id, input.actionID),
          eq(EngineArtifactTable.kind, "agent_coordination_action"),
        ),
      )
      .get()
    return row ? actionRowFromArtifact(db, row) : undefined
  })
}

/** Resolve one bounded recovery page without scanning Task action history or
 * issuing one outcome query per Interaction. */
export function findAgentCoordinationActionsByIDs(actionIDs: readonly string[]): AgentCoordinationActionRow[] {
  if (actionIDs.length === 0) return []
  if (actionIDs.length > 64) throw new Error(`Agent coordination recovery page exceeds 64 actions`)
  const exactIDs = [...new Set(actionIDs.map((id) => Identifier.schema("artifact").parse(id)))]
  return Database.use((db) => {
    const rows = db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.kind, "agent_coordination_action"),
          inArray(EngineArtifactTable.id, exactIDs),
        ),
      )
      .all()
    const taskIDs = [...new Set(rows.map((row) => row.task_id))]
    const outcomeRows = db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.kind, "agent_coordination_action_outcome"),
          inArray(sql<string>`json_extract(${EngineArtifactTable.payload}, '$.action_id')`, exactIDs),
        ),
      )
      .all()
    const boundaries = new Map(taskIDs.map((taskID) => [taskID, coordinationBoundary(db, taskID)]))
    const outcomesByAction = new Map<string, AgentCoordinationActionOutcomeFact[]>()
    for (const outcomeRow of outcomeRows) {
      const outcome = outcomeFactFromArtifact(outcomeRow)
      const current = outcomesByAction.get(outcome.action_id) ?? []
      current.push(outcome)
      outcomesByAction.set(outcome.action_id, current)
    }
    return rows.map((row) => {
      const action = actionFactFromArtifact(row)
      return {
        artifactID: row.id,
        taskID: row.task_id,
        payload: projectedActionPayload(
          action,
          outcomesByAction.get(action.action_id) ?? [],
          boundaries.get(action.task_id)!.supersedes(action),
        ),
        timeCreated: row.time_created,
        timeUpdated: row.time_updated,
      }
    })
  })
}

/** Admit an action-owned downstream effect at its real commit boundary.
 * The caller must invoke this from the same immediate transaction (or while
 * holding that transaction's write lock) that makes the effect observable. */
export function assertCurrentAgentCoordinationActionInTransaction(
  db: Database.TxOrDb,
  input: {
    taskID: string
    actionID: string
    executionEpoch: number
    action: AgentCoordinationActionKind
  },
): AgentCoordinationActionFact {
  const row = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.id, input.actionID),
        eq(EngineArtifactTable.kind, "agent_coordination_action"),
      ),
    )
    .get()
  if (!row) throw new Error(`Agent coordination action not found: ${input.actionID}`)
  const action = actionFactFromArtifact(row)
  if (action.execution_epoch !== input.executionEpoch || action.action !== input.action) {
    throw new Error(
      `Agent coordination action ${input.actionID} authority mismatch: ` +
        `expected ${input.action}@${input.executionEpoch}, found ${action.action}@${action.execution_epoch}`,
    )
  }
  const currentEpoch = currentTaskIngressEpochInTransaction(db, input.taskID)
  const currentStatus = taskDeletedInTransaction(db, input.taskID)
    ? "deleted"
    : isTaskStoppingInTransaction(db, input.taskID)
      ? "cancelling"
      : "running"
  if (currentEpoch !== input.executionEpoch) {
    throw new AgentCoordinationActionSupersededError({
      message:
        `Agent coordination action ${input.actionID} belongs to execution epoch ${input.executionEpoch}, ` +
        `current=${currentEpoch}`,
      taskID: input.taskID,
      actionID: input.actionID,
      expectedExecutionEpoch: input.executionEpoch,
      currentExecutionEpoch: currentEpoch,
      currentTaskStatus: currentStatus,
    })
  }
  const projection = actionRowFromArtifact(db, row)
  if (projection.payload.status === "superseded") {
    throw new AgentCoordinationActionSupersededError({
      message: `Agent coordination action ${input.actionID} is superseded`,
      taskID: input.taskID,
      actionID: input.actionID,
      expectedExecutionEpoch: input.executionEpoch,
      currentExecutionEpoch: currentEpoch,
      currentTaskStatus: currentStatus,
    })
  }
  if (projection.payload.status !== "pending") {
    throw new Error(`Agent coordination action ${input.actionID} is ${projection.payload.status}`)
  }
  return action
}

export function assertActiveAgentCoordinationActionInTransaction(
  db: Database.TxOrDb,
  input: Parameters<typeof assertCurrentAgentCoordinationActionInTransaction>[1],
): AgentCoordinationActionFact {
  const action = assertCurrentAgentCoordinationActionInTransaction(db, input)
  const deleted = taskDeletedInTransaction(db, input.taskID)
  const stopping = isTaskStoppingInTransaction(db, input.taskID)
  const currentEpoch = currentTaskIngressEpochInTransaction(db, input.taskID)
  if (deleted || stopping) {
    const status = deleted ? "deleted" : "cancelling"
    throw new AgentCoordinationActionSupersededError({
      message: `Agent coordination action ${input.actionID} cannot affect Task ${input.taskID}: Task is ${status}`,
      taskID: input.taskID,
      actionID: input.actionID,
      expectedExecutionEpoch: input.executionEpoch,
      currentExecutionEpoch: currentEpoch,
      currentTaskStatus: status,
    })
  }
  return action
}
