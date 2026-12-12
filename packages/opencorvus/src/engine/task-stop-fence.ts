import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, and, asc, desc, eq, inArray } from "@/storage/db"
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
  const row = db
    .select({ epoch: EngineTaskRootIngressTable.execution_epoch })
    .from(EngineTaskRootIngressTable)
    .where(eq(EngineTaskRootIngressTable.task_id, taskID))
    .orderBy(desc(EngineTaskRootIngressTable.execution_epoch))
    .limit(1)
    .get()
  return row?.epoch ?? 1
}

export function latestTaskIngressFrontierInTransaction(db: Database.TxOrDb, taskID: string): TaskIngressFrontier {
  const row = db
    .select({
      epoch: EngineTaskRootIngressTable.execution_epoch,
      sequence: EngineTaskRootIngressTable.sequence,
    })
    .from(EngineTaskRootIngressTable)
    .where(eq(EngineTaskRootIngressTable.task_id, taskID))
    .orderBy(desc(EngineTaskRootIngressTable.execution_epoch), desc(EngineTaskRootIngressTable.sequence))
    .limit(1)
    .get()
  return row ? { epoch: row.epoch, sequence: row.sequence } : { epoch: 1, sequence: 0 }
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
