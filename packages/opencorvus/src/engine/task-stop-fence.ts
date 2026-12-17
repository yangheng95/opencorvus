import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, and, asc, desc, eq, inArray, sql, type SQL } from "@/storage/db"
import { EngineTaskRootIngressTable } from "./engine.sql"
import {
  TASK_STOP_REQUESTED_EVENT_TYPE,
  TASK_STOP_SETTLED_EVENT_TYPE,
  TaskStopRequestedPayload,
  TaskStopSettledPayload,
} from "./cancellation-origin"

export type TaskIngressFrontier = {
  epoch: number
  sequence: number
}

export type TaskStopWaveFact = {
  requestEventID: string
  requestedAt: number
  requestedSeq: number
  stoppedThroughEpoch: number
  stoppedThroughSequence: number
  settledEventID?: string
  settledAt?: number
  settledSeq?: number
}

/**
 * Current ingress epoch for appending new Task-root ingresses.
 *
 * Stateless Squad Tasks never increment epochs on stop or follow-up. Existing
 * databases upgraded from prior versions may retain rows with epoch > 1; this
 * preserves monotonic ordering in `engine_task_root_ingress_sequence_idx` while
 * all newly created Tasks stay at epoch 1.
 */
export function currentTaskIngressEpochInTransaction(db: Database.TxOrDb, taskID: string): number {
  return latestTaskIngressInTransaction(db, taskID)?.epoch ?? 1
}

export function latestTaskIngressFrontierInTransaction(db: Database.TxOrDb, taskID: string): TaskIngressFrontier {
  const row = latestTaskIngressInTransaction(db, taskID)
  return row ? { epoch: row.epoch, sequence: row.sequence } : { epoch: 1, sequence: 0 }
}

/** (task, epoch, sequence) is unique, even for Tasks retaining earlier epochs. */
export function latestTaskIngressInTransaction(db: Database.TxOrDb, taskID: string, condition?: SQL) {
  const ingress = EngineTaskRootIngressTable
  return db
    .select({ id: ingress.id, epoch: ingress.execution_epoch, sequence: ingress.sequence, timeAccepted: ingress.time_accepted })
    .from(ingress)
    .where(and(eq(ingress.task_id, taskID), condition))
    .orderBy(desc(ingress.execution_epoch), desc(ingress.sequence))
    .limit(1)
    .get()
}

export function taskIngressWithoutDisposition(accepted?: readonly string[]) {
  return sql`NOT EXISTS (
    SELECT 1 FROM engine_artifact disposition
    WHERE disposition.task_id = ${EngineTaskRootIngressTable.task_id}
      AND disposition.kind = 'task_root_ingress_disposition'
      AND json_extract(disposition.payload, '$.ingress_id') = ${EngineTaskRootIngressTable.id}
      ${accepted ? sql`AND ${inArray(sql<string>`json_extract(disposition.payload, '$.disposition')`, [...accepted])}` : sql``}
  )`
}

export function taskStopCoversIngress(
  stop: Pick<TaskStopWaveFact, "stoppedThroughEpoch" | "stoppedThroughSequence">,
  ingress: { executionEpoch: number; sequence: number },
): boolean {
  if (ingress.executionEpoch < stop.stoppedThroughEpoch) return true
  return ingress.executionEpoch === stop.stoppedThroughEpoch && ingress.sequence <= stop.stoppedThroughSequence
}

