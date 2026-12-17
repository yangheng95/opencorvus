import { Identifier } from "@/id/id"
import { Database, and, asc, eq, gt, isNull, sql } from "@/storage/db"
import { MessageTable } from "@/session/session.sql"
import {
  assertScheduledToolOccurrenceInTransaction,
  scheduledToolInputDigest,
  scheduledToolOccurrenceConflict,
  type ScheduledToolOccurrence,
} from "@/scheduler/tool-occurrence"
import {
  EngineTaskRootIngressTable,
  EngineTaskTable,
  EngineTaskWaitRegistrationTable,
  EngineTaskWaitSettlementTable,
} from "./engine.sql"
import {
  currentTaskIngressEpochInTransaction,
  latestTaskIngressInTransaction,
  isTaskStoppingInTransaction,
  listTaskStopWavesInTransaction,
  taskStopCoversIngress,
} from "./task-stop-fence"
import { currentControlLeaseInTransaction } from "./control-lease"
import { taskDeletedInTransaction } from "./store"

export type TaskWaitToolOccurrence = Omit<ScheduledToolOccurrence, "toolName">

export class TaskWaitIngressLineageError extends Error {
  override readonly name = "TaskWaitIngressLineageError"

  constructor(
    message: string,
    readonly code: "malformed_due_identity" | "unknown_due_wait" | "not_due" | "already_settled" | "stopped_wait",
    readonly waitID?: string,
  ) {
    super(message)
  }
}

export type TaskWaitProjection = {
  id: string
  taskID: string
  executionEpoch: number
  dueAt: number
  reason: string
  status: "scheduled" | "due" | "due_ingress_accepted" | "superseded" | "terminal_inapplicable"
  ingressID?: string
  timeCreated: number
}

function assertDuration(durationMs: number): void {
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
    throw new Error(`Invalid Task wait duration: ${durationMs}`)
  }
}

function waitStopBoundary(db: Database.TxOrDb, taskID: string, epoch: number): number | undefined {
  if (taskDeletedInTransaction(db, taskID)) return undefined
  // Registration binds the creator to this epoch. The union of settled
  // stops within it is a prefix, even if their receipts arrive out of order.
  let stoppedThrough = 0
  for (const stop of listTaskStopWavesInTransaction(db, taskID)) {
    if (!stop.settledEventID || stop.stoppedThroughEpoch > epoch) return undefined
    if (stop.stoppedThroughEpoch === epoch) {
      stoppedThrough = Math.max(stoppedThrough, stop.stoppedThroughSequence)
    }
  }
  return stoppedThrough
}

export function createTaskWait(input: {
  taskID: string
  projectID: string
  durationMs: number
  reason: string
  occurrence: TaskWaitToolOccurrence
  now?: number
}): TaskWaitProjection {
  assertDuration(input.durationMs)
  return Database.immediateTransaction((db) => {
    const now = input.now ?? Date.now()
    const existing = db
      .select()
      .from(EngineTaskWaitRegistrationTable)
      .where(eq(EngineTaskWaitRegistrationTable.tool_part_id, input.occurrence.toolPartID))
      .get()
    assertScheduledToolOccurrenceInTransaction(
      db, { ...input.occurrence, toolName: "wait" }, existing ? "read" : "register",
    )
    if (existing) {
      const digest = scheduledToolInputDigest("wait", {
        taskID: input.taskID,
        executionEpoch: existing.execution_epoch,
        durationMs: input.durationMs,
        reason: input.reason,
      })
      if (
        existing.project_id !== input.projectID ||
        existing.task_id !== input.taskID ||
        existing.input_digest !== digest ||
        existing.reason !== input.reason
      ) {
        throw scheduledToolOccurrenceConflict(
          { toolName: "wait", toolPartID: input.occurrence.toolPartID },
          "changed its immutable input",
        )
      }
      return projectTaskWaitInTransaction(db, existing, now)
    }
    const task = db
      .select({ id: EngineTaskTable.id })
      .from(EngineTaskTable)
      .where(and(eq(EngineTaskTable.id, input.taskID), eq(EngineTaskTable.project_id, input.projectID)))
      .get()
    if (!task) throw new Error(`Task wait target does not exist in Project: ${input.taskID}`)
    const creatorIngress = latestTaskIngressInTransaction(db, input.taskID)
    const creatorLease = creatorIngress && currentControlLeaseInTransaction(db, "task_root_ingress", creatorIngress.id)
    const creatorMessage = db.select().from(MessageTable).where(eq(MessageTable.id, input.occurrence.messageID)).get()
    const creatorActivationID =
      creatorMessage?.data.role === "assistant" && "activationID" in creatorMessage.data
        ? creatorMessage.data.activationID
        : undefined
    if (!creatorIngress || !creatorLease || creatorLease.id !== creatorActivationID || creatorLease.expires_at <= now) {
      throw scheduledToolOccurrenceConflict(
        { toolName: "wait", toolPartID: input.occurrence.toolPartID },
        "no longer owns the latest Task input",
      )
    }
    const epoch = creatorIngress.epoch
    const stoppedThrough = waitStopBoundary(db, input.taskID, epoch)
    if (stoppedThrough === undefined || creatorIngress.sequence <= stoppedThrough) {
      throw scheduledToolOccurrenceConflict(
        { toolName: "wait", toolPartID: input.occurrence.toolPartID },
        "belongs to a stopped or deleted Task execution",
      )
    }
    const digest = scheduledToolInputDigest("wait", {
      taskID: input.taskID,
      executionEpoch: epoch,
      durationMs: input.durationMs,
      reason: input.reason,
    })
    const id = Identifier.deterministic("automation", `task-wait-v1\0${input.occurrence.toolPartID}`)
    const dueAt = now + input.durationMs
    db.insert(EngineTaskWaitRegistrationTable)
      .values({
        id,
        task_id: input.taskID,
        project_id: input.projectID,
        execution_epoch: epoch,
        due_at: dueAt,
        reason: input.reason,
        tool_part_id: input.occurrence.toolPartID,
        creator_ingress_id: creatorIngress.id,
        creator_activation_id: creatorLease.id,
        input_digest: digest,
        time_created: now,
      })
      .run()
    return {
      id,
      taskID: input.taskID,
      executionEpoch: epoch,
      dueAt,
      reason: input.reason,
      timeCreated: now,
      status: "scheduled",
    }
  })
}

