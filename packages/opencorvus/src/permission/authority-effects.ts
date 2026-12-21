import { Database, and, desc, eq, inArray, sql } from "@/storage/db"
import { ProviderError } from "@/provider/error"
import { redactInlinePayloads } from "@/util/inline-base64"
import { AwaitTimeoutError } from "@/util/await-with-timeout"
import { isDeepStrictEqual } from "node:util"
import { PermissionExecutionResultTable, PermissionLedgerTable } from "./permission.sql"
import { durableExecutionResult } from "./execution-result"
import { acquireControlLeaseInTransaction, assertControlLeaseInTransaction, ControlLeaseFenceLostError, controlLeaseAuthorityInTransaction, releaseControlLeaseInTransaction, releaseControlLeaseOnErrorPath, renewControlLease, sameControlLeaseAuthority, subscribeControlLeaseRelease } from "@/engine/control-lease"
import { observeProcessLiveness, ProcessLivenessOwnerUnavailableError, type ProcessLivenessReference } from "@/engine/process-liveness"
import { SessionDeletionRuntimeNotSettledError } from "@/session/deletion-cleanup"
import { type EffectLease, McpTask, log, Request, executionContext } from "./authority-contracts"
import { ledgerEventID } from "./authority-policy"
import { type LedgerRow, appendEvent } from "./authority-ledger"
export function assertSessionDeletionDeadline(deadline: number | undefined, label: string): void {
  if (deadline === undefined || Date.now() < deadline) return
  throw new SessionDeletionRuntimeNotSettledError(`Session deletion exceeded its deadline while ${label}`)
}


function effectIdentity(lease: EffectLease) {
  return { target: "effect" as const, targetID: lease.targetID, leaseID: lease.id,
    ownerOccurrenceID: lease.ownerOccurrenceID }
}

function effectFence(lease: EffectLease) {
  return { ...effectIdentity(lease), now: Date.now() }
}

export function readEffectLease(db: Database.TxOrDb, attempt: string) {
  const current = controlLeaseAuthorityInTransaction(db, "effect", attempt, () =>
    new ProcessLivenessOwnerUnavailableError(`Permission execution ${attempt} has inconsistent effect lease grants`),
  )
  if (!current)
    throw new ProcessLivenessOwnerUnavailableError(`Permission execution ${attempt} has no physical effect lease`)
  return current
}

/** Recover only the exact MCP task after physical death or a proven handback.
 * Natural expiry never establishes that a live executor released its effect. */
function acquireEffectLease(attempt: string, owner: ProcessLivenessReference, task: McpTask): EffectLease | undefined {
  for (;;) {
    const observed = Database.use((db) => readEffectLease(db, attempt))
    const liveness = observeProcessLiveness(observed.lease.owner_occurrence_id)
    if (!observed.released && liveness !== "dead_or_reused") return
    const result = Database.immediateTransaction((db) => {
      const current = readEffectLease(db, attempt)
      if (!sameControlLeaseAuthority(current, observed)) return { retry: true as const }
      const outcome = db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.outcome_slot, attempt)).get()
      if (outcome) return { retry: false as const }
      const currentTask = currentTaskForAttempt(attempt)
      if (currentTask?.taskId !== task.taskId)
        throw new Error(`Permission execution ${attempt} changed its MCP task during effect admission`)
      owner.assertOwnedInTransaction(db, owner.occurrenceID)
      const now = Date.now()
      if (current.lease.expires_at > now) releaseControlLeaseInTransaction(db, {
        target: "effect", targetID: attempt, leaseID: current.lease.id,
        ownerOccurrenceID: current.lease.owner_occurrence_id, now,
      })
      const acquired = acquireControlLeaseInTransaction(db, {
        target: "effect", targetID: attempt, ownerOccurrenceID: owner.occurrenceID, now, leaseMilliseconds: 120_000,
      })
      if (!acquired.acquired) return { retry: false as const }
      return { retry: false as const, lease: { id: acquired.lease.id, ownerOccurrenceID: owner.occurrenceID, targetID: attempt } }
    })
    if (result.retry) continue
    return result.lease
  }
}

