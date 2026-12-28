import * as settlement from "./owner-settlement"
import { cancellationReceipts, retainedCleanup, hasAdoptableRetainedCleanup, pendingReleases } from "./owner-settlement"
import { SessionPromptLoopFinishedError } from "./owner-settlement"
import * as ingress from "./root-ingress-ownership"
import * as replies from "./reply-callbacks"
import {
  statesByDirectory, sessionDirectoryIndex, directoryKey, existingStateEntryBySessionID,
  existingStateEntryByAbort, existingStateEntryForSession,
} from "./state-directory"
import { Message } from "../message"
import { SessionStatus } from "../status"
import {
  ExecutionCancellationError, cancellationReasonText, createExecutionCancellationOrigin,
  isExecutionCancellationError,
} from "./cancellation"
import { awaitWithAbort } from "@/util/abort"
import { SessionPromptOwner } from "./owner"
import { Database } from "@/storage/db"
import type { RuntimeExecutionReservation } from "@/runtime/execution-settlement"
import * as admissions from "./admission"

export { SessionPromptLoopFinishedError }

export class SessionPromptReplyError extends Error {
  constructor(
    public readonly sessionID: string,
    public readonly messageID: string,
    public readonly assistantError: unknown,
  ) {
    const record = assistantError as { name?: unknown; data?: { message?: unknown } } | undefined
    const name = typeof record?.name === "string" ? record.name : "AssistantReplyError"
    const detail = typeof record?.data?.message === "string" ? `: ${record.data.message}` : ""
    super(`Session ${sessionID} assistant reply ${messageID} failed with ${name}${detail}`)
    this.name = "SessionPromptReplyError"
  }
}

export namespace SessionPromptState {
  export import attachedReplyTargets = replies.attachedReplyTargets
  export import hasAttachedPromptWork = replies.hasAttachedPromptWork
  export import hasCallbacksBeyondResult = replies.hasCallbacksBeyondResult
  export import hasCallbacksBeyondSummaryControl = replies.hasCallbacksBeyondSummaryControl
  export import flushCallbacks = replies.flushCallbacks
  export import rejectAttachedCallbacks = replies.rejectAttachedCallbacks
  export const log = settlement.log
  export type CancellationReceipt = settlement.CancellationReceipt
  export const beginTermination = settlement.beginTermination
  export const cancellationReceipt = settlement.cancellationReceipt
  export const joinCancellationSettlement = settlement.joinCancellationSettlement
  export const clearCancellationReceipt = settlement.clearCancellationReceipt
  export const hasPendingCancellationSettlement = settlement.hasPendingCancellationSettlement
  export const subscribeCancellationSettled = settlement.subscribeCancellationSettled
  export const cancel = settlement.cancel
  export const cancelOwned = settlement.cancelOwned
  export const waitForOwnedFinish = settlement.waitForOwnedFinish
  export const pendingOwnerReleases = settlement.pendingOwnerReleases
  export const finish = settlement.finish
  export const release = settlement.release
  export const IDLE_CHAT_LIMITS = admissions.IDLE_CHAT_LIMITS
  export type ResultMode = admissions.ResultMode
  export const withPromptOwnerCapture = admissions.withPromptOwnerCapture
  export const state = admissions.state
  export const start = admissions.start
  export const localPromptOccupancy = admissions.localPromptOccupancy
  export const startExclusive = admissions.startExclusive
  export const assertLocalPromptIdle = admissions.assertLocalPromptIdle
  export const claimPromptStartReservation = admissions.claimPromptStartReservation
  export const acquireProcessSettlementGate = admissions.acquireProcessSettlementGate
  export const claimPromptSettlementReservation = admissions.claimPromptSettlementReservation
  export const beginExecutionOccurrence = admissions.beginExecutionOccurrence
  export const beginControlExecution = admissions.beginControlExecution
  export const enterStandby = admissions.enterStandby
  export const retainIdleChat = admissions.retainIdleChat
  export const retireIdleStandbyPrompts = admissions.retireIdleStandbyPrompts
  export const capturePromptOwner = admissions.capturePromptOwner
  export const resume = admissions.resume