function taskWaitCoveredByStopInTransaction(
  db: Database.TxOrDb,
  row: Pick<typeof EngineTaskWaitRegistrationTable.$inferSelect, "task_id" | "creator_ingress_id" | "execution_epoch">,
): boolean {
  if (taskDeletedInTransaction(db, row.task_id)) return true
  const stops = listTaskStopWavesInTransaction(db, row.task_id).filter((wave) => wave.settledEventID !== undefined)
  if (stops.length === 0) return false
  const creatorIngress = db
    .select({ epoch: EngineTaskRootIngressTable.execution_epoch, sequence: EngineTaskRootIngressTable.sequence })
    .from(EngineTaskRootIngressTable)
    .where(eq(EngineTaskRootIngressTable.id, row.creator_ingress_id))
    .get()
  if (!creatorIngress) return true
  return stops.some((stop) =>
    taskStopCoversIngress(stop, { executionEpoch: creatorIngress.epoch, sequence: creatorIngress.sequence }),
  )
}

function projectTaskWaitInTransaction(
  db: Database.TxOrDb,
  row: typeof EngineTaskWaitRegistrationTable.$inferSelect,
  now = Date.now(),
): TaskWaitProjection {
  const settlement = db
    .select()
    .from(EngineTaskWaitSettlementTable)
    .where(eq(EngineTaskWaitSettlementTable.wait_id, row.id))
    .get()
  if (settlement) {
    return {
      id: row.id,
      taskID: row.task_id,
      executionEpoch: row.execution_epoch,
      dueAt: row.due_at,
      reason: row.reason,
      status: settlement.disposition,
      ingressID: settlement.ingress_id,
      timeCreated: row.time_created,
    }
  }
  const stopped = taskWaitCoveredByStopInTransaction(db, row) || isTaskStoppingInTransaction(db, row.task_id)
  const status = stopped ? "terminal_inapplicable" : row.due_at <= now ? "due" : "scheduled"
  return {
    id: row.id,
    taskID: row.task_id,
    executionEpoch: row.execution_epoch,
    dueAt: row.due_at,
    reason: row.reason,
    status,
    timeCreated: row.time_created,
  }
}

/** Complete Task wait history across every execution epoch and settlement. */
export function listTaskWaits(taskID: string, now = Date.now()): TaskWaitProjection[] {
  return Database.use((db) =>
    db
      .select()
      .from(EngineTaskWaitRegistrationTable)
      .where(eq(EngineTaskWaitRegistrationTable.task_id, taskID))
      .orderBy(asc(EngineTaskWaitRegistrationTable.due_at), asc(EngineTaskWaitRegistrationTable.id))
      .all()
      .map((row) => projectTaskWaitInTransaction(db, row, now)),
  )
}

export function listCurrentTaskWaits(input: { taskID: string; limit: number; now?: number }): TaskWaitProjection[] {
  return Database.transaction((db) =>
    listCurrentTaskWaitsInTransaction(db, {
      ...input,
      executionEpoch: currentTaskIngressEpochInTransaction(db, input.taskID),
      now: input.now ?? Date.now(),
    }),
  )
}

