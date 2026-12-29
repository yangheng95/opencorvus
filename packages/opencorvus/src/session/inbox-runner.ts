import { cancelSessionPromptInScope, awaitSessionPromptFinishedInScope } from "@/engine/cancellation-scope"
import { currentMissionExecutionClosure } from "@/mission/execution-closure"
import { hasUndecidedStandalonePermissionWait } from "@/permission/authority-continuations"
import { hasUndecidedStandaloneQuestionWait } from "@/question/publication"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { RuntimeExecutionSettlement, type RuntimeExecutionReservation } from "@/runtime/execution-settlement"
import { Log } from "@/util/log"
import { Session } from "./index"
import { SessionInbox } from "./inbox"
import { isStrandedDirectInputInTransaction } from "./inbox-replay"
import { MessageStore } from "./message-store"
import { SessionPrompt } from "./prompt/execution"
import {
  ExecutionCancellationError,
  isExecutionCancellationError,
  type ExecutionCancellationOrigin,
} from "./prompt/cancellation"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionPromptState } from "./prompt/state"
import { SessionStatus } from "./status"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { SubagentRuntime } from "@/runtime/subagent-runtime"

const log = Log.create({ service: "session.inbox" })

export namespace SessionInboxRunner {
  interface BackgroundTurn {
    kind: "inbox" | "user_turn"
    directory: string
    messageID?: string
    reservation: RuntimeExecutionReservation
    done: Promise<unknown>
    retryThrough?: number
    failedAtRevision?: number
  }

  type LocalTurn =
    | BackgroundTurn
    | { kind: "preparing"; directory: string; messageID?: string; cancel: (reason: ExecutionCancellationError) => void }
  const turns = new Map<string, Set<LocalTurn>>()

  function register(sessionID: string, turn: LocalTurn) {
    const current = turns.get(sessionID) ?? new Set<LocalTurn>()
    current.add(turn)
    turns.set(sessionID, current)
    return () => {
      current.delete(turn)
      if (!current.size) turns.delete(sessionID)
    }
  }

  /** Stop can withdraw a submission during preflight, before it has a durable identity. */
  export function preparing(
    session: Pick<Session.Info, "id" | "directory">,
    cancel: (reason: ExecutionCancellationError) => void,
    messageID?: string,
  ) {
    return { [Symbol.dispose]: register(session.id, { kind: "preparing", directory: session.directory, messageID, cancel }) }
  }

  /** Whether this process currently owns a preparing or admitted turn for the exact input message. */
  export function hasLocalTurnForInput(sessionID: string, directory: string, messageID: string): boolean {
    for (const turn of turns.get(sessionID) ?? []) {
      if (turn.directory === directory && turn.messageID === messageID) return true
    }
    return false
  }

  export function trackTurn(sessionID: string, turn: BackgroundTurn) {
    const release = register(sessionID, turn)
    turn.done = turn.done.finally(() => {
      release()
      if (
        turn.retryThrough &&
        !turn.reservation.signal.aborted &&
        (turn.failedAtRevision === undefined || turn.retryThrough > turn.failedAtRevision)
      ) {
        wakeReleased(sessionID, turn.directory, turn.retryThrough)
      }
      SessionInbox.notifyWake(sessionID)
    })
    turn.reservation.settleWith(turn.done)
    if (turn.kind === "user_turn") SessionInbox.notifyWake(sessionID)
  }

  function currentDrain(sessionID: string) {
    for (const turn of turns.get(sessionID) ?? []) {
      if (turn.kind === "inbox" && !turn.reservation.signal.aborted) return turn
    }
  }

  export function isDraining(sessionID: string) {
    for (const turn of turns.get(sessionID) ?? []) if (turn.kind !== "preparing") return true
    if (SessionPromptState.hasOwnedPromptInAnyDirectory(sessionID)) return false
    // A peer may have accepted the wake but not yet created an assistant row.
    return Boolean(SessionPromptOwner.livePeer(sessionID)?.inbox_wake_seq)
  }

