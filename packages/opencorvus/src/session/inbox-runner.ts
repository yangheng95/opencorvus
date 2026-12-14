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
  ExecutionCancellationError,
  isExecutionCancellationError,
  type ExecutionCancellationOrigin,
} from "./prompt/cancellation"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionPromptState } from "./prompt/state"
import { SessionStatus } from "./status"

const log = Log.create({ service: "session.inbox" })

export namespace SessionInboxRunner {
  interface BackgroundTurn {
    kind: "inbox" | "user_turn"
    directory: string
    reservation: RuntimeExecutionReservation
    done: Promise<unknown>
    retryThrough?: number
  }

  const turns = new Map<string, Set<BackgroundTurn>>()

  export function trackTurn(sessionID: string, turn: BackgroundTurn) {
    const current = turns.get(sessionID) ?? new Set<BackgroundTurn>()
    current.add(turn)
    turns.set(sessionID, current)
    turn.done = turn.done.finally(() => {
      current.delete(turn)
      if (!current.size) turns.delete(sessionID)
      if (turn.retryThrough && !turn.reservation.signal.aborted) {
        wakeReleased(sessionID, turn.directory, turn.retryThrough)
      }
      SessionInbox.notifyWake(sessionID)
    })
    turn.reservation.settleWith(turn.done)
    if (turn.kind === "user_turn") SessionInbox.notifyWake(sessionID)
  }

  function currentDrain(sessionID: string) {
    return [...(turns.get(sessionID) ?? [])].find((turn) => turn.kind === "inbox" && !turn.reservation.signal.aborted)
  }

  export function isDraining(sessionID: string) {
    if (turns.has(sessionID)) return true
    if (SessionPromptState.hasOwnedPromptInAnyDirectory(sessionID)) return false
    // A peer may have accepted the wake but not yet created an assistant row.
    return Boolean(SessionPromptOwner.livePeer(sessionID)?.inbox_wake_seq)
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
  export function wakeReleased(sessionID: string, directory: string, through: number): boolean {
    if (SessionPromptState.hasOwnedPromptInAnyDirectory(sessionID) || SessionPromptOwner.livePeer(sessionID)) return false
    if (!SessionInbox.hasPendingThrough(sessionID, through)) return false
    const previous = currentDrain(sessionID)
    if (previous) {
      // The previous project may still be unwinding after releasing its prompt.
      previous.retryThrough = Math.max(previous.retryThrough ?? 0, through)
      return true
    }
    const reservation = RuntimeExecutionSettlement.reserve("session_wake_loop", `session-inbox-drain:${sessionID}`)
    const cancellationBridge = bindSettledPromptCancellation({
      reservation,
      sessionID,
      directory,
      surface: "session-inbox-drain",
    })

    const withdrawn = new Error("Inbox wake withdrawn before acquisition")
    const inboxWake = () => {
      // Preparation and waiting for a closing owner may span edits, removals
      // or a later explicit resume. Only an outstanding request can start work.
      const revision = Math.max(through, turn.retryThrough ?? 0)
      if (revision && !SessionInbox.hasPendingThrough(sessionID, revision)) throw withdrawn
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
                (owner) => {
                  cancellationBridge.captureOwner(owner)
                  // Submissions before the first owner arrived belong to this run.
                  through = 0
                  turn.retryThrough = undefined
                },
                () => SessionPrompt.drainInbox(sessionID, inboxWake, resumeFrom),
                () => reservation.signal.throwIfAborted(),
              )
              if (result === "handed_off") return
              if (!SessionInbox.hasPending(sessionID) && !MessageStore.hasPendingInput(sessionID)) break
            }
          },
        })
      } catch (error) {
        if (error === withdrawn) return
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

    const done = Promise.resolve().then(() => {
      if (!reservation.signal.aborted) return drain()
    })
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

    // A transport replay acknowledges the original submission. A later Stop
    // still owns the queue, including while its prompt is being released.
    if (!wakeup || result.deduplicated) return result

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
    if (result.resumed) wakeAfterCommit(input.sessionID, input.directory, "resume", result.view.revision)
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
    // Freeze this stop's scope before cancellation can synchronously accept another turn.
    const starting = [...(turns.get(input.session.id) ?? [])].filter((turn) => turn.directory === input.session.directory)
    for (const turn of starting) turn.retryThrough = undefined
    const generation = SessionPromptState.localOwnerGeneration(input.session.id, input.session.directory)
    if (generation && SessionPromptState.promptPhase(input.session.id, input.session.directory) === "closing") {
      // A repeated stop can join a retained cancellation receipt without aborting again.
      SessionPromptOwner.beginInboxClose(input.session.id, generation)
    }
    if (input.clearInbox === true) {
      SessionInbox.clear({
        sessionID: input.session.id,
        reason: "abort_clear_inbox",
        interruptGeneration: generation,
      })
    }
    const cancellation = cancelSessionPromptInScope({
      session: input.session,
      origin: input.origin,
      settleBeforeReuse: true,
    })
    if (!cancellation && starting.length) {
      const reason = new ExecutionCancellationError({
        source: "session_prompt", sessionID: input.session.id, message: input.origin.reason, origin: input.origin,
      })
      for (const turn of starting) turn.reservation.cancel(reason)
    }
    await awaitSessionPromptFinishedInScope({
      session: input.session,
      handle: "session.abort",
    })
    if (!cancellation) await Promise.all(starting.map((turn) => turn.done))
    SessionInbox.recoverDeadOwnerClaim(input.session.id)
    const view = SessionInbox.publishCurrentView(input.session.id)
    return { aborted: true, view }
  }

  export async function waitForDrainForTest(sessionID: string): Promise<void> {
    for (let turn = currentDrain(sessionID); turn; turn = currentDrain(sessionID)) await turn.done
  }
}
