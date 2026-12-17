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

// Settled stops cover a prefix ordered by epoch and input sequence, regardless
// of receipt order. A pending stop or deletion closes every epoch.
function waitStopBoundary(db: Database.TxOrDb, taskID: string) {
  if (taskDeletedInTransaction(db, taskID)) return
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

function waitFacts(db: Database.TxOrDb) {
  const wait = EngineTaskWaitRegistrationTable
  const creator = EngineTaskRootIngressTable
  const settlement = EngineTaskWaitSettlementTable
  return db
    .select({ wait, sequence: creator.sequence, settlement })
    .from(wait)
    .innerJoin(creator, eq(creator.id, wait.creator_ingress_id))
    .leftJoin(settlement, eq(settlement.wait_id, wait.id))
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
    const existing = waitFacts(db).where(eq(EngineTaskWaitRegistrationTable.tool_part_id, input.occurrence.toolPartID)).get()
    assertScheduledToolOccurrenceInTransaction(
      db, { ...input.occurrence, toolName: "wait" }, existing ? "read" : "register",
    )
    if (existing) {
      const { wait } = existing
      const digest = scheduledToolInputDigest("wait", {
        taskID: input.taskID,
        executionEpoch: wait.execution_epoch,
        durationMs: input.durationMs,
        reason: input.reason,
      })
      if (
        wait.project_id !== input.projectID ||
        wait.task_id !== input.taskID ||
        wait.input_digest !== digest ||
        wait.reason !== input.reason
      ) {
        throw scheduledToolOccurrenceConflict(
          { toolName: "wait", toolPartID: input.occurrence.toolPartID },
          "changed its immutable input",
        )
      }
      const stop = existing.settlement ? undefined : waitStopBoundary(db, input.taskID)
      return projectTaskWait(existing, stop, now)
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
    const stop = waitStopBoundary(db, input.taskID)
    if (!stop || taskStopCoversIngress(stop, { executionEpoch: epoch, sequence: creatorIngress.sequence })) {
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

function projectTaskWait(
  { wait, sequence, settlement }: {
    wait: typeof EngineTaskWaitRegistrationTable.$inferSelect
    sequence: number
    settlement: typeof EngineTaskWaitSettlementTable.$inferSelect | null
  },
  stop: ReturnType<typeof waitStopBoundary>,
  now: number,
): TaskWaitProjection {
  const registration = {
    id: wait.id,
    taskID: wait.task_id,
    executionEpoch: wait.execution_epoch,
    dueAt: wait.due_at,
    reason: wait.reason,
    timeCreated: wait.time_created,
  }
  if (settlement) return { ...registration, status: settlement.disposition, ingressID: settlement.ingress_id }
  const stopped = !stop || taskStopCoversIngress(stop, { executionEpoch: wait.execution_epoch, sequence })
  return { ...registration, status: stopped ? "terminal_inapplicable" : wait.due_at <= now ? "due" : "scheduled" }
}

/** Complete Task wait history across every execution epoch and settlement. */
export function listTaskWaits(taskID: string, now = Date.now()): TaskWaitProjection[] {
  return Database.transaction(db => {
    const wait = EngineTaskWaitRegistrationTable
    const rows = waitFacts(db)
      .where(eq(wait.task_id, taskID))
      .orderBy(asc(wait.due_at), asc(wait.id))
      .all()
    const stop = rows.some(row => !row.settlement) ? waitStopBoundary(db, taskID) : undefined
    return rows.map(row => projectTaskWait(row, stop, now))
  })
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
  const stop = waitStopBoundary(db, input.taskID)
  if (!stop || stop.stoppedThroughEpoch > input.executionEpoch) return []
  const stoppedThrough = stop.stoppedThroughEpoch === input.executionEpoch ? stop.stoppedThroughSequence : 0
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
  const facts = waitFacts(db).where(eq(EngineTaskWaitRegistrationTable.id, jobID)).get()
  if (
    !facts ||
    facts.wait.task_id !== input.taskID ||
    facts.wait.execution_epoch !== input.executionEpoch ||
    facts.wait.due_at !== dueAt
  ) {
    throw new TaskWaitIngressLineageError(
      `Task wait wake ${jobID} has no exact registration for Task ${input.taskID} epoch ${input.executionEpoch}`,
      "unknown_due_wait",
      jobID,
    )
  }
  const { wait } = facts
  if (wait.due_at > input.now) {
    throw new TaskWaitIngressLineageError(`Task wait wake ${jobID} is not due until ${wait.due_at}`, "not_due", jobID)
  }
  if (facts.settlement) {
    throw new TaskWaitIngressLineageError(`Task wait wake ${jobID} is already settled`, "already_settled", jobID)
  }
  const stop = waitStopBoundary(db, input.taskID)
  if (!stop || taskStopCoversIngress(stop, { executionEpoch: wait.execution_epoch, sequence: facts.sequence })) {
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
