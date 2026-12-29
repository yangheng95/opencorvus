import { releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { EngineControlActivationLeaseTable } from "@/engine/engine.sql"
import { assertDurableAdmissionOpen } from "@/project/project-registry"
import { Identifier } from "@/id/id"
import { currentRuntimeProcessOccurrence, observeRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { Database, and, desc, eq, exists, gt, inArray, isNotNull, or, sql, type SQL } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { positionsForUpdate, reclaimInTransaction } from "../inbox-replay"
import { assistantAcceptsInputSql, completedReplyPredicateSql } from "../completed-reply"
import { compactionControlKinds, MessageTable, SessionControlRecordTable, SessionPromptOwnerTable, SessionTable, unfinishedLocalAssistantSql } from "../session.sql"
import { readActionableMissionProcessRecoveryWake } from "@/mission/process-recovery-facts"
import { assertSessionDeletionAdmissionInTransaction, assertSessionDeletionPromptOwnersSettledInTransaction } from "../deletion-cleanup"

export namespace SessionPromptOwner {
  export type Authority = typeof SessionPromptOwnerTable.$inferSelect
  /** Resolve the accepted queue revision inside the acquisition transaction. */
  export type InboxWake = () => number
  let activeExecutionObservationForTest:
    | ((authority: Authority) => "exact_live" | "dead_or_reused" | "unknown_live")
    | undefined
  let ownerObservationForTest:
    | ((authority: Authority) => "exact_live" | "dead_or_reused" | "unknown_live")
    | undefined

  export type Admission =
    | { acquired: true; authority: Authority }
    | { acquired: false; authority: Authority; observation: "exact_live" | "unknown_live" }

  type RecoveryFencePermit = { sessionID: string; messageID: string }
  const recoveryFencePermits = new WeakMap<(db: Database.TxOrDb) => void, RecoveryFencePermit>()

  export class GenerationLostError extends Error {
    override readonly name = "SessionPromptGenerationLostError"

    constructor(readonly sessionID: string) {
      super(`Session ${sessionID} is no longer held by this prompt generation`)
    }
  }

  export class RecoveryFenceError extends Error {
    override readonly name = "SessionPromptRecoveryFenceError"

    constructor(
      readonly sessionID: string,
      readonly recoveryMessageID: string,
    ) {
      super(`Session ${sessionID} Prompt acquisition is fenced by recovery Message ${recoveryMessageID}`)
    }
  }

  /**
   * Bind one physical Prompt acquisition to the unanswered real recovery
   * Message it is allowed to execute. The permit is process-local execution
   * authority only; the Message remains the durable fence and source of truth.
   */
  export function recoveryFencePreflight(input: {
    sessionID: string
    messageID: string
    preflight: (db: Database.TxOrDb) => void
  }): (db: Database.TxOrDb) => void {
    const preflight = (db: Database.TxOrDb) => input.preflight(db)
    recoveryFencePermits.set(preflight, { sessionID: input.sessionID, messageID: input.messageID })
    return preflight
  }

  /** A nested capture must execute both checks with the same recovery authority. */
  export function composePreflights(
    parent?: (db: Database.TxOrDb) => void,
    child?: (db: Database.TxOrDb) => void,
  ) {
    if (!parent || !child) return parent ?? child
    const first = recoveryFencePermits.get(parent)
    const second = recoveryFencePermits.get(child)
    if (first && second && (first.sessionID !== second.sessionID || first.messageID !== second.messageID)) {
      throw new RecoveryFenceError(first.sessionID, first.messageID)
    }
    const check = (db: Database.TxOrDb) => {
      parent(db)
      child(db)
    }
    const permit = first ?? second
    if (permit) recoveryFencePermits.set(check, permit)
    return check
  }

  export type ObservedAuthority = {
    authority: Authority
    observation: "exact_live" | "dead_or_reused" | "unknown_live"
  }

  // The wake cursor advances within a generation and is not part of its identity.
  export function sameAuthority(left: Authority | undefined, right: Authority | undefined): boolean {
    if (!left || !right) return left === right
    return (
      left.session_id === right.session_id &&
      left.project_id === right.project_id && left.directory === right.directory &&
      left.generation === right.generation &&
      left.owner_pid === right.owner_pid &&
      left.owner_process_instance_id === right.owner_process_instance_id &&
      left.owner_occurrence_id === right.owner_occurrence_id
    )
  }

  function ownedByProcess(authority: Authority, owner: ReturnType<typeof currentRuntimeProcessOccurrence>) {
    return (
      authority.owner_pid === owner.pid &&
      authority.owner_process_instance_id === owner.processInstanceID &&
      authority.owner_occurrence_id === owner.occurrenceID
    )
  }

  export function requireGenerationInTransaction(db: Database.TxOrDb, sessionID: string, generation: string) {
    Database.requireActiveTransaction("SessionPromptOwner.requireGenerationInTransaction")
    const authority = currentInTransaction(db, sessionID)
    if (authority?.generation !== generation || authority.inbox_closing || !ownedByProcess(authority, currentRuntimeProcessOccurrence())) {
      throw new GenerationLostError(sessionID)
    }
  }

  function observeAuthority(authority: Authority) {
    return (ownerObservationForTest ?? observation)(authority)
  }

  export function livePeer(sessionID: string) {
    const authority = current(sessionID)
    if (!authority || ownedByProcess(authority, currentRuntimeProcessOccurrence())) return
    if (observeAuthority(authority) !== "dead_or_reused") return authority
  }

  export function observeCurrent(sessionID: string): ObservedAuthority | undefined {
    const authority = current(sessionID)
    if (!authority) return undefined
    return { authority, observation: observeAuthority(authority) }
  }

  /**
   * Release only the exact dead physical owner observed by the caller outside
   * every database transaction. The transaction may consume that proof only
   * while the complete immutable authority remains unchanged.
   */
  export function releaseDeadInTransaction(
    db: Database.TxOrDb,
    input: { observed: ObservedAuthority },
  ): Authority | undefined {
    Database.requireActiveTransaction("SessionPromptOwner.releaseDeadInTransaction")
    const expected = input.observed.authority
    if (input.observed.observation !== "dead_or_reused") {
      throw new Error(`Session ${expected.session_id} Prompt owner ${expected.generation} is still live`)
    }
    const current = currentInTransaction(db, expected.session_id)
    if (!current) {
      throw new Error(
        `Session ${expected.session_id} Prompt owner ${expected.generation} disappeared before recovery claim`,
      )
    }
    if (!sameAuthority(current, expected)) {
      throw new Error(
        `Session ${expected.session_id} Prompt owner changed from ${expected.generation} to ${current.generation}`,
      )
    }
    const removed = db
      .delete(SessionPromptOwnerTable)
      .where(
        and(
          eq(SessionPromptOwnerTable.session_id, current.session_id),
          eq(SessionPromptOwnerTable.generation, current.generation),
        ),
      )
      .returning({ sessionID: SessionPromptOwnerTable.session_id })
      .get()
    if (removed?.sessionID !== expected.session_id) {
      throw new Error(`Session ${expected.session_id} Prompt owner ${current.generation} changed during recovery claim`)
    }
    if (current.inbox_wake_seq) transferWake(db, current.session_id, current.inbox_wake_seq)
    // The same death proof retires this generation's interrupted summary attempts.
    // Keep the controls pending so the successor can reuse a checkpoint or retry.
    const now = Date.now()
    const lease = EngineControlActivationLeaseTable
    const control = SessionControlRecordTable
    const owned = db
      .select({ leaseID: lease.id, targetID: control.id })
      .from(control)
      .innerJoin(lease, eq(lease.target_id, control.id))
      .where(
        and(
          eq(control.session_id, current.session_id),
          inArray(control.kind, [...compactionControlKinds]),
          eq(lease.target, "session_control"),
          eq(lease.owner_occurrence_id, current.generation),
          gt(lease.expires_at, now),
        ),
      )
      .all()
    for (const attempt of owned) {
      releaseControlLeaseInTransaction(db, {
        ...attempt,
        target: "session_control",
        ownerOccurrenceID: current.generation,
        now,
      })
    }
    return current
  }

  export function currentInTransaction(db: Database.TxOrDb, sessionID: string): Authority | undefined {
    return db.select().from(SessionPromptOwnerTable).where(eq(SessionPromptOwnerTable.session_id, sessionID)).get()
  }

  function pendingHandoffInTransaction(db: Database.TxOrDb, sessionID: string): number {
    return db.select({
      through: sql<number>`json_extract(${SessionTable.metadata}, '$.inboxHandoff.through')`,
    }).from(SessionTable).where(and(eq(SessionTable.id, sessionID),
      sql`json_extract(${SessionTable.metadata}, '$.inboxHandoff.sessionID') = ${sessionID}`,
    )).get()?.through ?? 0
  }

  // During the ownerless interval the cursor belongs to the Session.
  // Move it (never copy it) in the same writer transaction as the owner row.
  function transferWake(db: Database.TxOrDb, sessionID: string, through: number) {
    const table = SessionTable
    const next = through > 0 ? Math.max(pendingHandoffInTransaction(db, sessionID), through) : 0
    // Moving ownership is not conversation activity. A Drizzle update would
    // apply the Session time_updated hook before a claim has even started.
    const metadata = next
      ? sql`json_set(coalesce(${table.metadata}, '{}'), '$.inboxHandoff', json_object('sessionID', ${sessionID}, 'through', ${next}))`
      : sql`json_remove(${table.metadata}, '$.inboxHandoff')`
    db.run(sql`UPDATE ${table} SET metadata = ${metadata} WHERE ${table.id} = ${sessionID}`)
  }

  export function pendingHandoff(sessionID: string): number {
    return Database.use(db => pendingHandoffInTransaction(db, sessionID))
  }

  /** Highest inbox revision still covered by an unretired automatic wake on a
   * proven-dead prompt owner row awaiting crash-recovery takeover. */
  export function pendingDeadOwnerWakeThroughInTransaction(
    db: Database.TxOrDb,
    sessionID: string,
    observed: ObservedAuthority | undefined,
  ): number {
    if (observed?.observation !== "dead_or_reused") return 0
    const current = currentInTransaction(db, sessionID)
    if (!current || current.inbox_closing || !sameAuthority(current, observed.authority)) return 0
    return current.inbox_wake_seq
  }

  export function requestInboxWake(
    db: Database.TxOrDb,
    sessionID: string,
    through: number,
    observed?: ObservedAuthority,
  ) {
    Database.requireActiveTransaction("SessionPromptOwner.requestInboxWake")
    const current = currentInTransaction(db, sessionID)
    if (!current) {
      transferWake(db, sessionID, through)
      return
    }
    if (observed?.observation === "dead_or_reused" && sameAuthority(current, observed.authority)) {
      // A proven dead process owner will never wake from standby or release
      // its row. Stage the handoff directly so a local driver can acquire and
      // reclaim the dead owner through releaseDeadInTransaction under fences.
      transferWake(db, sessionID, Math.max(current.inbox_wake_seq, through))
      return
    }
    const table = SessionPromptOwnerTable
    const next = Math.max(current.inbox_wake_seq, through)
    db.update(table).set({ inbox_wake_seq: next })
      .where(and(eq(table.session_id, sessionID), eq(table.generation, current.generation))).run()
  }

  export function transferDeadOwnerWake(sessionID: string): number {
    while (true) {
      const observed = observeCurrent(sessionID)
      const result = Database.immediateTransaction((db) => {
        const current = currentInTransaction(db, sessionID)
        if (!sameAuthority(current, observed?.authority)) return undefined
        if (current && observed?.observation === "dead_or_reused" && current.inbox_wake_seq > 0) {
          transferWake(db, sessionID, current.inbox_wake_seq)
        }
        return pendingHandoffInTransaction(db, sessionID)
      })
      if (result !== undefined) return result
    }
  }

  function retireWake(db: Database.TxOrDb, sessionID: string, generation?: string) {
    if (pendingHandoffInTransaction(db, sessionID)) transferWake(db, sessionID, 0)
    if (generation) {
      const table = SessionPromptOwnerTable
      db.update(table).set({ inbox_wake_seq: 0, inbox_closing: true })
        .where(and(eq(table.session_id, sessionID), eq(table.generation, generation))).run()
    }
    reclaimInTransaction(db, positionsForUpdate(db, sessionID), undefined, "stop")
  }

  /** Observe outside the writer. Never follow a superseded observation into a later generation. */
  export function stopHandoff(
    sessionID: string,
    observed = observeCurrent(sessionID),
    assertReleased?: (db: Database.TxOrDb) => void,
  ) {
    return Database.immediateTransaction(db => {
      const current = currentInTransaction(db, sessionID)
      if (!sameAuthority(current, observed?.authority)) return false
      if (current && observed?.observation !== "dead_or_reused") return false
      retireWake(db, sessionID, current?.generation)
      if (assertReleased && observed) releaseDeadInTransaction(db, { observed })
      // Mission settlement requires an empty prompt slot. Failure rolls back
      // both the generation retirement and the returned claim.
      assertReleased?.(db)
      return true
    })
  }

  export function current(sessionID: string): Authority | undefined {
    return Database.use((db) => currentInTransaction(db, sessionID))
  }

  // A successor must still settle unfinished steps even after their owner
  // has died. These rows do not cover the gaps between model requests.
  function unfinishedAssistants(db: Database.TxOrDb, sessionID: string | SQL, inputMessageID?: string) {
    return db
      .select({
        id: MessageTable.id,
        inputMessageID: sql<string | null>`json_extract(${MessageTable.data}, '$.parentID')`,
      })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, sessionID),
          unfinishedLocalAssistantSql(),
          inputMessageID === undefined
            ? undefined
            : assistantAcceptsInputSql({ data: sql`${MessageTable.data}`, userMessageID: sql`${inputMessageID}` }),
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
  }

  /** Necessary storage facts only. activeExecution still verifies the physical owner. */
  export function executionCandidate(db: Database.TxOrDb, sessionID: SQL) {
    const owner = SessionPromptOwnerTable
    return exists(db.select({ id: owner.session_id }).from(owner).where(and(
      eq(owner.session_id, sessionID),
      or(isNotNull(owner.active_input_message_id), exists(unfinishedAssistants(db, sessionID))),
    )))
  }

  export function isIdleStandbyInTransaction(db: Database.TxOrDb, current: Authority): boolean {
    return (
      current.active_input_message_id === null &&
      !current.inbox_closing &&
      current.inbox_wake_seq === 0 &&
      !pendingHandoffInTransaction(db, current.session_id) &&
      !unfinishedAssistants(db, current.session_id).get()
    )
  }

  function hasSettledReplyInTransaction(db: Database.TxOrDb, sessionID: string, inputMessageID: string): boolean {
    return (
      db
        .select({ id: MessageTable.id })
        .from(MessageTable)
        .where(
          and(
            eq(MessageTable.session_id, sessionID),
            completedReplyPredicateSql({
              data: sql`${MessageTable.data}`,
              messageID: sql`${MessageTable.id}`,
              userMessageID: sql`${inputMessageID}`,
              includeFailedReply: true,
            }),
          ),
        )
        .get() !== undefined
    )
  }

  function releaseDeadClosingInTransaction(
    db: Database.TxOrDb, current: Authority, observed: ObservedAuthority | undefined,
  ): boolean {
    if (observed?.observation !== "dead_or_reused" || !sameAuthority(current, observed.authority) ||
        !observed.authority.inbox_closing || !current.inbox_closing || current.active_input_message_id !== null ||
        current.inbox_wake_seq !== 0 || pendingHandoffInTransaction(db, current.session_id) ||
        unfinishedAssistants(db, current.session_id).get()) return false
    const lease = EngineControlActivationLeaseTable
    const control = SessionControlRecordTable
    if (db.select({ id: lease.id }).from(control).innerJoin(lease, eq(lease.target_id, control.id))
      .where(and(eq(control.session_id, current.session_id), eq(lease.target, "session_control"),
        gt(lease.expires_at, Date.now()))).get()) return false
    releaseDeadInTransaction(db, { observed })
    return true
  }

  export function releaseDeadStandbyInTransaction(
    db: Database.TxOrDb,
    current: Authority,
    observed: ObservedAuthority | undefined,
  ): boolean {
    const standby = (owner: Authority) =>
      owner.active_input_message_id === null && !owner.inbox_closing && owner.inbox_wake_seq === 0
    if (observed?.observation !== "dead_or_reused" || !sameAuthority(current, observed.authority) ||
        !standby(observed.authority) || !standby(current) || pendingHandoffInTransaction(db, current.session_id) ||
        unfinishedAssistants(db, current.session_id).get()) return false
    releaseDeadInTransaction(db, { observed })
    return true
  }

  /**
   * Release a proven-dead prompt owner when either (a) it was an idle standby
   * handle or (b) its recorded active input already has a terminal settled
   * assistant reply and no unfinished assistants or pending wakes remain.
   */
  export function releaseDeadStandbyOrSettledInTransaction(
    db: Database.TxOrDb,
    current: Authority,
    observed: ObservedAuthority | undefined,
  ): boolean {
    if (current.inbox_closing) return releaseDeadClosingInTransaction(db, current, observed)
    if (releaseDeadStandbyInTransaction(db, current, observed)) return true
    if (
      observed?.observation !== "dead_or_reused" ||
      !sameAuthority(current, observed.authority) ||
      current.active_input_message_id === null ||
      current.inbox_closing ||
      current.inbox_wake_seq !== 0 ||
      pendingHandoffInTransaction(db, current.session_id) ||
      unfinishedAssistants(db, current.session_id).get() ||
      !hasSettledReplyInTransaction(db, current.session_id, current.active_input_message_id)
    ) {
      return false
    }
    releaseDeadInTransaction(db, { observed })
    return true
  }

  /**
   * Release a proven-dead prompt owner after abandoned-dispatch settlement has
   * terminalized its worker turn. Physical process observation runs outside the
   * SQLite writer lock and is re-verified inside the transaction so newer live
   * turns, pending handoffs, or remaining unfinished assistants are untouched.
   */
  export function releaseDeadSettledExecution(input: {
    sessionID: string
    expectedInputMessageID?: string | null
  }): boolean {
    while (true) {
      const observed = observeCurrent(input.sessionID)
      if (observed?.observation !== "dead_or_reused") return false
      const result = Database.immediateTransaction((db) => {
        const current = currentInTransaction(db, input.sessionID)
        if (!current) return false
        if (!sameAuthority(current, observed.authority)) return undefined
        if (
          input.expectedInputMessageID !== undefined &&
          current.active_input_message_id !== null &&
          current.active_input_message_id !== input.expectedInputMessageID
        ) {
          return false
        }
        if (current.inbox_closing) return releaseDeadClosingInTransaction(db, current, observed)
        if (
          current.inbox_wake_seq !== 0 ||
          pendingHandoffInTransaction(db, input.sessionID) ||
          unfinishedAssistants(db, input.sessionID).get()
        ) {
          return false
        }
        releaseDeadInTransaction(db, { observed })
        return true
      })
      if (result !== undefined) return result
    }
  }

  export function unfinishedAssistantMessageIDs(sessionID: string, inputMessageID?: string): string[] {
    return Database.use((db) => unfinishedAssistants(db, sessionID, inputMessageID).all().map((row) => row.id))
  }

  /**
   * The input occupies the generation across preparation, retries and tool
   * continuations. An unfinished assistant is also physical work in its own
   * right. Neither a standby generation nor a dead process owns a live turn.
   */
  export function activeExecutionForObservedOwnerInTransaction(
    db: Database.TxOrDb,
    sessionID: string,
    observed: ObservedAuthority | undefined,
    options?: { activeClaimOwnerGeneration?: string },
  ):
    | { stable: false }
    | {
        stable: true
        active?: {
          authority: Authority
          assistantMessageID?: string
          inputMessageID: string | null
          observation: "exact_live" | "unknown_live"
        }
      } {
    const authority = currentInTransaction(db, sessionID)
    if (!sameAuthority(authority, observed?.authority)) return { stable: false }
    if (!authority || !observed || observed.observation === "dead_or_reused") return { stable: true }
    const assistant = unfinishedAssistants(db, sessionID).get()
    const input = authority.active_input_message_id
    const matchesLiveClaim = Boolean(
      options?.activeClaimOwnerGeneration &&
        options.activeClaimOwnerGeneration === authority.generation &&
        !authority.inbox_closing,
    )
    if (!input && !assistant && !matchesLiveClaim) return { stable: true }
    const observation = activeExecutionObservationForTest
      ? activeExecutionObservationForTest(authority)
      : observed.observation
    if (observation === "dead_or_reused") return { stable: true }
    return {
      stable: true,
      active: {
        authority,
        ...(assistant && (!input || assistant.inputMessageID === input) ? { assistantMessageID: assistant.id } : {}),
        inputMessageID: input ?? assistant?.inputMessageID ?? null,
        observation,
      },
    }
  }

  // Process observation must stay outside the writer lock. Reconcile dead
  // generations and this process's own idle standby generations, then classify
  // any remaining live owner under the deletion fence.
  export function settleForDeletion(sessionIDs: readonly string[]) {
    const observed = sessionIDs.map(observeCurrent)
    const dead = observed.filter((owner) => owner?.observation === "dead_or_reused")
    const selfProcess = currentRuntimeProcessOccurrence()
    Database.immediateTransaction((db) => {
      for (const item of dead) {
        if (item && currentInTransaction(db, item.authority.session_id)?.generation === item.authority.generation) {
          releaseDeadInTransaction(db, { observed: item })
        }
      }
      for (const sessionID of sessionIDs) {
        const current = currentInTransaction(db, sessionID)
        if (!current) continue
        if (
          current.owner_process_instance_id === selfProcess.processInstanceID &&
          current.owner_pid === selfProcess.pid &&
          isIdleStandbyInTransaction(db, current)
        ) {
          db.delete(SessionPromptOwnerTable)
            .where(
              and(
                eq(SessionPromptOwnerTable.session_id, sessionID),
                eq(SessionPromptOwnerTable.generation, current.generation),
              ),
            )
            .run()
        }
      }
      assertSessionDeletionPromptOwnersSettledInTransaction(db, sessionIDs, (owner) =>
        isIdleStandbyInTransaction(db, owner),
      )
    })
  }

  export function activeExecution(sessionID: string) {
    while (true) {
      const observed = observeCurrent(sessionID)
      const result = Database.transaction((db) => activeExecutionForObservedOwnerInTransaction(db, sessionID, observed))
      if (result.stable) return result.active
    }
  }

  export function observation(authority: Authority): "exact_live" | "dead_or_reused" | "unknown_live" {
    return observeRuntimeProcessOccurrence({
      pid: authority.owner_pid,
      processInstanceID: authority.owner_process_instance_id,
      occurrenceID: authority.owner_occurrence_id,
    })
  }

  export const TestHooks = {
    installOwnerObservation(
      observe: (authority: Authority) => "exact_live" | "dead_or_reused" | "unknown_live",
    ): Disposable {
      if (ownerObservationForTest) {
        throw new Error("Session Prompt owner observation test hook is already installed")
      }
      ownerObservationForTest = observe
      return {
        [Symbol.dispose]() {
          if (ownerObservationForTest === observe) ownerObservationForTest = undefined
        },
      }
    },
    installActiveExecutionObservation(
      observe: (authority: Authority) => "exact_live" | "dead_or_reused" | "unknown_live",
    ): Disposable {
      if (activeExecutionObservationForTest) {
        throw new Error("Session Prompt active-execution observation test hook is already installed")
      }
      activeExecutionObservationForTest = observe
      return {
        [Symbol.dispose]() {
          if (activeExecutionObservationForTest === observe) activeExecutionObservationForTest = undefined
        },
      }
    },
  }

  /**
   * Acquire the physical prompt owner after process-local admission has proved
   * this process has no owner for the Session. A row from this exact process is
   * therefore cleanup residue and may be replaced; a peer row is replaceable
   * only after the operating system proves that exact process occurrence dead.
   */
  export function acquire(input: {
    sessionID: string
    projectID: string
    directory: string
    inboxWake?: InboxWake
    preflight?: (db: Database.TxOrDb) => void
  }): Admission {
    const owner = currentRuntimeProcessOccurrence()
    const retry = Symbol("session-prompt-owner-observation-changed")
    while (true) {
      const priorObservation = (() => {
        const authority = current(input.sessionID)
        if (!authority) return undefined
        const sameProcess = ownedByProcess(authority, owner)
        return {
          authority,
          observation: sameProcess ? ("exact_live" as const) : observeAuthority(authority),
        }
      })()
      const admission = Database.immediateTransaction((db) => {
        const prior = currentInTransaction(db, input.sessionID)
        if (!sameAuthority(prior, priorObservation?.authority)) return retry
        const session = db
          .select({
            projectID: SessionTable.project_id,
            directory: SessionTable.directory,
            missionID: sql<string | null>`CASE WHEN ${SessionTable.kind} = 'mission'
              THEN json_extract(${SessionTable.metadata}, '$.mission.id') END`,
          })
          .from(SessionTable)
          .where(eq(SessionTable.id, input.sessionID))
          .get()
        if (!session) throw new Error(`Session prompt owner cannot acquire missing Session ${input.sessionID}`)
        if (
          session.projectID !== input.projectID ||
          Filesystem.resolve(session.directory) !== Filesystem.resolve(input.directory)
        ) {
          throw new Error(`Session prompt owner authority does not match Session ${input.sessionID}`)
        }
        assertDurableAdmissionOpen(db, input.projectID)
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        input.preflight?.(db)

        const recoveryMessageID = session.missionID
          ? readActionableMissionProcessRecoveryWake({ sessionID: input.sessionID, missionID: session.missionID })?.messageID
          : undefined
        if (recoveryMessageID) {
          const permit = input.preflight ? recoveryFencePermits.get(input.preflight) : undefined
          if (!permit || permit.sessionID !== input.sessionID || permit.messageID !== recoveryMessageID) {
            throw new RecoveryFenceError(input.sessionID, recoveryMessageID)
          }
        }

        if (priorObservation?.observation === "dead_or_reused") {
          releaseDeadInTransaction(db, { observed: priorObservation })
        } else if (prior) {
          const sameProcess = ownedByProcess(prior, owner)
          const observed = priorObservation!.observation
          if (!sameProcess) {
            return { acquired: false as const, authority: prior, observation: observed }
          }
          db.delete(SessionPromptOwnerTable)
            .where(
              and(
                eq(SessionPromptOwnerTable.session_id, prior.session_id),
                eq(SessionPromptOwnerTable.generation, prior.generation),
              ),
            )
            .run()
        }

        const handoff = pendingHandoff(input.sessionID)
        const through = Math.max(handoff, prior?.inbox_wake_seq ?? 0, input.inboxWake?.() ?? 0)
        if (handoff) transferWake(db, input.sessionID, 0)
        const authority: Authority = {
          session_id: input.sessionID,
          project_id: input.projectID,
          directory: Filesystem.resolve(input.directory),
          generation: Identifier.ascending("call"),
          owner_pid: owner.pid,
          owner_process_instance_id: owner.processInstanceID,
          owner_occurrence_id: owner.occurrenceID,
          time_acquired: Date.now(),
          active_input_message_id: null,
          inbox_closing: false,
          inbox_wake_seq: through,
        }
        db.insert(SessionPromptOwnerTable).values(authority).run()
        return { acquired: true as const, authority }
      })
      if (admission === retry) continue
      return admission
    }
  }

  /** A current input belongs to this process generation, never to a later
   * owner of the same Session. Changing it does not acknowledge delivery. */
  export function setExecutionInput(authority: Authority, inputMessageID: string | null) {
    const table = SessionPromptOwnerTable
    const sessionID = authority.session_id
    Database.immediateTransaction((db) => {
      const current = currentInTransaction(db, sessionID)
      if (!current || !sameAuthority(current, authority) || !ownedByProcess(current, currentRuntimeProcessOccurrence()) ||
        current.inbox_closing) {
        throw new GenerationLostError(sessionID)
      }
      if (current.active_input_message_id === inputMessageID) return
      db.update(table).set({ active_input_message_id: inputMessageID })
        .where(and(eq(table.session_id, sessionID), eq(table.generation, authority.generation))).run()
    })
  }

  /** Stop owns all earlier wake requests, including one at the same revision as a later resume. */
  export function beginInboxClose(
    sessionID: string,
    generation: string,
    mode: "finish" | "stop",
    onExecutingInput?: (db: Database.TxOrDb, messageID: string) => void,
    onClose?: (db: Database.TxOrDb) => void,
  ) {
    const table = SessionPromptOwnerTable
    Database.immediateTransaction((db) => {
      const owner = currentInTransaction(db, sessionID)
      if (owner?.generation !== generation) return
      if (mode === "stop") retireWake(db, sessionID, generation)
      if (onExecutingInput && owner.active_input_message_id && ownedByProcess(owner, currentRuntimeProcessOccurrence())) {
        onExecutingInput(db, owner.active_input_message_id)
      }
      onClose?.(db)
      db.update(table).set({ inbox_closing: true, active_input_message_id: null })
        .where(and(eq(table.session_id, sessionID), eq(table.generation, generation))).run()
    })
  }

  /** Undefined means superseded. Normal close transfers outstanding wakes. A stop already retired its pre-stop range. */
  export function releaseWithInboxWake(authority: Authority): number | undefined {
    const table = SessionPromptOwnerTable
    return Database.immediateTransaction((db) => {
      const removed = db.delete(table)
        .where(and(eq(table.session_id, authority.session_id), eq(table.generation, authority.generation)))
        .returning({ through: table.inbox_wake_seq })
        .get()
      if (removed?.through) transferWake(db, authority.session_id, removed.through)
      if (removed) return removed.through
      return currentInTransaction(db, authority.session_id) ? undefined : 0
    })
  }

  export function release(authority: Authority): boolean {
    return releaseWithInboxWake(authority) !== undefined
  }
}
