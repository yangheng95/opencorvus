import { permissionAttemptIdentity as attemptID } from "./ledger-facts"
import { Bus } from "@/bus"
import { Instance, type ProjectDeletionAdmission } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Database, and, eq, inArray, sql } from "@/storage/db"
import { alias } from "drizzle-orm/sqlite-core"
import { fn } from "@opencorvus-ai/util/fn"
import { awaitWithAbort } from "@/util/abort"
import { AwaitTimeoutError, withTimeout } from "@/util/await-with-timeout"
import { PermissionLedgerTable, PermissionPolicyTable } from "./permission.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { SessionTable } from "@/session/session.sql"
import { SessionEventLog } from "@/session/event-log"
import { releaseControlLeaseInTransaction, sameControlLeaseAuthority } from "@/engine/control-lease"
import { observeProcessLiveness } from "@/engine/process-liveness"
import { DeclarativeHooks } from "@/hooks"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { SessionDeletionRuntimeNotSettledError } from "@/session/deletion-cleanup"
import { Request, type Waiter, Event, PermissionPausedError, type InvocationIdentity, Mode, log, Decision } from "./authority-contracts"
import { decisionFor, settlePendingTerminationInTransaction, requestFromRow, appendEvent } from "./authority-ledger"
import { policyRevision, requestID } from "./authority-policy"
import { assertSessionDeletionDeadline, currentTaskForAttempt, readEffectLease } from "./authority-effects"

const MAX_RECORDED_POLICY_SESSIONS = 1_024
const state = createInstanceState(
  async () => {
    reconcileInterruptedAttempts()
    const waiters = new Map<string, Set<Waiter>>()
    const recordedPolicySessions = new Set<string>()
    const projectID = Instance.project.id
    const unsubscribe = Bus.subscribe(Event.Terminated, ({ properties }) => {
      if (properties.projectID !== projectID || !waiters.has(properties.requestID)) return
      const settled = decisionFor(properties.requestID)
      if (settled?.id !== properties.ledgerEventID || settled.event_type !== properties.status) return
      releaseWaiters(waiters, properties.requestID)
    })
    let stopPeer: (() => void) | undefined
    function updatePeerWatch() {
      if (!waiters.size) {
        stopPeer?.()
        stopPeer = undefined
        return
      }
      stopPeer ??= SessionEventLog.subscribeExternalDatabaseWake(() => {
        if (!waiters.size) return
        try {
          // A peer commit is only a wake signal. Each caller still reads
          // its canonical authority before continuing.
          const slots = Database.use(db => db.select({ id: PermissionLedgerTable.decision_slot })
            .from(PermissionLedgerTable)
            .where(inArray(PermissionLedgerTable.decision_slot, [...waiters.keys()])).all())
          for (const { id } of slots) if (id) releaseWaiters(waiters, id)
        } catch (error) {
          const failure = error instanceof Error ? error : new Error(String(error))
          for (const id of waiters.keys()) releaseWaiters(waiters, id, failure)
        }
      })
    }
    return { waiters, recordedPolicySessions, unsubscribe, updatePeerWatch }
  },
  async (current) => {
    current.unsubscribe()
    for (const id of current.waiters.keys()) releaseWaiters(current.waiters, id, new PermissionPausedError(id))
    current.updatePeerWatch()
    current.recordedPolicySessions.clear()
  },
  "permission-authority",
)

function rememberRecordedPolicySession(sessions: Set<string>, key: string): void {
  sessions.delete(key)
  sessions.add(key)
  while (sessions.size > MAX_RECORDED_POLICY_SESSIONS) {
    const oldest = sessions.keys().next().value
    if (oldest === undefined) break
    sessions.delete(oldest)
  }
}