  /**
   * Launch a detached, settlement-tracked SessionLoop to drain durable
   * SessionInbox work under an independent initialized Project owner.
   */
  export function wakeReleased(sessionID: string, directory: string, through: number): boolean {
    if (SessionInbox.isSessionArchived(sessionID)) return false
    if (SessionPromptState.hasOwnedPromptInAnyDirectory(sessionID) || SessionPromptOwner.livePeer(sessionID)) return false
    // Keep the durable wake revision intact while a standalone permission or
    // question wait is still undecided; draining ahead of the decision would
    // duplicate replies and consume queued follow-ups prematurely.
    if (hasUndecidedStandalonePermissionWait({ sessionID }) || hasUndecidedStandaloneQuestionWait({ sessionID })) {
      return false
    }
    const outstanding = SessionPromptOwner.pendingHandoff(sessionID)
    if (outstanding < through || !SessionInbox.hasPendingThrough(sessionID, outstanding)) return false
    const previous = currentDrain(sessionID)
    if (previous) {
      // The previous project may still be unwinding after releasing its prompt.
      previous.retryThrough = Math.max(previous.retryThrough ?? 0, outstanding)
      return true
    }
    const reservation = RuntimeExecutionSettlement.reserve("session_wake_loop", `session-inbox-drain:${sessionID}`)
    const cancellationBridge = SessionPromptState.bindWakeCancellation({
      reservation,
      sessionID,
      directory,
      surface: "session-inbox-drain",
    })

    const withdrawn = new Error("Inbox wake withdrawn before acquisition")
    const inboxWake = () => {
      // Preparation and waiting for a closing owner may span edits, removals
      // or a later explicit resume. Only an outstanding request can start work.
      const revision = SessionPromptOwner.pendingHandoff(sessionID)
      if ((through || turn.retryThrough) && !SessionInbox.hasPendingThrough(sessionID, revision)) throw withdrawn
      return revision
    }

    const drain = async () => {
      try {
        // Capture the stop before asynchronously acquiring a project. This
        // driver must never reopen a newer stop that wins during preparation.
        const closure = currentMissionExecutionClosure(sessionID)
        const resumeFrom = closure?.state === "closed" && closure.source === "mission.abort" ? closure.eventID : undefined
        await runWithInitializedIndependentProject({
          directory,
          signal: reservation.signal,
          fn: async () => {
            while (!reservation.signal.aborted) {
              const result = await SessionPrompt.withPromptOwnerCapture(
                sessionID,
                (owner, started) => {
                  if (!started) return
                  cancellationBridge.captureOwner(owner)
                  // Submissions before the first owner arrived belong to this run.
                  through = 0
                  turn.retryThrough = undefined
                },
                () => SessionPrompt.drainInbox(sessionID, inboxWake, { resumeFrom, signal: reservation.signal }),
                () => reservation.signal.throwIfAborted(),
              )
              if (result === "handed_off") return
              const pendingWake = SessionPromptOwner.pendingHandoff(sessionID)
              const hasRequestedInbox =
                pendingWake > 0 && SessionInbox.hasPendingThrough(sessionID, pendingWake)
              if (!hasRequestedInbox && !MessageStore.hasPendingInput(sessionID)) break
            }
          },
        })
      } catch (error) {
        if (error === withdrawn) return
        if (isExecutionCancellationError(error) || isExecutionCancellationError(reservation.signal.reason)) {
          log.info("session inbox drain cancelled", { sessionID })
          return
        }
        turn.failedAtRevision = SessionInbox.view(sessionID).revision
        log.error("session inbox drain failed", {
          sessionID,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const done = Promise.resolve().then(() => {
      if (!reservation.signal.aborted) return drain()
    }).finally(cancellationBridge.finish)
    const turn: BackgroundTurn = { kind: "inbox", directory, reservation, done }
    trackTurn(sessionID, turn)
    return true
  }

  function wakeAfterCommit(sessionID: string, directory: string, action: "enqueue" | "resume", through: number) {
    SessionInbox.afterCommit(() => {
      const phase = SessionPromptState.promptPhase(sessionID, directory)
      if (phase === "absent") {
        wakeReleased(sessionID, directory, through)
      } else if (phase === "open") {
        const owner = SessionPromptState.promptOwner(sessionID)
        if (owner) SessionStatus.markContinuingPromptGeneration(sessionID, owner)
        // Enqueue already signals standby waiters alongside its committed view.
        if (action === "resume") SessionInbox.notifyWake(sessionID)
      }
    })
  }

  /**
   * Enqueue an interactive/steerable message and wake the Session driver.
   * If the Session is currently unwinding an active cancellation, waking
   * input is routed to `next_turn` and registered on the closing generation.
   */
  /**
   * Re-drive an inbox-admitted user message that became stranded when a prior
   * process crashed after committing admission (`skipPendingDelivery: true`)
   * and before persisting its first assistant reply. Reuses the exact admitted
   * `messageID` without creating a second user message.
   */
  export function recoverStrandedAdmittedInput(input: {
    sessionID: string
    directory: string
    messageID?: string
  }): boolean {
    const { sessionID, directory } = input
    if (SessionInbox.isSessionArchived(sessionID)) return false
    if (SessionPromptState.hasOwnedPromptInAnyDirectory(sessionID) || SessionPromptOwner.livePeer(sessionID)) {
      return false
    }
    if (hasUndecidedStandalonePermissionWait({ sessionID }) || hasUndecidedStandaloneQuestionWait({ sessionID })) {
      return false
    }
    const stranded = SessionInbox.findStrandedAdmittedInput(sessionID)
    if (!stranded) return false
    if (input.messageID && stranded.messageID !== input.messageID) return false
    if (hasLocalTurnForInput(sessionID, directory, stranded.messageID)) return true
    if (currentDrain(sessionID)) return true

    const reservation = RuntimeExecutionSettlement.reserve(
      "session_wake_loop",
      `session-inbox-stranded:${sessionID}:${stranded.messageID}`,
    )
    const cancellationBridge = SessionPromptState.bindWakeCancellation({
      reservation,
      sessionID,
      directory,
      surface: "session-inbox-stranded-recovery",
    })

    const run = async () => {
      try {
        await runWithInitializedIndependentProject({
          directory,
          signal: reservation.signal,
          fn: async () => {
            await SessionPrompt.withPromptOwnerCapture(
              sessionID,
              (owner, started) => {
                if (started) cancellationBridge.captureOwner(owner)
              },
              () => SessionPrompt.loop({ sessionID, reply_to_message_id: stranded.messageID }),
              () => reservation.signal.throwIfAborted(),
            )
          },
        })
      } catch (error) {
        if (isExecutionCancellationError(error) || isExecutionCancellationError(reservation.signal.reason)) {
          log.info("stranded inbox input recovery cancelled", { sessionID, messageID: stranded.messageID })
          return
        }
        log.error("stranded inbox input recovery failed", {
          sessionID,
          messageID: stranded.messageID,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const done = Promise.resolve()
      .then(() => {
        if (!reservation.signal.aborted) return run()
      })
      .finally(cancellationBridge.finish)
    trackTurn(sessionID, {
      kind: "user_turn",
      directory,
      messageID: stranded.messageID,
      reservation,
      done,
    })
    return true
  }

  /**
   * Re-drive a direct public user input stranded under a proven-dead prompt
   * owner before its first assistant row existed. Re-verifies the exact dead
   * owner authority inside the takeover transaction so concurrent same-identity
   * client retries and startup recovery settle the input at most once.
   */
  export function recoverStrandedDirectInput(input: {
    sessionID: string
    directory: string
    messageID: string
    expectedAuthority: SessionPromptOwner.Authority
  }): boolean {
    const { sessionID, directory, messageID, expectedAuthority } = input
    if (SessionInbox.isSessionArchived(sessionID)) return false
    if (SessionPromptState.hasOwnedPromptInAnyDirectory(sessionID) || SessionPromptOwner.livePeer(sessionID)) {
      return false
    }
    if (hasUndecidedStandalonePermissionWait({ sessionID }) || hasUndecidedStandaloneQuestionWait({ sessionID })) {
      return false
    }
    if (hasLocalTurnForInput(sessionID, directory, messageID)) return true
    if (currentDrain(sessionID)) return true

    const reservation = RuntimeExecutionSettlement.reserve(
      "session_wake_loop",
      `session-direct-stranded:${sessionID}:${messageID}`,
    )
    const cancellationBridge = SessionPromptState.bindWakeCancellation({
      reservation,
      sessionID,
      directory,
      surface: "session-direct-stranded-recovery",
    })
    const superseded = new Error(`Direct input ${messageID} recovery superseded before takeover`)

    const run = async () => {
      try {
        await runWithInitializedIndependentProject({
          directory,
          signal: reservation.signal,
          fn: async () => {
            await SessionPrompt.withPromptOwnerCapture(
              sessionID,
              (owner, started) => {
                if (started) cancellationBridge.captureOwner(owner)
              },
              () => SessionPrompt.loop({ sessionID, reply_to_message_id: messageID }),
              (db) => {
                reservation.signal.throwIfAborted()
                const current = SessionPromptOwner.currentInTransaction(db, sessionID)
                if (!SessionPromptOwner.sameAuthority(current, expectedAuthority)) throw superseded
                if (SessionInbox.isSessionArchived(sessionID)) throw superseded
                if (!isStrandedDirectInputInTransaction(db, sessionID, messageID)) throw superseded
              },
            )
          },
        })
      } catch (error) {
        if (error === superseded) return
        if (isExecutionCancellationError(error) || isExecutionCancellationError(reservation.signal.reason)) {
          log.info("stranded direct input recovery cancelled", { sessionID, messageID })
          return
        }
        log.error("stranded direct input recovery failed", {
          sessionID,
          messageID,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const done = Promise.resolve()
      .then(() => {
        if (!reservation.signal.aborted) return run()
      })
      .finally(cancellationBridge.finish)
    trackTurn(sessionID, {
      kind: "user_turn",
      directory,
      messageID,
      reservation,
      done,
    })
    return true
  }

  export function enqueueAndWake(
    input: SessionInbox.EnqueueInput & {
      directory: string
      wakeup?: boolean
      admitNew?: SessionInbox.NewItemAdmission
    },
  ): {
    item: SessionInbox.Entry
    view: SessionInbox.View
    deduplicated: boolean
    position: number
  } {
    const { directory, wakeup = true, admitNew, ...submission } = input
    const result = SessionInbox.enqueue(submission, { wakeup, admitNew })

    if (!wakeup) return result
    if (result.deduplicated) {
      // A replay can recover an interrupted ownerless transfer, a wake
      // stranded on a dead process owner, or an already-admitted input whose
      // owner died before persisting its first assistant reply. It cannot
      // manufacture a new wake or reopen a Stop that already retired it.
      SessionInbox.afterCommit(() => {
        const outstanding = SessionPromptOwner.transferDeadOwnerWake(input.sessionID)
        if (outstanding) {
          wakeReleased(input.sessionID, directory, outstanding)
          return
        }
        recoverStrandedAdmittedInput({ sessionID: input.sessionID, directory })
      })
      return result
    }

    SessionInbox.recoverDeadOwnerClaim(input.sessionID)
    wakeAfterCommit(input.sessionID, directory, "enqueue", result.view.revision)
    return result
  }

  /** Resume draining a parked inbox (after Stop or crash recovery). */
  export function resumeParked(input: { sessionID: string; directory: string }): {
    resumed: boolean
    view: SessionInbox.View
  } {
    SessionInbox.recoverDeadOwnerClaim(input.sessionID)
    const result = SessionInbox.requestResume(input.sessionID)
    if (result.resumed) {
      wakeAfterCommit(input.sessionID, input.directory, "resume", result.view.revision)
      return result
    }
    if (recoverStrandedAdmittedInput({ sessionID: input.sessionID, directory: input.directory })) {
      return { resumed: true, view: result.view }
    }
    return result
  }

  /** Resume a parked queue with the selected input first. Active turns require explicit steering. */
  export function sendNow(input: { sessionID: string; directory: string; itemID: string }): {
    mode: "resumed"
    view: SessionInbox.View
  } {
    SessionInbox.recoverDeadOwnerClaim(input.sessionID)
    const { view } = SessionInbox.move({ sessionID: input.sessionID, itemID: input.itemID, kind: "send_now" })
    wakeAfterCommit(input.sessionID, input.directory, "resume", view.revision)
    return { mode: "resumed", view }
  }

  /**
   * Stop an active Session turn while preserving and parking queued inbox work
   * by default (explicit `clearInbox: true` discards queued items; explicit
   * `stopBackground: true` also stops session-owned detached background commands
   * and persistent shells).
   */
  export async function abortSession(input: {
    session: Pick<Session.Info, "id" | "directory">
    origin: ExecutionCancellationOrigin
    clearInbox?: boolean
    stopBackground?: boolean
    expectedInputMessageID?: string
  }): Promise<{ aborted: boolean; interrupted: boolean; view: SessionInbox.View }> {
    // Freeze this stop's scope before cancellation can synchronously accept another turn.
    const { session, expectedInputMessageID: expected } = input
    const starting = [...(turns.get(session.id) ?? [])].filter(turn =>
      turn.directory === session.directory && (expected === undefined || (turn.kind === "preparing" && turn.messageID === expected)))
    if (expected !== undefined && !SessionPromptState.ownsExecutingInput(session.id, session.directory, expected)) {
      for (const turn of starting) {
        if (turn.kind === "preparing") turn.cancel(new ExecutionCancellationError({
          source: "dispatch_preparation", sessionID: session.id, message: input.origin.reason, origin: input.origin,
        }))
      }
      return { aborted: starting.length > 0, interrupted: starting.length > 0, view: SessionInbox.view(session.id) }
    }
    const running = starting.filter(turn => turn.kind !== "preparing")
    for (const turn of running) turn.retryThrough = undefined
    const generation = SessionPromptState.localOwnerGeneration(input.session.id, input.session.directory)
    if (!generation) SessionPromptOwner.stopHandoff(input.session.id)
    if (generation && SessionPromptState.promptPhase(input.session.id, input.session.directory) === "closing") {
      // A repeated stop can join a retained cancellation receipt without aborting again.
      SessionPromptOwner.beginInboxClose(input.session.id, generation, "stop")
    }
    if (expected === undefined && input.clearInbox === true) {
      SessionInbox.clear({
        sessionID: input.session.id,
        reason: "abort_clear_inbox",
        interruptGeneration: generation,
      })
    }
    const cancellation = cancelSessionPromptInScope({
      session: input.session,
      origin: expected === undefined ? input.origin : { ...input.origin, messageID: expected },
      settleBeforeReuse: true,
    })
    if (starting.length) {
      const reason = new ExecutionCancellationError({
        source: "session_prompt", sessionID: input.session.id, message: input.origin.reason, origin: input.origin,
      })
      for (const turn of starting) {
        if (turn.kind === "preparing") turn.cancel(reason)
        else if (!cancellation) turn.reservation.cancel(reason)
      }
    }
    await awaitSessionPromptFinishedInScope({
      session: input.session,
      handle: "session.abort",
    })
    if (!cancellation) await Promise.all(running.map((turn) => turn.done))
    if (input.stopBackground === true) {
      await Promise.all([
        BackgroundProcessRegistry.disposeSession(input.session.id, input.session.directory),
        PersistentShellRegistry.disposeSession(input.session.id, "session aborted", input.session.directory),
        SubagentRuntime.cancelRunningManagedRunsForParent({
          parentSessionID: input.session.id,
          reason: input.origin.reason,
          cancellation: input.origin,
        }),
      ])
    }
    SessionInbox.recoverDeadOwnerClaim(input.session.id)
    const view = SessionInbox.publishCurrentView(input.session.id, { ifChanged: true })
    return { aborted: true, interrupted: starting.length > 0 || Boolean(cancellation), view }
  }

  export async function waitForDrainForTest(sessionID: string): Promise<void> {
    for (let turn = currentDrain(sessionID); turn; turn = currentDrain(sessionID)) await turn.done
  }
}
