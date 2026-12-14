import { cancelSessionPromptInScope, awaitSessionPromptFinishedInScope } from "@/engine/cancellation-scope"
import { currentMissionExecutionClosure } from "@/mission/execution-closure"
import { runWithInitializedIndependentProject } from "@/project/independent-project-owner"
import { RuntimeExecutionSettlement, type RuntimeExecutionReservation } from "@/runtime/execution-settlement"
import { Log } from "@/util/log"
import { Session } from "./index"
import { SessionInbox } from "./inbox"
import { MessageStore } from "./message-store"
import { SessionPrompt } from "./prompt"
import {
  createExecutionCancellationOrigin,
  isExecutionCancellationError,
  type ExecutionCancellationOrigin,
} from "./prompt/cancellation"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionPromptState } from "./prompt/state"
import { SessionStatus } from "./status"

const log = Log.create({ service: "session.inbox" })

export namespace SessionInboxRunner {
  const activeDrains = new Map<string, Promise<void>>()

  export function isDraining(sessionID: string) {
    if (activeDrains.has(sessionID)) return true
    if (SessionPromptState.hasOwnedPromptInAnyDirectory(sessionID)) return false
    // A peer may have accepted the wake but not yet created an assistant row.
    const peer = SessionPromptOwner.current(sessionID)
    return Boolean(peer?.inbox_wake_seq && SessionPromptOwner.observation(peer) !== "dead_or_reused")
  }