  export function leaveStandby(sessionID: string, owner: AbortSignal) {
    const match = existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]
    if (match) match.standby = undefined
    return match?.terminating === "closing" && !owner.aborted
  }

  export function bindMessageOwner(sessionID: string, messageID: string, owner: AbortSignal): void {
    const active = existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]
    if (!active) throw new Error(`Session ${sessionID} cannot bind message ${messageID} to an inactive prompt owner`)
    active.messageIDs.add(messageID)
    active.latestMessageID = messageID
  }

  export function messageOwner(sessionID: string, messageID: string): AbortSignal | undefined {
    const active = existingStateEntryBySessionID(sessionID)?.promptState[sessionID]
    return active?.messageIDs.has(messageID) ? active.abort.signal : undefined
  }

  export function latestMessageID(sessionID: string, owner: AbortSignal): string | undefined {
    return existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]?.latestMessageID
  }

  export function touch(sessionID: string, directory?: string): void {
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (!match) return
    match.timeUpdated = Date.now()
  }

  export function activity(sessionID: string, directory?: string) {
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (!match) return undefined
    return {
      timeCreated: match.timeCreated,
      timeUpdated: match.timeUpdated,
      timeCancelled: match.timeCancelled,
    }
  }

  export function attach(
    sessionID: string,
    directory?: string,
    resultMode: ResultMode = "reply",
    replyToMessageID?: string,
    summaryControlID?: string,
    waitSignal?: AbortSignal,
  ): Promise<Message.WithParts> {
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (!match) {
      return Promise.reject(new Error(`Session ${sessionID} prompt owner missing during attach`))
    }
    if (match.terminating) return Promise.reject(new admissions.BusyError(sessionID))
    match.standby = undefined
    admissions.publishPromptOwnerCapture(sessionID, match, false)
    if (match.abort.signal.aborted || match.timeCancelled !== undefined) {
      if (!match.cancellation) {
        return Promise.reject(new Error(`Session ${sessionID} has an aborted prompt owner without typed cancellation`))
      }
      return Promise.reject(match.cancellation)
    }
    touch(sessionID, directory)
    const { promise, resolve, reject } = Promise.withResolvers<Message.WithParts>()
    const callback = { resolve, reject, resultMode, replyToMessageID, summaryControlID }
    match.callbacks.push(callback)
    if (!waitSignal) return promise
    return awaitWithAbort(promise, waitSignal).finally(() => {
      if (!waitSignal.aborted) return
      const index = match.callbacks.indexOf(callback)
      if (index >= 0) match.callbacks.splice(index, 1)
    })
  }

  export async function enterLoop(input: {
    sessionID: string
    directory: string
    resumeExisting: boolean
    waitSignal?: AbortSignal
    inboxWake?: SessionPromptOwner.InboxWake
    resultMode: ResultMode
    replyToMessageID?: string
    summaryControlID?: string
  }): Promise<
    | {
        abort: AbortSignal | undefined
        startedOwner: boolean
        firstResult: Promise<Message.WithParts>
      }
    | { existingOwner: SessionPromptOwner.Authority }
  > {
    const { sessionID, directory, waitSignal } = input
    while (true) {
      waitSignal?.throwIfAborted()
      if (pendingReleases.has(sessionID)) await finish(sessionID, undefined, directory)
      const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
      if (match?.terminating) {
        await awaitWithAbort(match.reusable, waitSignal)
        continue
      }
      const receipt = cancellationReceipts.get(sessionID)
      if (receipt?.directory !== directoryKey(directory)) break
      // A fresh start can adopt retained cleanup and retry it immediately.
      if (!input.resumeExisting && hasAdoptableRetainedCleanup(receipt)) break
      await awaitWithAbort(receipt.reusable, waitSignal)
    }

    let abort: AbortSignal | undefined
    if (input.resumeExisting) {
      abort = resume(sessionID, directory)
    } else {
      const admission = admissions.admitStart(sessionID, directory, input.inboxWake)
      if (admission.type === "peer" || (input.inboxWake && admission.type === "local")) {
        return { existingOwner: admission.authority }
      }
      if (admission.type === "owner") abort = admission.abort
      else {
        // Local attachments skip acquire(). Verify this wake against the same generation.
        const preflight = admissions.captureFor(sessionID)?.preflight
        if (preflight) {
          Database.immediateTransaction(db => {
            SessionPromptOwner.requireGenerationInTransaction(db, sessionID, admission.authority.generation)
            preflight(db)
          })
        }
      }
    }
    return {
      abort,
      startedOwner: !input.resumeExisting && abort !== undefined,
      firstResult: attach(
        sessionID, directory, input.resultMode, input.replyToMessageID, input.summaryControlID,
        abort ? undefined : waitSignal,
      ),
    }
  }

  export function generationForOwner(sessionID: string, owner: AbortSignal) {
    return existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]?.durableOwner.generation
  }

  export function localOwnerGeneration(sessionID: string, directory: string) {
    return existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]?.durableOwner.generation
  }

  export function ownsExecutingInput(sessionID: string, directory: string, expectedInputMessageID: string) {
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (!match || match.terminating || match.abort.signal.aborted) return false
    const durable = SessionPromptOwner.current(sessionID)
    const occurrence = SessionStatus.executionOccurrence(sessionID)
    return SessionPromptOwner.sameAuthority(match.durableOwner, durable) &&
      durable?.active_input_message_id === expectedInputMessageID &&
      occurrence?.owner === match.abort.signal && occurrence.inputMessageID === expectedInputMessageID &&
      (!occurrence.status || SessionStatus.isExecuting(occurrence.status))
  }

  export function promptPhase(sessionID: string, directory?: string): "absent" | "open" | "closing" {
    const owner = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (!owner) return "absent"
    return owner.abort.signal.aborted || owner.terminating ? "closing" : "open"
  }

  export function hasOwnedPrompt(sessionID: string, directory?: string): boolean {
    return promptPhase(sessionID, directory) !== "absent"
  }

  export function hasOwnedPromptInAnyDirectory(sessionID: string): boolean {
    return existingStateEntryBySessionID(sessionID) !== undefined
  }

  export function ownedPromptSessionIDs(): string[] {
    return [...sessionDirectoryIndex.keys()]
  }

  /** Physical prompt ownership for one exact filesystem directory. */
  export function hasOwnedPromptInDirectory(directory: string): boolean {
    const promptState = statesByDirectory.get(directoryKey(directory))
    return Boolean(promptState && Object.keys(promptState).length > 0)
  }

  export const waitForRootWakeSettlement = ingress.waitForRootWakeSettlement
  export const runTaskRootIngress = ingress.runTaskRootIngress
  export const cancelTaskRootIngresses = ingress.cancelTaskRootIngresses
  export const assertSessionCreationAllowed = ingress.assertSessionCreationAllowed
  export const beginRootSessionDestructiveScope = ingress.beginRootSessionDestructiveScope
  export const beginRootSessionProcessShutdownHandoff = ingress.beginRootSessionProcessShutdownHandoff
  export const waitForTaskRootIngressIdle = ingress.waitForTaskRootIngressIdle

  export function promptOwner(sessionID: string): AbortSignal | undefined {
    return existingStateEntryBySessionID(sessionID)?.promptState[sessionID]?.abort.signal
  }

  /** A Mission resumed from its inbox acquires its execution occurrence
   * when the first queued Message commits, after the prompt owner exists. */
  export function bindPromptOwnerLifecycle(sessionID: string, owner: AbortSignal, lifecycle: (owner: AbortSignal) => Disposable) {
    const entry = existingStateEntryForSession(sessionID).promptState?.[sessionID]
    if (!entry || entry.abort.signal !== owner || entry.ownerLifecycle) {
      throw new Error(`Session ${sessionID} cannot attach a lifecycle to a different or already bound prompt owner`)
    }
    entry.ownerLifecycle = lifecycle(owner)
  }

  export const hasGeneration = hasOwnedPromptInAnyDirectory

  export function waitForFinish(sessionID: string, directory?: string): Promise<void> {
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (match) return match.finished
    return cancellationReceipt(sessionID, directory)?.finished ?? Promise.resolve()
  }

  /** A detached reply can reject before the loop has persisted its abort and released its owner. */
  export function bindWakeCancellation(input: {
    reservation: RuntimeExecutionReservation
    sessionID: string
    directory: string
    messageID?: string
    surface: string
    signal?: AbortSignal
  }) {
    const { reservation, sessionID, directory } = input
    // The caller may have other listeners that consume its abort event.
    const signal = input.signal && AbortSignal.any([input.signal])
    let owner: AbortSignal | undefined
    function origin(reason: unknown, source: "process.shutdown" | "runtime.prompt_owner") {
      return createExecutionCancellationOrigin({
        actor: "runtime", source, surface: input.surface, targetSessionID: sessionID,
        messageID: input.messageID,
        reason: cancellationReasonText(reason),
      })
    }
    function cancelOwner(reason: unknown) {
      if (!owner) return
      try {
        cancelOwned(sessionID, directory, owner, {
          origin: isExecutionCancellationError(reason) ? reason.origin : origin(reason, "process.shutdown"),
        })
      } catch (error) {
        log.warn("wake cancellation failed", { sessionID, messageID: input.messageID, surface: input.surface, error })
      }
    }
    reservation.onCancel(cancelOwner)
    function cancelFromCaller() {
      // The original driver may already be processing the next input.
      const current = owner && SessionStatus.executionOccurrence(sessionID)
      if (input.messageID && current?.owner && current.owner === promptOwner(sessionID) &&
        current.inputMessageID !== input.messageID) return
      const reason = signal?.reason
      if (isExecutionCancellationError(reason)) return reservation.cancel(reason)
      const cause = origin(reason, "runtime.prompt_owner")
      reservation.cancel(new ExecutionCancellationError({
        source: "session_prompt", sessionID, message: cause.reason, cause: reason, origin: cause,
      }))
    }
    if (signal?.aborted) cancelFromCaller()
    else signal?.addEventListener("abort", cancelFromCaller, { once: true })
    const detachCaller = () => signal?.removeEventListener("abort", cancelFromCaller)
    function captureOwner(current: AbortSignal) {
      owner = current
      if (reservation.signal.aborted) cancelOwner(reservation.signal.reason)
    }
    return {
      detachCaller,
      captureOwner,
      captureSubmittedTurn(current: AbortSignal, startedOwner: boolean) {
        // A handed-off input is still tracked until delivery. Its caller waits independently.
        if (startedOwner) captureOwner(current)
        else if (!owner) detachCaller()
      },
      finish() {
        detachCaller()
        if (owner?.aborted) return waitForOwnedFinish(sessionID, directory, owner)
      },
    }
  }

  export const TestHooks = {
    taskRootIngressSnapshot(rootSessionID: string) {
      return ingress.taskRootIngressSnapshot(rootSessionID)
    },
    promptResourceSnapshot(sessionID: string) {
      const entry = existingStateEntryBySessionID(sessionID)
      return {
        promptOwners: entry?.promptState[sessionID] ? 1 : 0,
        messageOwnerRegistries: entry?.promptState[sessionID]?.messageIDs ? 1 : 0,
        startReservations: admissions.reservationCount(sessionID),
        cancellationReceipts: (cancellationReceipts.has(sessionID) ? 1 : 0) + (retainedCleanup.get(sessionID)?.size ?? 0),
      }
    },
    isPromptTerminating(sessionID: string, directory?: string) {
      return Boolean(existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]?.terminating)
    },
  }

}
