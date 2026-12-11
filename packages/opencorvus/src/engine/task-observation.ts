import { Database, and, desc, eq, isNull, sql } from "@/storage/db"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
import {
  EngineArtifactTable,
  EngineTaskRootIngressTable,
  EngineTaskTable,
  EngineTaskWaitRegistrationTable,
  EngineTaskWaitSettlementTable,
} from "./engine.sql"
import { isTaskStoppingInTransaction, listTaskStopWavesInTransaction, taskStopCoversIngress } from "./task-stop-fence"
import {
  TaskArtifactObservationSchema,
  TaskObservationAnchorSchema,
  sameTaskObservationAnchor,
  type TaskArtifactObservation,
  type TaskObservationAnchor,
} from "./task-observation-schema"

export function taskHasUnsettledWorkInTransaction(db: Database.TxOrDb, taskID: string): boolean {
  if (isTaskStoppingInTransaction(db, taskID)) return true

  const unsettledIngress = db
    .select({ id: EngineTaskRootIngressTable.id })
    .from(EngineTaskRootIngressTable)
    .where(
      and(
        eq(EngineTaskRootIngressTable.task_id, taskID),
        sql`NOT EXISTS (
          SELECT 1 FROM engine_artifact disposition
          WHERE disposition.task_id = ${EngineTaskRootIngressTable.task_id}
            AND disposition.kind = 'task_root_ingress_disposition'
            AND json_extract(disposition.payload, '$.ingress_id') = ${EngineTaskRootIngressTable.id}
        )`,
      ),
    )
    .limit(1)
    .get()
  if (unsettledIngress) return true

  const unsettledDispatch = db
    .select({ id: EngineArtifactTable.id })
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, taskID),
        eq(EngineArtifactTable.kind, "dispatch_lineage"),
        sql`NOT EXISTS (
          SELECT 1 FROM engine_artifact settlement
          WHERE settlement.task_id = ${EngineArtifactTable.task_id}
            AND settlement.kind = 'dispatch_settlement'
            AND json_extract(settlement.payload, '$.dispatch_id') = json_extract(${EngineArtifactTable.payload}, '$.dispatch_id')
        )`,
        sql`NOT EXISTS (
          SELECT 1
          FROM message creator
          JOIN engine_control_activation_lease activation
            ON activation.id = json_extract(creator.data, '$.activationID')
           AND activation.target = 'task_root_ingress'
          JOIN engine_task_root_ingress ingress
            ON ingress.id = activation.target_id
          JOIN protocol_event settled_stop
            ON settled_stop.aggregate_type = 'task'
           AND settled_stop.aggregate_id = ${EngineArtifactTable.task_id}
           AND settled_stop.type = 'task.stop.settled'
          WHERE creator.id = json_extract(${EngineArtifactTable.payload}, '$.orchestrator_message_id')
            AND (
              ingress.execution_epoch < json_extract(settled_stop.payload, '$.stopped_through_epoch')
              OR (
                ingress.execution_epoch = json_extract(settled_stop.payload, '$.stopped_through_epoch')
                AND ingress.sequence <= json_extract(settled_stop.payload, '$.stopped_through_sequence')
              )
            )
        )`,
      ),
    )
    .limit(1)
    .get()
  if (unsettledDispatch) return true

  const unsettledWaits = db
    .select({
      epoch: EngineTaskRootIngressTable.execution_epoch,
      sequence: EngineTaskRootIngressTable.sequence,
    })
    .from(EngineTaskWaitRegistrationTable)
    .innerJoin(
      EngineTaskRootIngressTable,
      eq(EngineTaskRootIngressTable.id, EngineTaskWaitRegistrationTable.creator_ingress_id),
    )
    .leftJoin(
      EngineTaskWaitSettlementTable,
      eq(EngineTaskWaitSettlementTable.wait_id, EngineTaskWaitRegistrationTable.id),
    )
    .where(
      and(
        eq(EngineTaskWaitRegistrationTable.task_id, taskID),
        isNull(EngineTaskWaitSettlementTable.wait_id),
      ),
    )
    .all()
  if (unsettledWaits.length > 0) {
    const stops = listTaskStopWavesInTransaction(db, taskID)
    const activeWait = unsettledWaits.some(
      (wait) => !stops.some((stop) => taskStopCoversIngress(stop, { executionEpoch: wait.epoch, sequence: wait.sequence })),
    )
    if (activeWait) return true
  }

  return false
}

export function taskHasIncompleteAssistantMessageInTransaction(db: Database.TxOrDb, taskID: string): boolean {
  const incomplete = db.get<{ id: string }>(sql`
    WITH RECURSIVE session_tree(id) AS (
      SELECT session_id FROM engine_task WHERE id = ${taskID}
      UNION ALL
      SELECT s.id FROM session s JOIN session_tree st ON s.parent_id = st.id
    )
    SELECT m.id AS id
    FROM message m
    JOIN session_tree st ON st.id = m.session_id
    WHERE json_extract(m.data, '$.role') = 'assistant'
      AND json_extract(m.data, '$.time.completed') IS NULL
    LIMIT 1
  `)
  return Boolean(incomplete)
}

export function taskHasRecoverableWorkInTransaction(db: Database.TxOrDb, taskID: string): boolean {
  return taskHasUnsettledWorkInTransaction(db, taskID) || taskHasIncompleteAssistantMessageInTransaction(db, taskID)
}

