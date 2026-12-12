import { cancelSessionPromptInScope, awaitSessionPromptFinishedInScope } from "@/engine/cancellation-scope"
import { runWithInitializedIndependentProject } from "@/project/independent-project-owner"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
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
import { SessionPromptState } from "./prompt/state"

const log = Log.create({ service: "session.inbox" })

export namespace SessionInboxRunner {
  const activeDrains = new Map<string, Promise<void>>()

  /**
   * Launch a detached, settlement-tracked SessionLoop to drain durable
   * SessionInbox work under an independent initialized Project owner.
   */
  export function scheduleDrain(sessionID: string, directory: string): void {
    if (activeDrains.has(sessionID)) return
    const reservation = RuntimeExecutionSettlement.reserve("session_wake_loop", `session-inbox-drain:${sessionID}`)
    let promptOwner: AbortSignal | undefined
    reservation.onCancel((reason) => {
      if (!promptOwner) return
      try {
        SessionPrompt.cancelOwned(sessionID, directory, promptOwner, {
          origin: isExecutionCancellationError(reason)
            ? reason.origin
            : createExecutionCancellationOrigin({
                actor: "runtime",
                source: "process.shutdown",
                surface: "session-inbox-drain",
                reason: reason instanceof Error ? reason.message : String(reason),
                targetSessionID: sessionID,
              }),
        })
      } catch (error) {
        log.warn("session inbox drain cancellation failed", { sessionID, error })
      }
    })

    const run = Promise.resolve()
      .then(async () => {
        await runWithInitializedIndependentProject({
          directory,
          signal: reservation.signal,
          fn: async () => {
            while (!reservation.signal.aborted) {
              await SessionPrompt.withPromptOwnerCapture(
                sessionID,
                (owner) => {
                  promptOwner = owner
                },
                () =>
                  SessionPrompt.loop({
                    sessionID,
                    resume_existing: false,
                  }),
              )
              if (!SessionInbox.hasPending(sessionID) && !MessageStore.hasPendingInput(sessionID)) break
            }
          },
        })
      })
      .catch((error) => {
        if (isExecutionCancellationError(error) || isExecutionCancellationError(reservation.signal.reason)) {
          log.info("session inbox drain cancelled", { sessionID })
          return
        }
        log.error("session inbox drain failed", {
          sessionID,
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        if (activeDrains.get(sessionID) === run) activeDrains.delete(sessionID)
      })

    activeDrains.set(sessionID, run)
    reservation.settleWith(run)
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
    },
  ): {
    item: SessionInbox.Entry
    view: SessionInbox.View
    deduplicated: boolean
    position: number
  } {
    const wakeup = input.wakeup !== false
    const ownerSignal = SessionPromptState.promptOwner(input.sessionID)
    const terminating = SessionPromptState.TestHooks.isPromptTerminating(input.sessionID, input.directory)
    const wakingAfterAbort = wakeup && (ownerSignal?.aborted === true || terminating)
    const resolvedLane: SessionInbox.Lane = wakingAfterAbort ? "next_turn" : (input.lane ?? "next_turn")

    const result = SessionInbox.enqueue({
      sessionID: input.sessionID,
      requestID: input.requestID,
      lane: resolvedLane,
      sourceKind: input.sourceKind,
      author: input.author,
      agent: input.agent,
      model: input.model,
      parts: input.parts,
      metadata: input.metadata,
    })

    // A transport replay acknowledges the original submission. A later Stop
    // still owns the queue, including while its prompt is being released.
    if (!wakeup || result.deduplicated) return result

    if (wakingAfterAbort) {
      SessionInbox.latchPostCancelWake(input.sessionID)
      return result
    }

    SessionInbox.recoverDeadOwnerClaim(input.sessionID)
    const active = SessionInbox.isSessionActive(input.sessionID)
    const localOwner = SessionPromptState.hasOwnedPrompt(input.sessionID, input.directory)
    if (!active && !localOwner) {
      scheduleDrain(input.sessionID, input.directory)
    }
    return result
  }

  /** Resume draining a parked inbox (after Stop or crash recovery). */
  export function resumeParked(input: { sessionID: string; directory: string }): {
    resumed: boolean
    view: SessionInbox.View
  } {
    SessionInbox.recoverDeadOwnerClaim(input.sessionID)
    SessionInbox.clearPostCancelWakeLatch(input.sessionID)
    if (!SessionInbox.hasPending(input.sessionID)) {
      return { resumed: false, view: SessionInbox.view(input.sessionID) }
    }
    const active = SessionInbox.isSessionActive(input.sessionID)
    const localOwner = SessionPromptState.hasOwnedPrompt(input.sessionID, input.directory)
    if (!active && !localOwner) {
      scheduleDrain(input.sessionID, input.directory)
    } else {
      SessionInbox.notifyWake(input.sessionID)
    }
    return { resumed: true, view: SessionInbox.view(input.sessionID, { activeExecution: true }) }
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
    const current = SessionInbox.state(input.sessionID)
    const inNextTurn = current.nextTurn.some((entry) => entry.id === input.itemID)
    const inNextStep = current.nextStep.some((entry) => entry.id === input.itemID)
    if (!inNextTurn && !inNextStep) {
      throw new SessionInbox.ItemNotPendingError({
        sessionID: input.sessionID,
        itemID: input.itemID,
        message: `Inbox item ${input.itemID} is no longer pending`,
      })
    }
    if (inNextTurn) {
      SessionInbox.move({ sessionID: input.sessionID, itemID: input.itemID, toIndex: 0 })
    }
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
      SessionInbox.clear({ sessionID: input.session.id, reason: "abort_clear_inbox" })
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
    const view = SessionInbox.publishCurrentView(input.session.id, { activeExecution: false })
    return { aborted: true, view }
  }

  export async function waitForDrainForTest(sessionID: string): Promise<void> {
    await activeDrains.get(sessionID)
  }
}

SessionInbox.registerPostCancelWakeHandler((sessionID, directory) => {
  SessionInboxRunner.scheduleDrain(sessionID, directory)
})