  /**
   * Shared bridge connecting a `RuntimeExecutionSettlement` reservation to
   * `SessionPrompt.cancelOwned` once the prompt owner signal is captured.
   */
  export function bindSettledPromptCancellation(input: {
    reservation: RuntimeExecutionReservation
    sessionID: string
    directory: string
    surface: string
  }): { captureOwner(owner: AbortSignal): void } {
    let promptOwner: AbortSignal | undefined
    input.reservation.onCancel((reason) => {
      if (!promptOwner) return
      try {
        SessionPrompt.cancelOwned(input.sessionID, input.directory, promptOwner, {
          origin: isExecutionCancellationError(reason)
            ? reason.origin
            : createExecutionCancellationOrigin({
                actor: "runtime",
                source: "process.shutdown",
                surface: input.surface,
                reason: reason instanceof Error ? reason.message : String(reason),
                targetSessionID: input.sessionID,
              }),
        })
      } catch (error) {
        log.warn(`${input.surface} cancellation failed`, {
          sessionID: input.sessionID,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    })
    return {
      captureOwner(owner) {
        promptOwner = owner
      },
    }
  }

  /**
   * Launch a detached, settlement-tracked SessionLoop to drain durable
   * SessionInbox work under an independent initialized Project owner.
   */
  export function scheduleDrain(sessionID: string, directory: string): void {
    if (activeDrains.has(sessionID)) {
      // The prompt may already be released while its project is still unwinding.
      SessionInbox.latchPostCancelWake(sessionID)
      return
    }
    const reservation = RuntimeExecutionSettlement.reserve("session_wake_loop", `session-inbox-drain:${sessionID}`)
    const cancellationBridge = bindSettledPromptCancellation({
      reservation,
      sessionID,
      directory,
      surface: "session-inbox-drain",
    })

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
              await SessionPrompt.withPromptOwnerCapture(
                sessionID,
                (owner) => {
                  cancellationBridge.captureOwner(owner)
                  // Submissions before the first owner arrived belong to this run.
                  SessionInbox.clearPostCancelWakeLatch(sessionID)
                },
                () =>
                  SessionPrompt.loop({
                    sessionID,
                    resume_existing: false,
                    resume_mission_from: resumeFrom,
                  }),
              )
              if (!SessionInbox.hasPending(sessionID) && !MessageStore.hasPendingInput(sessionID)) break
            }
          },
        })
      } catch (error) {
        if (isExecutionCancellationError(error) || isExecutionCancellationError(reservation.signal.reason)) {
          log.info("session inbox drain cancelled", { sessionID })
          return
        }
        log.error("session inbox drain failed", {
          sessionID,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const run = Promise.resolve().then(async () => {
      try {
        do {
          await drain()
        } while (
          !reservation.signal.aborted &&
          !SessionPromptState.hasOwnedPrompt(sessionID, directory) &&
          SessionInbox.consumePostCancelWakeLatch(sessionID)
        )
      } finally {
        // Do not yield between the last wake check and retiring this driver.
        if (activeDrains.get(sessionID) === run) {
          activeDrains.delete(sessionID)
          SessionInbox.notifyWake(sessionID)
        }
      }
    })

    activeDrains.set(sessionID, run)
    reservation.settleWith(run)
  }

  function wakeAfterCommit(sessionID: string, directory: string, action: "enqueue" | "resume") {
    SessionInbox.afterCommit(() => {
      const phase = SessionPromptState.promptPhase(sessionID, directory)
      if (phase === "closing") {
        // A closing owner cannot consume a standby notification. Replay on release.
        SessionInbox.latchPostCancelWake(sessionID)
      } else if (phase === "absent") {
        const peer = SessionPromptOwner.observeCurrent(sessionID)
        if (!peer || peer.observation === "dead_or_reused") scheduleDrain(sessionID, directory)
      } else {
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
   * input is routed to `next_turn` and latched for post-cancel replay.
   */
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
    const deferWake = wakeup && SessionPromptState.promptPhase(input.sessionID, directory) === "closing"
    const result = SessionInbox.enqueue(submission, { wakeup, deferSteer: deferWake, admitNew })

    // A transport replay acknowledges the original submission. A later Stop
    // still owns the queue, including while its prompt is being released.
    if (!wakeup || result.deduplicated) return result

    if (!deferWake) SessionInbox.recoverDeadOwnerClaim(input.sessionID)
    wakeAfterCommit(input.sessionID, directory, "enqueue")
    return result
  }

  /** Resume draining a parked inbox (after Stop or crash recovery). */
  export function resumeParked(input: { sessionID: string; directory: string }): {
    resumed: boolean
    view: SessionInbox.View
  } {
    SessionInbox.recoverDeadOwnerClaim(input.sessionID)
    const result = SessionInbox.requestResume(input.sessionID)
    if (result.resumed) wakeAfterCommit(input.sessionID, input.directory, "resume")
    else SessionInbox.afterCommit(() => SessionInbox.clearPostCancelWakeLatch(input.sessionID))
    return result
  }

  /**
   * Dispatch a specific queued item immediately:
   * - If the Session is running, promotes it to `next_step` steering.
   * - If the Session is idle/parked, moves it to the head of `next_turn` and resumes draining.
   */
  export function sendNow(input: { sessionID: string; directory: string; itemID: string }): {
    mode: "steered" | "resumed"
    view: SessionInbox.View
  } {
    SessionInbox.recoverDeadOwnerClaim(input.sessionID)
    const active = SessionInbox.isSessionActive(input.sessionID)
    if (active) {
      const { view } = SessionInbox.promoteToSteer({
        sessionID: input.sessionID,
        itemID: input.itemID,
        requireRunning: true,
      })
      return { mode: "steered", view }
    }
    SessionInbox.move({ sessionID: input.sessionID, itemID: input.itemID, forResume: true })
    const { view } = resumeParked({ sessionID: input.sessionID, directory: input.directory })
    return { mode: "resumed", view }
  }

  /**
   * Stop an active Session turn while preserving and parking queued inbox work
   * by default (explicit `clearInbox: true` discards queued items).
   */
  export async function abortSession(input: {
    session: Pick<Session.Info, "id" | "directory">
    origin: ExecutionCancellationOrigin
    clearInbox?: boolean
  }): Promise<{ aborted: true; view: SessionInbox.View }> {
    if (input.clearInbox === true) {
      SessionInbox.clearPostCancelWakeLatch(input.session.id)
      SessionInbox.clear({
        sessionID: input.session.id,
        reason: "abort_clear_inbox",
        interruptGeneration: SessionPromptState.localOwnerGeneration(input.session.id, input.session.directory),
      })
    }
    cancelSessionPromptInScope({
      session: input.session,
      origin: input.origin,
      settleBeforeReuse: true,
    })
    await awaitSessionPromptFinishedInScope({
      session: input.session,
      handle: "session.abort",
    })
    SessionInbox.recoverDeadOwnerClaim(input.session.id)
    const view = SessionInbox.publishCurrentView(input.session.id)
    return { aborted: true, view }
  }

  export async function waitForDrainForTest(sessionID: string): Promise<void> {
    await activeDrains.get(sessionID)
  }
}

SessionInbox.registerPostCancelWakeHandler((sessionID, directory) => {
  SessionInboxRunner.scheduleDrain(sessionID, directory)
})
