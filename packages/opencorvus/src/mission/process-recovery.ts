import { Identifier } from "@/id/id"
import {
  acquireControlLease,
  assertControlLeaseInTransaction,
  releaseControlLeaseOnErrorPath,
  renewControlLease,
} from "@/engine/control-lease"
import {
  createProcessBoundLeaseOwnerOccurrenceID,
  isProcessBoundLeaseOwnerDead,
} from "@/engine/process-liveness"
import { SessionLoop } from "@/session/loop"
import { MessageStore } from "@/session/message-store"
import { SessionPrompt } from "@/session/prompt/execution"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionWake } from "@/session/wake"
import { sessionExecution } from "@/application/execution"
import { Question } from "@/question"
import { recoverableToolQuestions, settledUnfinishedToolQuestions } from "@/question/publication"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { MessageTable, unfinishedLocalAssistantSql } from "@/session/session.sql"
import { abortAfterAny } from "@/util/abort"
import {
  admitMissionExecutionWake,
  currentMissionExecutionClosure,
  MissionExecutionClosingError,
  MissionExecutionWakeClosedError,
} from "./execution-closure"
import { applyMissionControlPromptOverlay, requireMissionSession } from "./session"
import {
  readActionableMissionProcessRecoveryWake,
  readIncompleteMissionAssistantMessageIDs,
  readUnansweredMissionOperatorInput,
  type MissionProcessRecoveryReason as RecoveryReason,
} from "./process-recovery-facts"
import { assistantOwnedByActiveSchedulerSessionWakeSql } from "@/protocol/session-wake-state"

const RECOVERY_LEASE_MS = 30_000
const RECOVERY_ADMISSION_DEADLINE_MS = 120_000
const MAX_RECOVERY_FRONTIER_MESSAGES = 64
const MAX_RECOVERY_CLAIM_ATTEMPTS = 8

class RecoveryClaimConflictError extends Error {
  override readonly name = "MissionProcessRecoveryClaimConflictError"
}

function readTrailingIncompleteAssistantMessageIDs(sessionID: string): string[] {
  const rows = Database.use((db) =>
    db
      .select({ id: MessageTable.id })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, sessionID),
          unfinishedLocalAssistantSql(),
          sql`NOT ${assistantOwnedByActiveSchedulerSessionWakeSql({
            sessionID: sql`${sessionID}`,
            assistantData: sql`${MessageTable.data}`,
          })}`,
          sql`NOT EXISTS (
            SELECT 1 FROM message AS newer_user
            WHERE newer_user.session_id = ${sessionID}
              AND json_extract(newer_user.data, '$.role') = 'user'
              AND (
                newer_user.time_created > ${MessageTable.time_created}
                OR (newer_user.time_created = ${MessageTable.time_created} AND newer_user.id > ${MessageTable.id})
              )
          )`,
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(MAX_RECOVERY_FRONTIER_MESSAGES + 1)
      .all(),
  )
  if (rows.length > MAX_RECOVERY_FRONTIER_MESSAGES) {
    throw new Error(`Mission Session ${sessionID} recovery frontier exceeds ${MAX_RECOVERY_FRONTIER_MESSAGES} Messages`)
  }
  return rows.map((row) => row.id).toSorted()
}

function recoveryIdentity(input: {
  closureEventID: string
  deadOwnerGeneration: string
  interruptedFrontierDigest: string
}) {
  const key = [
    "mission-process-recovery-v3",
    input.closureEventID,
    input.deadOwnerGeneration,
    input.interruptedFrontierDigest,
  ].join("\0")
  return {
    occurrenceID: Identifier.deterministic("session_control", `${key}\0occurrence`),
    wakeMessageID: Identifier.deterministic("message", `${key}\0message`),
    wakeTextPartID: Identifier.deterministic("part", `${key}\0text`),
    wakeControlID: Identifier.deterministic("session_control", `${key}\0control`),
  }
}

function recoveryPrompt(interruptedCount: number): string {
  return (
    `The backend process ended while ${interruptedCount} assistant turn${interruptedCount === 1 ? " was" : "s were"} ` +
    "still executing. Inspect the persisted process-interruption facts, reconcile durable Mission state, and continue from the last safe boundary without duplicating completed work."
  )
}

function assertExactIncompleteFrontierInTransaction(input: { sessionID: string; messageIDs: readonly string[] }): void {
  Database.requireActiveTransaction("assertExactIncompleteFrontierInTransaction")
  const exact = new Set(readIncompleteMissionAssistantMessageIDs(input.sessionID, input.messageIDs))
  if (exact.size !== input.messageIDs.length || input.messageIDs.some((id) => !exact.has(id))) {
    throw new RecoveryClaimConflictError(
      `Mission Session ${input.sessionID} interrupted assistant frontier changed before recovery claim`,
    )
  }
}

function assertObservedPromptOwnerInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  observed: SessionPromptOwner.ObservedAuthority | undefined,
): void {
  Database.requireActiveTransaction("assertObservedPromptOwnerInTransaction")
  const current = SessionPromptOwner.currentInTransaction(db, sessionID)
  const expected = observed?.authority
  const matches =
    !current || !expected
      ? current === expected
      : current.session_id === expected.session_id &&
        current.generation === expected.generation &&
        current.owner_pid === expected.owner_pid &&
        current.owner_process_instance_id === expected.owner_process_instance_id &&
        current.owner_occurrence_id === expected.owner_occurrence_id
  if (!matches) {
    throw new RecoveryClaimConflictError(
      `Mission Session ${sessionID} Prompt owner changed before recovery claim`,
    )
  }
}

let beforeRecoveryWriteAheadForTest:
  | ((input: { sessionID: string; wakeMessageID: string }) => void | Promise<void>)
  | undefined
let afterRecoveryWriteAheadForTest:
  | ((input: { sessionID: string; wakeMessageID: string }) => void | Promise<void>)
  | undefined

export const MissionProcessRecoveryTestHooks = {
  installBeforeWriteAhead(
    hook: (input: { sessionID: string; wakeMessageID: string }) => void | Promise<void>,
  ): Disposable {
    if (beforeRecoveryWriteAheadForTest) throw new Error("Mission recovery pre-write-ahead hook is already installed")
    beforeRecoveryWriteAheadForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeRecoveryWriteAheadForTest === hook) beforeRecoveryWriteAheadForTest = undefined
      },
    }
  },
  installAfterWriteAhead(
    hook: (input: { sessionID: string; wakeMessageID: string }) => void | Promise<void>,
  ): Disposable {
    if (afterRecoveryWriteAheadForTest) throw new Error("Mission recovery write-ahead hook is already installed")
    afterRecoveryWriteAheadForTest = hook
    return {
      [Symbol.dispose]() {
        if (afterRecoveryWriteAheadForTest === hook) afterRecoveryWriteAheadForTest = undefined
      },
    }
  },
}

export type MissionProcessRecoveryResult =
  | { status: "not_needed"; sessionID: string }
  | { status: "live"; sessionID: string; ownerGeneration: string }
  | { status: "owned"; sessionID: string; ownerExpiresAt: number }
  | { status: "closure_settled"; sessionID: string; closureEventID: string }
  | { status: "woken"; sessionID: string; occurrenceID: string; attempt: 1; wakeMessageID: string }