export function listCurrentTaskWaitsInTransaction(
  db: Database.TxOrDb,
  input: { taskID: string; executionEpoch: number; limit: number; now: number },
): TaskWaitProjection[] {
  if (!Number.isSafeInteger(input.limit) || input.limit <= 0) {
    throw new Error("Current Task wait query limit must be a positive safe integer")
  }
  const stoppedThrough = waitStopBoundary(db, input.taskID, input.executionEpoch)
  if (stoppedThrough === undefined) return []
  const wait = EngineTaskWaitRegistrationTable
  const creator = EngineTaskRootIngressTable
  const settlement = EngineTaskWaitSettlementTable
  return db
    .select({
      id: wait.id,
      taskID: wait.task_id,
      executionEpoch: wait.execution_epoch,
      dueAt: wait.due_at,
      reason: wait.reason,
      timeCreated: wait.time_created,
    })
    .from(wait)
    .innerJoin(creator, eq(creator.id, wait.creator_ingress_id))
    .leftJoin(settlement, eq(settlement.wait_id, wait.id))
    .where(
      and(
        eq(wait.task_id, input.taskID),
        eq(wait.execution_epoch, input.executionEpoch),
        gt(creator.sequence, stoppedThrough),
        isNull(settlement.wait_id),
      ),
    )
    .orderBy(asc(wait.due_at), asc(wait.id))
    .limit(input.limit)
    .all()
    .map((row) => ({ ...row, status: row.dueAt <= input.now ? "due" : "scheduled" }))
}

/**
 * Resolve the sole supersede exception from persisted wait authority.
 * A payload cannot name itself into the due path: source, job, Fire, deadline,
 * Task, epoch and unsettled registration must all be the same occurrence.
 */
export function exactDueTaskWaitForIngressInTransaction(
  db: Database.TxOrDb,
  input: {
    taskID: string
    executionEpoch: number
    source: string
    sourceID: string
    inlinePayload?: Record<string, unknown>
    now: number
  },
): string | undefined {
  if (!("taskWaitWake" in (input.inlinePayload ?? {}))) return undefined
  const wake = input.inlinePayload?.taskWaitWake
  const record = wake && typeof wake === "object" ? (wake as Record<string, unknown>) : undefined
  const jobID = typeof record?.jobID === "string" ? record.jobID : undefined
  const fireID = typeof record?.fireID === "string" ? record.fireID : undefined
  const dueAt = typeof record?.dueAt === "number" ? record.dueAt : undefined
  if (
    input.source !== "inline" ||
    !jobID ||
    fireID !== jobID ||
    input.sourceID !== jobID ||
    !Number.isSafeInteger(dueAt)
  ) {
    throw new TaskWaitIngressLineageError(
      `Task wait wake has no exact source/job/Fire identity: ${input.source}:${input.sourceID}`,
      "malformed_due_identity",
      jobID,
    )
  }
  const wait = db
    .select()
    .from(EngineTaskWaitRegistrationTable)
    .where(eq(EngineTaskWaitRegistrationTable.id, jobID))
    .get()
  if (
    !wait ||
    wait.task_id !== input.taskID ||
    wait.execution_epoch !== input.executionEpoch ||
    wait.due_at !== dueAt
  ) {
    throw new TaskWaitIngressLineageError(
      `Task wait wake ${jobID} has no exact registration for Task ${input.taskID} epoch ${input.executionEpoch}`,
      "unknown_due_wait",
      jobID,
    )
  }
  if (wait.due_at > input.now) {
    throw new TaskWaitIngressLineageError(`Task wait wake ${jobID} is not due until ${wait.due_at}`, "not_due", jobID)
  }
  const settlement = db
    .select({ waitID: EngineTaskWaitSettlementTable.wait_id })
    .from(EngineTaskWaitSettlementTable)
    .where(eq(EngineTaskWaitSettlementTable.wait_id, jobID))
    .get()
  if (settlement) {
    throw new TaskWaitIngressLineageError(`Task wait wake ${jobID} is already settled`, "already_settled", jobID)
  }
  if (isTaskStoppingInTransaction(db, input.taskID) || taskWaitCoveredByStopInTransaction(db, wait)) {
    throw new TaskWaitIngressLineageError(`Task wait wake ${jobID} is stopped`, "stopped_wait", jobID)
  }
  return jobID
}

/** Every new ingress consumes the outstanding waits of its own epoch in the acceptance transaction. */
export function settleTaskWaitsForIngressInTransaction(
  db: Database.TxOrDb,
  ingress: typeof EngineTaskRootIngressTable.$inferSelect,
  dueWaitID: string | undefined,
): void {
  const wait = EngineTaskWaitRegistrationTable
  const settlement = EngineTaskWaitSettlementTable
  db.run(sql`
    INSERT INTO ${settlement} (wait_id, ingress_id, disposition, time_created)
    SELECT ${wait.id}, ${ingress.id},
           CASE WHEN ${wait.id} = ${dueWaitID ?? null} THEN 'due_ingress_accepted' ELSE 'superseded' END,
           ${ingress.time_accepted}
    FROM ${wait}
    LEFT JOIN ${settlement} ON ${settlement.wait_id} = ${wait.id}
    WHERE ${wait.task_id} = ${ingress.task_id}
      AND ${wait.execution_epoch} = ${ingress.execution_epoch}
      AND ${settlement.wait_id} IS NULL
  `)
}