export async function executeUnderEffectLease<T>(lease: EffectLease, execute: () => Promise<T>): Promise<T> {
  const heartbeat = setInterval(() => {
    try {
      renewControlLease({ ...effectIdentity(lease), leaseMilliseconds: 120_000 })
    } catch (error) {
      // The outcome transaction checks the fence. A transient renewal failure
      // cannot classify the effect and the next heartbeat may still renew it.
      log.warn("effect lease renewal failed", { attemptID: lease.targetID, errorName: error instanceof Error ? error.name : "unknown" })
    }
  }, 30_000)
  heartbeat.unref?.()
  try {
    return await execute()
  } finally {
    clearInterval(heartbeat)
  }
}

/**
 * Give up ownership of an attempt this process is no longer executing.
 *
 * An attempt can end without a terminal receipt: the durable MCP task is
 * still open, so the effect outcome is genuinely unknown and must stay
 * recoverable. What must not survive is this process's claim on it — the
 * lease otherwise keeps the exact attempt unclaimable for its full duration,
 * and recovery in the next process waits on an owner that no longer exists.
 */
export function abandonEffectLease(lease: EffectLease): void {
  const handback = releaseControlLeaseOnErrorPath(effectFence(lease))
  if (handback.error) {
    log.warn("permission effect lease could not be handed back", {
      attempt: lease.targetID,
      error: handback.error instanceof Error ? handback.error.message : String(handback.error),
    })
  }
}

function commitEffect(lease: EffectLease, write: (db: Database.TxOrDb, now: number) => void): void {
  Database.immediateTransaction(db => {
    const fence = effectFence(lease)
    assertControlLeaseInTransaction(db, fence)
    write(db, fence.now)
    releaseControlLeaseInTransaction(db, fence)
  })
}

export function executionFailureText(text: string): string {
  return redactInlinePayloads(ProviderError.redactSensitiveProviderPayload(text))
}

export function appendEffectOutcome(request: Request, lease: EffectLease, error: unknown): void {
  const reason = error instanceof Error
    ? `${executionFailureText(error.name)}: ${executionFailureText(error.message)}`
    : executionFailureText(String(error))
  commitEffect(lease, (db, now) => {
    db.insert(PermissionLedgerTable).values({
      id: ledgerEventID(),
      request_id: request.id,
      event_type: "execution_failed",
      attempt_id: lease.targetID,
      outcome_slot: lease.targetID,
      time_created: now,
      reason,
    }).run()
  })
}

export function completeExecution<T>(request: Request, lease: EffectLease, result: T): T {
  const durable = durableExecutionResult(result)
  commitEffect(lease, (db, settledAt) => {
    const eventID = ledgerEventID()
    db.insert(PermissionExecutionResultTable)
      .values({
        attempt_id: lease.targetID,
        result: durable.payload,
        time_created: settledAt,
      })
      .onConflictDoNothing()
      .run()
    db.insert(PermissionLedgerTable).values({
      id: eventID,
      request_id: request.id,
      event_type: "execution_succeeded",
      attempt_id: lease.targetID,
      outcome_slot: lease.targetID,
      time_created: settledAt,
    }).run()
    // Retire inline success with its result so project recovery cannot
    // replay a live Turn's Tool onto its still-streaming assistant Message.
    if (request.mode === "full_access") {
      db.insert(PermissionLedgerTable)
        .values({
          id: ledgerEventID(),
          request_id: request.id,
          event_type: "stale",
          source_event_id: eventID,
          reason: "Full-access inline execution committed its durable result",
          time_created: Date.now(),
        })
        .run()
    }
  })
  return result
}

const EFFECT_WAIT_MS = 10_000
const EFFECT_RECHECK_MS = 250