export async function policyForSession(
  input: InvocationIdentity,
  mode: Mode,
): Promise<{ mode: Mode; revision: string }> {
  // Only the initial audit row is cached. Each invocation uses its owner's
  // current effective session mode, including changes since the first call.
  const revision = policyRevision(input.projectID, input.sessionID, mode)
  const current = await state()
  const policyKey = `${Database.Path()}\0${input.sessionID}`
  if (current.recordedPolicySessions.has(policyKey)) {
    rememberRecordedPolicySession(current.recordedPolicySessions, policyKey)
    return { mode, revision }
  }
  const stored = Database.use((db) =>
    db.select().from(PermissionPolicyTable).where(eq(PermissionPolicyTable.session_id, input.sessionID)).get(),
  )
  if (!stored) {
    Database.immediateTransaction((db) => {
      const existing = db
        .select()
        .from(PermissionPolicyTable)
        .where(eq(PermissionPolicyTable.session_id, input.sessionID))
        .get()
      if (existing) return
      db.insert(PermissionPolicyTable)
        .values({
          session_id: input.sessionID,
          project_id: input.projectID,
          mode,
          revision,
          time_created: Date.now(),
        })
        .run()
    })
  }
  rememberRecordedPolicySession(current.recordedPolicySessions, policyKey)
  return { mode, revision }
}

export async function settlePendingTermination(
  request: Request,
  status: "cancelled" | "stale",
  extra: Partial<typeof PermissionLedgerTable.$inferInsert>,
  owner = { projectID: Instance.project.id, directory: Instance.directory },
  options: { deadline?: number; projectDeletionAdmission?: ProjectDeletionAdmission } = {},
) {
  const result = Database.immediateTransaction((db) => settlePendingTerminationInTransaction(
    db, request, status, extra, owner, "caller",
  ))
  // The Terminated subscriber also releases waiters. Count the local handoff
  // before delivering that event so a live invocation is not resumed as orphaned.
  try {
    const waiterCount = await awaitWithinSessionDeletionDeadline(
      releaseDecisionWaiters(request, owner, options.projectDeletionAdmission),
      options.deadline,
      `releasing Permission waiters for ${request.id}`,
    )
    return { ...result, waiterCount }
  } finally {
    if (result.publication) await Bus.deliverIfActive(result.publication)
  }
}

function releaseWaiters(registry: Map<string, Set<Waiter>>, requestID: string, error?: Error): number {
  const waiters = registry.get(requestID)
  if (!waiters) return 0
  registry.delete(requestID)
  for (const wake of waiters) wake(error)
  return waiters.size
}

export function permissionSessionOwner(request: Request) {
  return Database.use((db) => db
    .select({ projectID: SessionTable.project_id, directory: SessionTable.directory })
    .from(SessionTable)
    .where(and(eq(SessionTable.id, request.sessionID), eq(SessionTable.project_id, request.projectID)))
    .get())
}

export async function hasLiveWaiter(
  request: Request,
  owner = permissionSessionOwner(request),
): Promise<boolean> {
  if (!owner) return false
  const present = await Instance.tryProvideActive({
    directory: owner.directory,
    admission: "identity",
    fn: async () => {
      if (Instance.project.id !== owner.projectID) return false
      return Boolean((await state()).waiters.get(request.id)?.size)
    },
  })
  return present === true
}

async function releaseDecisionWaiters(
  request: Request,
  owner = permissionSessionOwner(request),
  projectDeletionAdmission?: ProjectDeletionAdmission,
): Promise<number> {
  // Decisions are project-wide, but the suspended invocation belongs to a directory.
  if (!owner) return 0
  const released = await Instance.tryProvideActive({
    directory: owner.directory,
    admission: "identity",
    projectDeletionAdmission,
    fn: async () => {
      if (Instance.project.id !== owner.projectID) throw new Error(`Permission ${request.id} Project changed`)
      return releaseWaiters((await state()).waiters, request.id)
    },
  })
  return released ?? 0
}

export async function deliverDecision(publication: Bus.Publication | undefined, pending?: Request) {
  let released = 0
  try {
    if (publication) await publication.retry()
  } finally {
    // The decision is committed even if an observer fails during delivery.
    if (pending) released = await releaseDecisionWaiters(pending)
  }
  return released
}