export function listTaskStopWavesInTransaction(db: Database.TxOrDb, taskID: string): TaskStopWaveFact[] {
  const rows = db
    .select({
      id: ProtocolEventTable.id,
      type: ProtocolEventTable.type,
      causationID: ProtocolEventTable.causation_id,
      seq: ProtocolEventTable.seq,
      emittedAt: ProtocolEventTable.emitted_at,
      payload: ProtocolEventTable.payload,
    })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "task"),
        eq(ProtocolEventTable.aggregate_id, taskID),
        inArray(ProtocolEventTable.type, [TASK_STOP_REQUESTED_EVENT_TYPE, TASK_STOP_SETTLED_EVENT_TYPE]),
      ),
    )
    .orderBy(asc(ProtocolEventTable.seq), asc(ProtocolEventTable.id))
    .all()

  const settledByRequestID = new Map<
    string,
    { id: string; emittedAt: number; seq: number; epoch: number; sequence: number }
  >()
  for (const row of rows) {
    if (row.type !== TASK_STOP_SETTLED_EVENT_TYPE || !row.causationID) continue
    const parsed = TaskStopSettledPayload.parse(row.payload)
    settledByRequestID.set(row.causationID, {
      id: row.id,
      emittedAt: row.emittedAt,
      seq: row.seq,
      epoch: parsed.stopped_through_epoch,
      sequence: parsed.stopped_through_sequence,
    })
  }

  const waves: TaskStopWaveFact[] = []
  for (const row of rows) {
    if (row.type === TASK_STOP_REQUESTED_EVENT_TYPE) {
      const parsed = TaskStopRequestedPayload.parse(row.payload)
      const settled = settledByRequestID.get(row.id)
      waves.push({
        requestEventID: row.id,
        requestedAt: row.emittedAt,
        requestedSeq: row.seq,
        stoppedThroughEpoch: parsed.stopped_through_epoch,
        stoppedThroughSequence: parsed.stopped_through_sequence,
        ...(settled
          ? {
              settledEventID: settled.id,
              settledAt: settled.emittedAt,
              settledSeq: settled.seq,
            }
          : {}),
      })
      continue
    }
    if (row.type === TASK_STOP_SETTLED_EVENT_TYPE && !row.causationID) {
      const parsed = TaskStopSettledPayload.parse(row.payload)
      waves.push({
        requestEventID: row.id,
        requestedAt: row.emittedAt,
        requestedSeq: row.seq,
        stoppedThroughEpoch: parsed.stopped_through_epoch,
        stoppedThroughSequence: parsed.stopped_through_sequence,
        settledEventID: row.id,
        settledAt: row.emittedAt,
        settledSeq: row.seq,
      })
    }
  }
  return waves
}

// Settled stops cover an ordered prefix, regardless of receipt order.
// A pending stop fences every epoch until its settlement arrives.
export function taskStopBoundaryInTransaction(db: Database.TxOrDb, taskID: string) {
  let stoppedThroughEpoch = 0
  let stoppedThroughSequence = 0
  for (const stop of listTaskStopWavesInTransaction(db, taskID)) {
    if (!stop.settledEventID) return
    if (taskStopCoversIngress(stop, { executionEpoch: stoppedThroughEpoch, sequence: stoppedThroughSequence })) {
      stoppedThroughEpoch = stop.stoppedThroughEpoch
      stoppedThroughSequence = stop.stoppedThroughSequence
    }
  }
  return { stoppedThroughEpoch, stoppedThroughSequence }
}

export function findPendingTaskStopWaveInTransaction(db: Database.TxOrDb, taskID: string): TaskStopWaveFact | undefined {
  return listTaskStopWavesInTransaction(db, taskID).find((wave) => !wave.settledEventID)
}

export function findPendingTaskStopWave(taskID: string): TaskStopWaveFact | undefined {
  return Database.use((db) => findPendingTaskStopWaveInTransaction(db, taskID))
}

export function isTaskStoppingInTransaction(db: Database.TxOrDb, taskID: string): boolean {
  return findPendingTaskStopWaveInTransaction(db, taskID) !== undefined
}

export function isTaskStopping(taskID: string): boolean {
  return Database.use((db) => isTaskStoppingInTransaction(db, taskID))
}

export function latestSettledTaskStopWaveInTransaction(db: Database.TxOrDb, taskID: string): TaskStopWaveFact | undefined {
  return listTaskStopWavesInTransaction(db, taskID)
    .filter((wave) => wave.settledEventID !== undefined)
    .at(-1)
}

export function latestTaskStopSettledAtInTransaction(db: Database.TxOrDb, taskID: string): number | undefined {
  const row = db
    .select({ emittedAt: ProtocolEventTable.emitted_at })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "task"),
        eq(ProtocolEventTable.aggregate_id, taskID),
        eq(ProtocolEventTable.type, TASK_STOP_SETTLED_EVENT_TYPE),
      ),
    )
    .orderBy(desc(ProtocolEventTable.seq))
    .limit(1)
    .get()
  return row?.emittedAt
}

export function factSupersededByTaskStopWaveInTransaction(
  db: Database.TxOrDb,
  taskID: string,
  factCreatedAt: number,
): boolean {
  return taskStopSupersedesFact(latestTaskStopSettledAtInTransaction(db, taskID), factCreatedAt)
}

export function taskStopSupersedesFact(latestStopSettledAt: number | undefined, factCreatedAt: number): boolean {
  return latestStopSettledAt !== undefined && latestStopSettledAt >= factCreatedAt
}