export async function awaitExecutionSettlement(
  attempt: string,
  wait: { owner: ProcessLivenessReference; signal?: AbortSignal } | { deletionDeadline: number | undefined },
): Promise<{ outcome: LedgerRow } | { lease: EffectLease }> {
  const end = Date.now() + EFFECT_WAIT_MS
  const deletionDeadline = "deletionDeadline" in wait ? wait.deletionDeadline : undefined
  const signal = "owner" in wait ? wait.signal : undefined
  let task: McpTask | undefined
  for (;;) {
    signal?.throwIfAborted()
    assertSessionDeletionDeadline(deletionDeadline, `waiting for Permission execution ${attempt}`)
    const outcome = Database.use(db =>
      db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.outcome_slot, attempt)).get(),
    )
    if (outcome) return { outcome }
    if ("owner" in wait) {
      task ??= currentTaskForAttempt(attempt)
      // Every contender can wait for the original receipt. Only an exact
      // protocol task can transfer execution to another owner.
      if (task) {
        const lease = acquireEffectLease(attempt, wait.owner, task)
        if (lease) return { lease }
      }
    }
    const remaining = Math.min(end, deletionDeadline ?? end) - Date.now()
    if (remaining <= 0) {
      if ("owner" in wait) throw new AwaitTimeoutError(`Permission execution ${attempt} settlement`, EFFECT_WAIT_MS)
      throw new SessionDeletionRuntimeNotSettledError(`Permission execution ${attempt} did not settle before Session deletion`)
    }

    // Local release wakes every contender. Another process may exit without a
    // commit, so periodically recheck the physical owner and durable outcome.
    await new Promise<void>(resolve => {
      const stop = subscribeControlLeaseRelease("effect", attempt, wake)
      const timer = setTimeout(wake, Math.min(remaining, EFFECT_RECHECK_MS))
      signal?.addEventListener("abort", wake, { once: true })
      function wake() {
        signal?.removeEventListener("abort", wake)
        clearTimeout(timer)
        stop()
        resolve()
      }
    })
  }
}

export function currentTaskForAttempt(attempt: string): McpTask | undefined {
  const row = Database.use(db => db.select({ metadata: PermissionLedgerTable.metadata })
    .from(PermissionLedgerTable).where(and(
      eq(PermissionLedgerTable.attempt_id, attempt),
      inArray(PermissionLedgerTable.event_type, ["mcp_task_created", "mcp_task_status"]),
    )).orderBy(desc(sql`rowid`)).get())
  return row && McpTask.safeParse(row.metadata?.task).data
}

function mcpExecution() {
  const context = executionContext.getStore()
  if (!context) throw new Error("MCP Tool execution is outside the canonical permission authority")
  if (!context.active) throw new ControlLeaseFenceLostError(`MCP execution ${context.lease.targetID} has ended`)
  Database.use(db => assertControlLeaseInTransaction(db, effectFence(context.lease)))
  return context
}

export function requireMcpExecutionContext(): { recovering: boolean; task?: McpTask } {
  const context = mcpExecution()
  return { recovering: context.recovering, task: currentTaskForAttempt(context.lease.targetID) }
}

// This callback has the response. Later validation or plugin failures
// belong to this execution and must not start another result delivery.
export function markMcpTaskResultReceived(): void {
  mcpExecution().mcpResultReceived = true
}

export function recordMcpTask(taskInput: McpTask): McpTask {
  const task = McpTask.parse(taskInput)
  return Database.immediateTransaction(() => {
    const { request, lease } = mcpExecution()
    const existing = currentTaskForAttempt(lease.targetID)
    if (existing && existing.taskId !== task.taskId) {
      throw new Error(
        `Permission execution ${lease.targetID} changed MCP task identity from ${existing.taskId} to ${task.taskId}`,
      )
    }
    if (isDeepStrictEqual(existing, task)) return task
    appendEvent(request, existing ? "mcp_task_status" : "mcp_task_created", {
      attempt_id: lease.targetID,
      metadata: { task },
    })
    return task
  })
}