export async function awaitWithinSessionDeletionDeadline<T>(
  settled: Promise<T>,
  deadline: number | undefined,
  label: string,
): Promise<T> {
  if (deadline === undefined) return await settled
  assertSessionDeletionDeadline(deadline, label)
  try {
    return await withTimeout(settled, Math.max(1, deadline - Date.now()), label)
  } catch (error) {
    if (error instanceof AwaitTimeoutError) {
      throw new SessionDeletionRuntimeNotSettledError(`Session deletion exceeded its deadline while ${label}`)
    }
    throw error
  }
}

export async function waitForDecision(request: Request, signal?: AbortSignal): Promise<void> {
  const projectDir = Instance.directory
  const { waiters, updatePeerWatch } = await state()
  signal?.throwIfAborted()
  const waiting = Promise.withResolvers<Error | undefined>()
  const siblings = waiters.get(request.id) ?? new Set<Waiter>()
  siblings.add(waiting.resolve)
  waiters.set(request.id, siblings)
  try {
    updatePeerWatch()
    if (decisionFor(request.id)) return
    await Bus.publish(Event.Asked, request)
    if (!decisionFor(request.id)) notifyPermissionRequest(request, projectDir)
    const error = await awaitWithAbort(waiting.promise, signal)
    if (error) throw error
  } finally {
    siblings.delete(waiting.resolve)
    if (!siblings.size && waiters.get(request.id) === siblings) waiters.delete(request.id)
    updatePeerWatch()
  }
}

export async function checkPermissionRequest(request: Request, abortSignal?: AbortSignal): Promise<string | undefined> {
  return dispatchLifecycleHook({
    name: "permission.request",
    projectDir: Instance.directory,
    input: {
      abortSignal,
      sessionID: request.sessionID,
      toolName: request.toolName,
      toolCallID: request.toolCallID,
      summary: request.summary,
      args: structuredClone(request.scope),
    },
    output: {},
  }).then(() => undefined, (hookError) => {
    if (hookError instanceof DeclarativeHooks.DeclarativeHookBlockedError) return hookError.message
    log.warn("permission.request declarative hook failed", {
      requestID: request.id,
      error: hookError instanceof Error ? hookError.message : String(hookError),
    })
  })
}

function notifyPermissionRequest(request: Request, projectDir: string) {
  void dispatchLifecycleHook({
    name: "notification",
    projectDir,
    input: {
      sessionID: request.sessionID,
      toolName: request.toolName,
      message: `Permission approval required for ${request.toolName}: ${request.summary}`,
    },
    output: {},
  }).catch((hookError) => {
    log.warn("notification declarative hook failed", {
      requestID: request.id,
      error: hookError instanceof Error ? hookError.message : String(hookError),
    })
  })
}

export function publishAutomaticReply(request: Request, actorID: string, decision: Decision) {
  if (actorID === "full-access-policy" || actorID === "workspace-auto-policy") return
  return Bus.publishOwnedInTransaction(Event.Replied, {
    sessionID: request.sessionID, requestID: request.id, decision, actorID, autoReply: true,
  })
}