/** Reconcile one Mission process interruption from immutable facts only. */
export async function recoverMissionProcessSession(
  sessionID: string,
  input: { signal?: AbortSignal; admissionDeadlineAt?: number } = {},
): Promise<MissionProcessRecoveryResult> {
  input.signal?.throwIfAborted()
  const deadlineAt = input.admissionDeadlineAt ?? Date.now() + RECOVERY_ADMISSION_DEADLINE_MS
  if (!Number.isSafeInteger(deadlineAt) || deadlineAt <= Date.now()) {
    throw new Error(`Mission Session ${sessionID} recovery requires a future admission deadline`)
  }
  const mission = await requireMissionSession(sessionID)
  const ownerOccurrenceID = createProcessBoundLeaseOwnerOccurrenceID()
  const targetID = `mission:${sessionID}`
  const acquired = acquireControlLease({
    target: "lifecycle",
    targetID,
    ownerOccurrenceID,
    now: Date.now(),
    leaseMilliseconds: RECOVERY_LEASE_MS,
    shouldSupersedeActive: isProcessBoundLeaseOwnerDead,
  })
  if (!acquired.acquired) return { status: "owned", sessionID, ownerExpiresAt: acquired.lease.expires_at }

  const ownerAbort = new AbortController()
  const deadline = abortAfterAny(
    Math.max(1, deadlineAt - Date.now()),
    ownerAbort.signal,
    ...(input.signal ? [input.signal] : []),
  )
  let leaseReleased = false
  const releaseLease = () => {
    if (leaseReleased) return
    leaseReleased = true
    clearInterval(renewal)
    deadline.signal.removeEventListener("abort", releaseLeaseOnAbort)
    releaseControlLeaseOnErrorPath({
      target: "lifecycle",
      targetID,
      leaseID: acquired.lease.id,
      ownerOccurrenceID,
      now: Date.now(),
    })
  }
  const releaseLeaseOnAbort = () => releaseLease()
  deadline.signal.addEventListener("abort", releaseLeaseOnAbort, { once: true })
  const renewal = setInterval(() => {
    if (leaseReleased || deadline.signal.aborted) {
      clearInterval(renewal)
      return
    }
    try {
      renewControlLease({
        target: "lifecycle",
        targetID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        leaseMilliseconds: RECOVERY_LEASE_MS,
      })
    } catch (error) {
      clearInterval(renewal)
      ownerAbort.abort(error)
    }
  }, RECOVERY_LEASE_MS / 3)
  renewal.unref()

  try {
    for (let claimAttempt = 0; claimAttempt < MAX_RECOVERY_CLAIM_ATTEMPTS; claimAttempt += 1) {
      deadline.signal.throwIfAborted()
      const closure = currentMissionExecutionClosure(sessionID)
      if (closure?.state === "closing" || closure?.state === "closed") {
        return { status: "closure_settled", sessionID, closureEventID: closure.eventID }
      }
      if (!closure || closure.state !== "opened") {
        throw new Error(`Mission Session ${sessionID} has interrupted work without an opened execution occurrence`)
      }

      const observedOwner = SessionPromptOwner.observeCurrent(sessionID)
      const owner = observedOwner?.authority
      if (observedOwner) {
        if (observedOwner.observation === "exact_live" || observedOwner.observation === "unknown_live") {
          return { status: "live", sessionID, ownerGeneration: observedOwner.authority.generation }
        }
      }

      const persistedWake = readActionableMissionProcessRecoveryWake({
        sessionID,
        missionID: mission.missionID,
        openedEventID: closure.eventID,
      })
      const trailingIncomplete = readTrailingIncompleteAssistantMessageIDs(sessionID)
      if (!persistedWake && trailingIncomplete.length > 0) {
        const settledQuestions = Database.readSnapshot((db) =>
          settledUnfinishedToolQuestions(db, { projectID: mission.projectID, sessionID }),
        ).filter((item) => trailingIncomplete.includes(item.messageID))
        for (const { request, terminal } of settledQuestions) {
          if (terminal.type === "question.abandoned") continue
          await sessionExecution.get().resumeQuestion(request, terminal, { backgroundLoop: true })
        }
        const remainingIncomplete =
          settledQuestions.length > 0 ? readTrailingIncompleteAssistantMessageIDs(sessionID) : trailingIncomplete
        const recoverableQuestions = Database.readSnapshot((db) =>
          recoverableToolQuestions(db, { projectID: mission.projectID, sessionID }),
        ).filter((item) => remainingIncomplete.includes(item.messageID))
        for (const { request } of recoverableQuestions) {
          await Question.restore(request)
        }
        const waitingMessageIDs = new Set([
          ...recoverableQuestions.map((item) => item.messageID),
          ...Database.readSnapshot((db) =>
            settledUnfinishedToolQuestions(db, { projectID: mission.projectID, sessionID }),
          ).map((item) => item.messageID),
        ])
        if (
          remainingIncomplete.length === 0 ||
          remainingIncomplete.every((messageID) => waitingMessageIDs.has(messageID))
        ) {
          return { status: "not_needed", sessionID }
        }
      }
      const interruptedAssistantMessageIDs = persistedWake
        ? persistedWake.reason.interruptedAssistantMessageIDs
        : trailingIncomplete
      const unansweredInput =
        !persistedWake && interruptedAssistantMessageIDs.length === 0
          ? readUnansweredMissionOperatorInput({ sessionID, openedEventID: closure.eventID })
          : undefined
      if (!persistedWake && interruptedAssistantMessageIDs.length === 0 && !unansweredInput) {
        return { status: "not_needed", sessionID }
      }
      if (!persistedWake && !unansweredInput && !owner) {
        throw new Error(`Mission Session ${sessionID} has an interrupted frontier without its exact dead Prompt owner`)
      }
      const interruptedFrontierDigest = SessionWake.recoveryFrontierDigest(interruptedAssistantMessageIDs)
      const identity = persistedWake
        ? {
            occurrenceID: persistedWake.reason.occurrenceID,
            wakeMessageID: persistedWake.messageID,
            wakeTextPartID: "",
            wakeControlID: "",
          }
        : unansweredInput
          ? {
              occurrenceID: closure.eventID,
              wakeMessageID: unansweredInput.messageID,
              wakeTextPartID: "",
              wakeControlID: "",
            }
          : recoveryIdentity({
              closureEventID: closure.eventID,
              deadOwnerGeneration: owner!.generation,
              interruptedFrontierDigest,
            })

      const exactIncompleteFrontier = [
        ...new Set([
          ...(persistedWake
            ? readIncompleteMissionAssistantMessageIDs(sessionID, persistedWake.reason.interruptedAssistantMessageIDs)
            : []),
          ...trailingIncomplete,
        ]),
      ].toSorted()
      const completedAt = Date.now()
      let receipt: {
        sessionID: string
        messageID: string
        activation: Promise<SessionWake.WakeActivation>
        completion: Promise<SessionWake.WakeCompletion>
      }
      try {
        receipt = await admitMissionExecutionWake({
          missionID: mission.missionID,
          sessionID,
          wake: async (missionAdmission) => {
            if (!persistedWake && !unansweredInput) {
              await beforeRecoveryWriteAheadForTest?.({ sessionID, wakeMessageID: identity.wakeMessageID })
              deadline.signal.throwIfAborted()
              const reason: RecoveryReason = {
                source: "mission.process_recovery",
                version: 3,
                missionID: mission.missionID,
                occurrenceID: identity.occurrenceID,
                openedEventID: closure.eventID,
                deadOwnerGeneration: owner!.generation,
                interruptedFrontierDigest,
                interruptedAssistantMessageIDs,
              }
              const prompt = applyMissionControlPromptOverlay({
                sessionID,
                messageID: identity.wakeMessageID,
                author: "OpenCorvus runtime recovery",
                agent: "mission",
                noReply: true as const,
                extra: {
                  ...SessionWake.reasonExtra(reason),
                  surface: "panel" as const,
                },
                byteMaterializationProjectID: mission.projectID,
                parts: [
                  {
                    id: identity.wakeTextPartID,
                    type: "text" as const,
                    text: recoveryPrompt(interruptedAssistantMessageIDs.length),
                  },
                ],
              })
              await SessionPrompt.persistNoReplySequence([
                {
                  input: prompt,
                  hooks: {
                    controls: (message) => [
                      {
                        id: identity.wakeControlID,
                        sessionID,
                        kind: "wake_reason",
                        status: "consumed",
                        owner: reason.source,
                        payload: { messageID: message.id, wake_reason: reason },
                      },
                    ],
                    preflightBundle: missionAdmission.preflightBundle,
                    commitBundle: () =>
                      Database.use((db) => {
                        Database.requireActiveTransaction("recoverMissionProcessSession.writeAhead")
                        assertControlLeaseInTransaction(db, {
                          target: "lifecycle",
                          targetID,
                          leaseID: acquired.lease.id,
                          ownerOccurrenceID,
                          now: Date.now(),
                        })
                        assertExactIncompleteFrontierInTransaction({
                          sessionID,
                          messageIDs: exactIncompleteFrontier,
                        })
                        assertObservedPromptOwnerInTransaction(db, sessionID, observedOwner)
                        SessionPromptOwner.releaseDeadInTransaction(db, { observed: observedOwner! })
                      }),
                  },
                },
              ])
              await afterRecoveryWriteAheadForTest?.({ sessionID, wakeMessageID: identity.wakeMessageID })
              deadline.signal.throwIfAborted()
            } else {
              const targetMessageID = persistedWake?.messageID ?? unansweredInput!.messageID
              const persistedMessage = await MessageStore.get({ sessionID, messageID: targetMessageID })
              if (persistedMessage.info.role !== "user") {
                throw new Error(`Mission recovery Message ${targetMessageID} changed participant role`)
              }
              const persistedUserInfo = persistedMessage.info
              const persistedUserParts = persistedMessage.parts
              Database.immediateTransaction((db) => {
                missionAdmission.preflightBundle(persistedUserInfo, persistedUserParts)
                assertControlLeaseInTransaction(db, {
                  target: "lifecycle",
                  targetID,
                  leaseID: acquired.lease.id,
                  ownerOccurrenceID,
                  now: Date.now(),
                })
                if (persistedWake) {
                  if (
                    !readActionableMissionProcessRecoveryWake({
                      sessionID,
                      missionID: mission.missionID,
                      openedEventID: closure.eventID,
                    })
                  ) {
                    throw new RecoveryClaimConflictError(
                      `Mission Session ${sessionID} recovery wake ${persistedWake.messageID} settled before recovery claim`,
                    )
                  }
                } else if (
                  readUnansweredMissionOperatorInput({
                    sessionID,
                    openedEventID: closure.eventID,
                  })?.messageID !== targetMessageID
                ) {
                  throw new RecoveryClaimConflictError(
                    `Mission Session ${sessionID} unanswered input ${targetMessageID} settled before recovery claim`,
                  )
                }
                assertExactIncompleteFrontierInTransaction({
                  sessionID,
                  messageIDs: exactIncompleteFrontier,
                })
                assertObservedPromptOwnerInTransaction(db, sessionID, observedOwner)
                if (owner) {
                  SessionPromptOwner.releaseDeadInTransaction(db, { observed: observedOwner! })
                }
              })
            }

            const assertRecoveryOwner = (db: Database.TxOrDb) => {
              deadline.signal.throwIfAborted()
              missionAdmission.ownerPreflight(db)
              assertControlLeaseInTransaction(db, {
                target: "lifecycle",
                targetID,
                leaseID: acquired.lease.id,
                ownerOccurrenceID,
                now: Date.now(),
              })
            }
            if (exactIncompleteFrontier.length > 0) {
              await SessionLoop.terminalizeRecoveredIncompleteAssistant(
                sessionID,
                deadline.signal,
                exactIncompleteFrontier.map((messageID) => ({ messageID, completedAt })),
                assertRecoveryOwner,
              )
            }
            if (readIncompleteMissionAssistantMessageIDs(sessionID, exactIncompleteFrontier).length > 0) {
              throw new Error(`Mission Session ${sessionID} interrupted assistant frontier did not terminalize`)
            }
            deadline.signal.throwIfAborted()

            const ownerPreflight = SessionPromptOwner.recoveryFencePreflight({
              sessionID,
              messageID: identity.wakeMessageID,
              preflight: assertRecoveryOwner,
            })
            return {
              sessionID,
              messageID: identity.wakeMessageID,
              ...SessionWake.resumePersistedWakeWithReceipt({
                sessionID,
                messageID: identity.wakeMessageID,
                directory: mission.directory,
                signal: deadline.signal,
                retryFailedReply: Boolean(persistedWake),
                ownerPreflight,
                ownerLifecycle: missionAdmission.ownerLifecycle,
              }),
            }
          },
        })
      } catch (error) {
        if (
          MissionExecutionWakeClosedError.isInstance(error) ||
          MissionExecutionClosingError.isInstance(error)
        ) {
          const currentClosure = currentMissionExecutionClosure(sessionID)
          if (currentClosure?.state === "closing" || currentClosure?.state === "closed") {
            return { status: "closure_settled", sessionID, closureEventID: currentClosure.eventID }
          }
        }
        if (error instanceof RecoveryClaimConflictError && claimAttempt + 1 < MAX_RECOVERY_CLAIM_ATTEMPTS) {
          continue
        }
        throw error
      }
      if (receipt.messageID !== identity.wakeMessageID) {
        throw new Error(`Mission process recovery wake identity changed for ${sessionID}`)
      }
      try {
        await receipt.activation
        // Recovery bounds the handoff to a physical Prompt owner. Release the
        // exclusive lifecycle handoff lease immediately once admitted so live
        // abort/archive/delete operations do not contend with turn execution.
        releaseLease()
        deadline.signal.throwIfAborted()
        deadline.clearTimeout()
        const completion = await receipt.completion
        deadline.signal.throwIfAborted()
        if (!completion.ok) {
          const currentClosure = currentMissionExecutionClosure(sessionID)
          if (currentClosure?.state === "closing" || currentClosure?.state === "closed") {
            return { status: "closure_settled", sessionID, closureEventID: currentClosure.eventID }
          }
          throw new Error(`Mission process recovery wake ${identity.wakeMessageID} failed: ${completion.error}`)
        }
      } catch (error) {
        const currentClosure = currentMissionExecutionClosure(sessionID)
        if (currentClosure?.state === "closing" || currentClosure?.state === "closed") {
          return { status: "closure_settled", sessionID, closureEventID: currentClosure.eventID }
        }
        throw error
      }
      return {
        status: "woken",
        sessionID,
        occurrenceID: identity.occurrenceID,
        attempt: 1,
        wakeMessageID: identity.wakeMessageID,
      }
    }
    throw new Error(`Mission Session ${sessionID} recovery claim did not converge after ${MAX_RECOVERY_CLAIM_ATTEMPTS} attempts`)
  } finally {
    clearInterval(renewal)
    deadline.signal.removeEventListener("abort", releaseLeaseOnAbort)
    deadline.clearTimeout()
    releaseLease()
  }
}