function listTaskSessionIDsInTransaction(db: Database.TxOrDb, taskID: string): string[] {
  return db
    .all<{ id: string }>(sql`
      WITH RECURSIVE session_tree(id) AS (
        SELECT session_id FROM engine_task WHERE id = ${taskID}
        UNION ALL
        SELECT s.id FROM session s JOIN session_tree st ON s.parent_id = st.id
      )
      SELECT id FROM session_tree WHERE id IS NOT NULL
    `)
    .map((row) => row.id)
}

export function taskActivityStatusInTransaction(db: Database.TxOrDb, taskID: string): "running" | "inactive" {
  if (taskHasUnsettledWorkInTransaction(db, taskID)) return "running"
  if (listTaskSessionIDsInTransaction(db, taskID).some((sessionID) => SessionStatus.isExecuting(SessionStatus.get(sessionID)))) {
    return "running"
  }
  return "inactive"
}

export function currentTaskObservationAnchorInTransaction(db: Database.TxOrDb, taskID: string): TaskObservationAnchor {
  const latestIngress = db
    .select({ id: EngineTaskRootIngressTable.id })
    .from(EngineTaskRootIngressTable)
    .where(eq(EngineTaskRootIngressTable.task_id, taskID))
    .orderBy(
      desc(EngineTaskRootIngressTable.execution_epoch),
      desc(EngineTaskRootIngressTable.sequence),
      desc(EngineTaskRootIngressTable.id),
    )
    .limit(1)
    .get()

  const latestArtifact = db
    .select({ revision: EngineArtifactTable.catalog_revision })
    .from(EngineArtifactTable)
    .where(eq(EngineArtifactTable.task_id, taskID))
    .orderBy(desc(EngineArtifactTable.catalog_revision))
    .limit(1)
    .get()

  const task = db
    .select({ sessionID: EngineTaskTable.session_id })
    .from(EngineTaskTable)
    .where(eq(EngineTaskTable.id, taskID))
    .get()

  const latestOrchestratorMessage = task?.sessionID
    ? db
        .select({ id: MessageTable.id })
        .from(MessageTable)
        .innerJoin(SessionTable, eq(SessionTable.id, MessageTable.session_id))
        .where(
          and(
            eq(SessionTable.parent_id, task.sessionID),
            eq(SessionTable.kind, "orchestrator"),
            sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
            sql`json_extract(${MessageTable.data}, '$.time.completed') IS NOT NULL`,
            sql`json_extract(${MessageTable.data}, '$.summary') IS NOT 1`,
          ),
        )
        .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
        .limit(1)
        .get()
    : undefined

  const executing = listTaskSessionIDsInTransaction(db, taskID).some((sessionID) =>
    SessionStatus.isExecuting(SessionStatus.get(sessionID)),
  )
  const settled = !executing && !taskHasUnsettledWorkInTransaction(db, taskID)

  return TaskObservationAnchorSchema.parse({
    taskID,
    latestIngressID: latestIngress?.id ?? null,
    latestArtifactRevision: latestArtifact?.revision ?? 0,
    latestOrchestratorMessageID: latestOrchestratorMessage?.id ?? null,
    settled,
  })
}

export function currentTaskObservationAnchor(taskID: string): TaskObservationAnchor {
  return Database.use((db) => currentTaskObservationAnchorInTransaction(db, taskID))
}

function observationAnchorStillValidInTransaction(
  db: Database.TxOrDb,
  taskID: string,
  expected: TaskObservationAnchor,
  current: TaskObservationAnchor,
): boolean {
  if (expected.settled) return sameTaskObservationAnchor(current, expected)
  if (current.taskID !== expected.taskID || current.settled) return false
  if (!expected.latestIngressID) return true
  const ingress = db
    .select({
      executionEpoch: EngineTaskRootIngressTable.execution_epoch,
      sequence: EngineTaskRootIngressTable.sequence,
    })
    .from(EngineTaskRootIngressTable)
    .where(and(eq(EngineTaskRootIngressTable.id, expected.latestIngressID), eq(EngineTaskRootIngressTable.task_id, taskID)))
    .get()
  if (!ingress) return false
  const settledStops = listTaskStopWavesInTransaction(db, taskID).filter((wave) => wave.settledEventID !== undefined)
  return !settledStops.some((stop) => taskStopCoversIngress(stop, ingress))
}

export function assertCurrentTaskObservationAnchor(
  taskID: string,
  expected: TaskObservationAnchor,
  context: string,
): TaskObservationAnchor {
  TaskObservationAnchorSchema.parse(expected)
  return Database.use((db) => {
    const current = currentTaskObservationAnchorInTransaction(db, taskID)
    if (!observationAnchorStillValidInTransaction(db, taskID, expected, current)) {
      throw new Error(`${context} observed state changed for Task ${taskID}; query the current Task again`)
    }
    return current
  })
}

export function currentTaskArtifactObservation(taskID: string): TaskArtifactObservation {
  return TaskArtifactObservationSchema.parse({
    task_observation: currentTaskObservationAnchor(taskID),
  })
}

export function assertCurrentTaskArtifactObservation(
  taskID: string,
  expected: TaskArtifactObservation,
  context: string,
): TaskArtifactObservation {
  TaskArtifactObservationSchema.parse(expected)
  return Database.use((db) => {
    const current = currentTaskObservationAnchorInTransaction(db, taskID)
    if (!observationAnchorStillValidInTransaction(db, taskID, expected.task_observation, current)) {
      throw new Error(
        `${context} observed state changed for Task ${taskID}; query the current Task and its Artifact catalog again`,
      )
    }
    return TaskArtifactObservationSchema.parse({ task_observation: current })
  })
}