export function reconcileInterruptedAttempts(): number {
  const owner = alias(PermissionLedgerTable, "owner")
  const joinedStarts = Database.use((db) =>
    db
      .select({ start: PermissionLedgerTable })
      .from(owner)
      .innerJoin(
        PermissionLedgerTable,
        and(
          eq(PermissionLedgerTable.request_id, owner.request_id),
          eq(PermissionLedgerTable.event_type, "execution_started"),
        ),
      )
      .where(
        and(
          eq(owner.event_type, "requested"),
          eq(owner.project_id, Instance.project.id),
          sql`(${PermissionLedgerTable.attempt_id} IS NULL OR NOT EXISTS (
            SELECT 1 FROM permission_ledger o WHERE o.outcome_slot = ${PermissionLedgerTable.attempt_id}
          ))`,
        ),
      )
      .all(),
  )
  const seenStartIDs = new Set<string>()
  const starts = joinedStarts
    .map((entry) => entry.start)
    .filter((start) => {
      if (seenStartIDs.has(start.id)) return false
      seenStartIDs.add(start.id)
      return true
    })
  let reconciled = 0
  // One malformed or unreadable ledger row degrades its own attempt only.
  // This runs inside project open, so throwing here would let a single bad
  // row keep the whole Project permanently unopenable.
  for (const start of starts) {
    try {
      if (!start.attempt_id) throw new Error(`Permission execution start ${start.id} has no attempt identity`)
      const outcome = Database.use((db) =>
        db
          .select()
          .from(PermissionLedgerTable)
          .where(eq(PermissionLedgerTable.outcome_slot, start.attempt_id!))
          .get(),
      )
      if (outcome) continue
      if (currentTaskForAttempt(start.attempt_id)) continue
      const attempt = start.attempt_id
      const observed = Database.use((db) => readEffectLease(db, attempt))
      if (observeProcessLiveness(observed.lease.owner_occurrence_id) !== "dead_or_reused") continue
      const settled = Database.immediateTransaction((db) => {
        const currentStart = db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.id, start.id)).get()
        if (!currentStart || currentStart.event_type !== "execution_started" ||
          currentStart.attempt_id !== attempt || currentStart.request_id !== start.request_id)
          throw new Error(`Permission execution ${attempt} changed its canonical start during recovery`)
        const request = requestFromRow(currentStart)
        if (request.projectID !== Instance.project.id)
          throw new Error(`Permission execution ${attempt} changed its Project owner during recovery`)
        const winner = db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.outcome_slot, attempt)).get()
        if (winner || currentTaskForAttempt(attempt)) return false
        const current = readEffectLease(db, attempt)
        if (!sameControlLeaseAuthority(current, observed)) return false
        const now = Date.now()
        const committedMailboxEvent =
          currentStart.tool_name === "send_mailbox_message" &&
          currentStart.task_id &&
          currentStart.session_id &&
          currentStart.message_id &&
          currentStart.tool_call_id
            ? db
                .select({ id: ProtocolEventTable.id })
                .from(ProtocolEventTable)
                .where(
                  and(
                    eq(ProtocolEventTable.aggregate_type, "task"),
                    eq(ProtocolEventTable.aggregate_id, currentStart.task_id),
                    eq(ProtocolEventTable.type, "mailbox.message"),
                    eq(ProtocolEventTable.session_id, currentStart.session_id),
                    eq(
                      ProtocolEventTable.correlation_id,
                      `mailbox:${currentStart.session_id}:${currentStart.message_id}:${currentStart.tool_call_id}`,
                    ),
                  ),
                )
                .get()
            : undefined
        if (committedMailboxEvent) {
          appendEvent(request, "execution_succeeded", {
            attempt_id: attempt,
            outcome_slot: attempt,
            source_event_id: start.id,
            reason: `Committed mailbox message ${committedMailboxEvent.id} reconciled after process interruption`,
            time_created: now,
          })
        } else {
          appendEvent(request, "outcome_unknown", {
            attempt_id: attempt, outcome_slot: attempt, source_event_id: start.id,
            reason: "The exact execution process ended before a terminal Tool outcome was recorded",
            time_created: now,
          })
        }
        // Recovery compares the original dead owner, not a still-valid
        // execution fence. Natural expiry remains its original stored fact.
        if (current.lease.expires_at > now) releaseControlLeaseInTransaction(db, {
          target: "effect", targetID: attempt, leaseID: current.lease.id,
          ownerOccurrenceID: current.lease.owner_occurrence_id, now,
        })
        return true
      })
      if (!settled) continue
      log.warn("permission execution outcome unknown after recovery", { attemptID: start.attempt_id })
      reconciled += 1
    } catch (error) {
      log.error("permission execution attempt could not be reconciled after recovery", {
        eventID: start.id,
        attemptID: start.attempt_id ?? "<missing>",
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return reconciled
}
