import { Database, and, desc, eq, inArray, isNull, sql } from "@/storage/db"
import { listTaskSessionIDsInTransaction, taskSessionRootSql, taskSessionTreeSql } from "./task-session-tree"
import { SessionStatus } from "@/session/status"
import {
  EngineArtifactTable,
  EngineTaskRootIngressTable,
  EngineTaskWaitRegistrationTable,
  EngineTaskWaitSettlementTable,
} from "./engine.sql"
import {
  taskStopBoundaryInTransaction,
  latestTaskIngressInTransaction,
  listTaskStopWavesInTransaction,
  taskIngressWithoutDisposition,
  taskStopCoversIngress,
} from "./task-stop-fence"
import {
  TaskArtifactObservationSchema,
  TaskObservationAnchorSchema,
  sameTaskObservationAnchor,
  type TaskArtifactObservation,
  type TaskObservationAnchor,
} from "./task-observation-schema"

export function taskHasUnsettledDispatchInTransaction(
  db: Database.TxOrDb,
  taskID: string,
  filter?: { excludeDispatchID: string; adapterIDs: readonly string[] },
): boolean {
  const dispatch = db
    .select({ id: EngineArtifactTable.id })
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, taskID),
        eq(EngineArtifactTable.kind, "dispatch_lineage"),
        filter && sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id') <> ${filter.excludeDispatchID}`,
        filter && inArray(
          sql<string>`json_extract(${EngineArtifactTable.payload}, '$.projected_worker_identity.dispatchAdapterID')`,
          [...filter.adapterIDs],
        ),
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
  return Boolean(dispatch)
}

export function taskWorkInTransaction(db: Database.TxOrDb, taskID: string): "stopping" | "unsettled" | "settled" {
  const stop = taskStopBoundaryInTransaction(db, taskID)
  if (!stop) return "stopping"

  const unsettledIngress = db
    .select({ id: EngineTaskRootIngressTable.id })
    .from(EngineTaskRootIngressTable)
    .where(and(eq(EngineTaskRootIngressTable.task_id, taskID), taskIngressWithoutDisposition()))
    .limit(1)
    .get()
  if (unsettledIngress) return "unsettled"
  if (taskHasUnsettledDispatchInTransaction(db, taskID)) return "unsettled"

  const wait = EngineTaskWaitRegistrationTable
  const creator = EngineTaskRootIngressTable
  const settlement = EngineTaskWaitSettlementTable
  const openWait = db
    .select({ id: wait.id })
    .from(wait)
    .innerJoin(creator, eq(creator.id, wait.creator_ingress_id))
    .leftJoin(settlement, eq(settlement.wait_id, wait.id))
    .where(
      and(
        eq(wait.task_id, taskID),
        isNull(settlement.wait_id),
        sql`(${creator.execution_epoch}, ${creator.sequence}) > (${stop.stoppedThroughEpoch}, ${stop.stoppedThroughSequence})`,
      ),
    )
    .limit(1)
    .get()
  return openWait ? "unsettled" : "settled"
}

export function taskHasIncompleteAssistantMessageInTransaction(db: Database.TxOrDb, taskID: string): boolean {
  const incomplete = db.get<{ id: string }>(sql`
    ${taskSessionTreeSql(taskID)}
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
  return taskWorkInTransaction(db, taskID) !== "settled" || taskHasIncompleteAssistantMessageInTransaction(db, taskID)
}

export function taskHasActiveSessionInTransaction(db: Database.TxOrDb, taskID: string): boolean {
  return listTaskSessionIDsInTransaction(db, taskID).some(SessionStatus.isActive)
}

export function taskActivityInTransaction(db: Database.TxOrDb, taskID: string) {
  const work = taskWorkInTransaction(db, taskID)
  return {
    activity_status: work !== "settled" || taskHasActiveSessionInTransaction(db, taskID) ? "running" : "inactive",
    stopping: work === "stopping",
  } as const
}

export function currentTaskObservationAnchorInTransaction(db: Database.TxOrDb, taskID: string): TaskObservationAnchor {
  const latestIngress = latestTaskIngressInTransaction(db, taskID)

  const latestArtifact = db
    .select({ revision: EngineArtifactTable.catalog_revision })
    .from(EngineArtifactTable)
    .where(eq(EngineArtifactTable.task_id, taskID))
    .orderBy(desc(EngineArtifactTable.catalog_revision))
    .limit(1)
    .get()

  const latestOrchestratorMessage = db.get<{ id: string }>(sql`
    SELECT m.id FROM (${taskSessionRootSql(taskID)}) root
    JOIN session child ON child.parent_id = root.id AND child.project_id = root.project_id
    JOIN message m ON m.session_id = child.id
    WHERE child.kind = 'orchestrator'
      AND json_extract(m.data, '$.role') = 'assistant'
      AND json_extract(m.data, '$.time.completed') IS NOT NULL
      AND json_extract(m.data, '$.summary') IS NOT 1
    ORDER BY m.time_created DESC, m.id DESC LIMIT 1
  `)
  const executing = taskHasActiveSessionInTransaction(db, taskID)
  const settled = !executing && taskWorkInTransaction(db, taskID) === "settled"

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
