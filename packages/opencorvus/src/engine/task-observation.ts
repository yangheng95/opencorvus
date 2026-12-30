import { taskHasDispatchObligationInTransaction } from "./dispatch-recovery-candidates"
import { Database, and, desc, eq, inArray, isNull, sql } from "@/storage/db"
import { listTaskSessionIDsInTransaction, taskSessionRootSql, taskSessionTreeSql } from "./task-session-tree"
import { unfinishedLocalAssistantSql } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
import {
  EngineArtifactTable,
  EngineTaskRootIngressTable,
  EngineTaskWaitRegistrationTable,
  EngineTaskWaitSettlementTable,
} from "./engine.sql"
import {
  taskStopBoundaryInTransaction,
  currentTaskIngressEpochInTransaction,
  dispatchCoveredByStop,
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

/** A write-ahead claim owns its Session through detached execution. Delivery
 * and collection join are separate obligations after the worker settles. */
function unsettledDispatch(taskID: string, executionEpoch: number) {
  const lineage = EngineArtifactTable
  return and(
    eq(lineage.task_id, taskID),
    eq(lineage.kind, "dispatch_lineage"),
    sql`json_extract(${lineage.payload}, '$.execution_epoch') = ${executionEpoch}`,
    sql`NOT EXISTS (
      SELECT 1 FROM engine_artifact settlement
      WHERE settlement.task_id = ${lineage.task_id}
        AND settlement.kind = 'dispatch_settlement'
        AND json_extract(settlement.payload, '$.dispatch_id') = json_extract(${lineage.payload}, '$.dispatch_id')
    )`,
    sql`NOT ${dispatchCoveredByStop(sql`${taskID}`, sql`json_extract(${lineage.payload}, '$.orchestrator_message_id')`)}`,
  )
}

export function taskDispatchOwnershipInTransaction(
  db: Database.TxOrDb,
  input: { taskID: string; executionEpoch: number; childSessionID: string },
) {
  const child = sql`json_extract(${EngineArtifactTable.payload}, '$.child_session_id')`
  return db
    .select({
      active: sql<number>`count(distinct ${child})`,
      owned: sql<number>`count(*) filter (where ${child} = ${input.childSessionID})`,
    })
    .from(EngineArtifactTable)
    .where(unsettledDispatch(input.taskID, input.executionEpoch))
    .get()!
}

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
        unsettledDispatch(taskID, currentTaskIngressEpochInTransaction(db, taskID)),
        filter && sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id') <> ${filter.excludeDispatchID}`,
        filter && inArray(
          sql<string>`json_extract(${EngineArtifactTable.payload}, '$.projected_worker_identity.dispatchAdapterID')`,
          [...filter.adapterIDs],
        ),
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
  if (taskHasDispatchObligationInTransaction(db, taskID)) return "unsettled"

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

function taskHasIncompleteAssistantMessageInTransaction(db: Database.TxOrDb, taskID: string): boolean {
  const incomplete = db.get<{ id: string }>(sql`
    ${taskSessionTreeSql(taskID)}
    SELECT m.id AS id
    FROM message m
    JOIN session_tree st ON st.id = m.session_id
    WHERE ${unfinishedLocalAssistantSql(sql`m.data`)}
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

  const latestOrchestratorMessage = db.get<{ id: string; sessionID: string }>(sql`
    SELECT m.id, m.session_id AS sessionID FROM (${taskSessionRootSql(taskID)}) root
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
    latestOrchestratorSessionID: latestOrchestratorMessage?.sessionID ?? null,
    settled,
  })
}

export function currentTaskObservationAnchor(taskID: string): TaskObservationAnchor {
  return Database.readSnapshot((db) => currentTaskObservationAnchorInTransaction(db, taskID))
}

export interface TaskDirectOperatorFollowUp {
  messageID: string
  sessionID: string
  timeCreated: number
  text: string
}

const MAX_OPERATOR_FOLLOW_UP_ITEMS = 8
const MAX_OPERATOR_FOLLOW_UP_CHARS = 500

export function listTaskDirectOperatorFollowUps(taskID: string): TaskDirectOperatorFollowUp[] {
  return Database.readSnapshot((db) => {
    const rows = db.all<{
      messageID: string
      sessionID: string
      timeCreated: number
      text: string | null
    }>(sql`
      SELECT
        m.id AS messageID,
        m.session_id AS sessionID,
        m.time_created AS timeCreated,
        (
          SELECT group_concat(trim(json_extract(p.data, '$.text')), char(10))
          FROM part AS p
          WHERE p.message_id = m.id
            AND json_extract(p.data, '$.type') = 'text'
            AND coalesce(json_extract(p.data, '$.synthetic'), 0) <> 1
            AND trim(coalesce(json_extract(p.data, '$.text'), '')) <> ''
        ) AS text
      FROM engine_task_root_ingress AS ingress
      JOIN message AS m ON m.id = ingress.source_id
      WHERE ingress.task_id = ${taskID}
        AND ingress.source = 'message'
        AND json_extract(m.data, '$.role') = 'user'
        AND json_extract(m.data, '$.extra.task_root_message.kind') = 'operator'
      ORDER BY ingress.execution_epoch DESC, ingress.sequence DESC, m.time_created DESC, m.id DESC
      LIMIT ${MAX_OPERATOR_FOLLOW_UP_ITEMS}
    `)
    return rows
      .reverse()
      .map((row) => {
        const raw = typeof row.text === "string" ? row.text.trim() : ""
        if (!raw) return undefined
        const text =
          raw.length > MAX_OPERATOR_FOLLOW_UP_CHARS ? `${raw.slice(0, MAX_OPERATOR_FOLLOW_UP_CHARS - 1)}…` : raw
        return {
          messageID: row.messageID,
          sessionID: row.sessionID,
          timeCreated: row.timeCreated,
          text,
        }
      })
      .filter((entry): entry is TaskDirectOperatorFollowUp => entry !== undefined)
  })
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

function validateObservation(taskID: string, expected: TaskObservationAnchor, context: string, target: string) {
  return Database.readSnapshot((db) => {
    const current = currentTaskObservationAnchorInTransaction(db, taskID)
    if (!observationAnchorStillValidInTransaction(db, taskID, expected, current)) {
      throw new Error(`${context} observed state changed for Task ${taskID}; query the current ${target} again`)
    }
    return current
  })
}

export function assertCurrentTaskObservationAnchor(
  taskID: string,
  expected: TaskObservationAnchor,
  context: string,
): TaskObservationAnchor {
  return validateObservation(taskID, TaskObservationAnchorSchema.parse(expected), context, "Task")
}

export function currentTaskArtifactObservation(taskID: string): TaskArtifactObservation {
  return { task_observation: currentTaskObservationAnchor(taskID) }
}

export function assertCurrentTaskArtifactObservation(
  taskID: string,
  expected: TaskArtifactObservation,
  context: string,
): TaskArtifactObservation {
  const { task_observation } = TaskArtifactObservationSchema.parse(expected)
  return { task_observation: validateObservation(taskID, task_observation, context, "Task and its Artifact catalog") }
}
