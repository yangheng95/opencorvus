import { t } from "../utils/i18n"
import { boardStore, activeTaskID, loadBoard } from "../store/board"
import {
  cancelConversationReplay,
  conversationSourceDirectory,
  hydrateTaskConversation,
  mergeLatestConversationTail,
} from "./conversation"
import { resetSelectedLiveCursor } from "./selected-stream-cursor"
import {
  recordConversationRecoveryAborted,
  recordConversationRecoveryFailed,
  recordConversationRecoveryStarted,
  recordConversationRecoverySucceeded,
} from "./refresh-diagnostics"
import { formatErrorDetails } from "./diagnostics"
import { AppLog } from "../utils/log"
import type { SseConnectionStatus } from "../store/messages"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"

let recoveryGeneration = 0
let recoveryAbort: AbortController | null = null
let rewindClearTaskID = ""
let rewindClearPromise: { promise: Promise<number>; authority: ApiAuthority; selectionEpoch: number } | null = null

export function retireSelectedTaskRecovery(): void {
  recoveryGeneration += 1
  recoveryAbort?.abort(new DOMException("Selected task projection retired", "AbortError"))
  recoveryAbort = null
  rewindClearPromise = null
  rewindClearTaskID = ""
}

export interface SelectedTaskRecoveryOptions {
  authority?: ApiAuthority
  requireFreshBoard?: boolean
}

export type RestartSelectedTaskStream = (
  source: { kind: "task"; id: string },
  after: number,
  options: {
    authority?: ApiAuthority
    replayLive?: boolean
    directory: string
    connectionStatus?: Extract<SseConnectionStatus, "connecting" | "reconnecting">
  },
) => void

export interface SelectedTaskRecoveryScheduler {
  recoverConversation(reason: string, taskID: string, options?: SelectedTaskRecoveryOptions): Promise<number>
  recoverAfterRewindClear(reason: string, taskID: string): Promise<number>
}

export function createSelectedTaskRecoveryScheduler(
  restartStream: RestartSelectedTaskStream,
): SelectedTaskRecoveryScheduler {
  return {
    recoverConversation: (reason, taskID, options) =>
      recoverSelectedTaskConversation(reason, taskID, restartStream, options),
    recoverAfterRewindClear: (reason, taskID) => recoverSelectedTaskAfterRewindClear(reason, taskID, restartStream),
  }
}

function abortError(message: string): DOMException {
  return new DOMException(message, "AbortError")
}

function assertCurrentRecovery(taskID: string, generation: number, signal: AbortSignal, authority: ApiAuthority, selectionEpoch: number): void {
  assertApiAuthorityCurrent(authority)
  if (selectionEpoch !== boardStore.selectEpoch) throw abortError("Selected task recovery selection changed")
  if (signal.aborted) throw signal.reason ?? abortError("Selected task recovery aborted")
  if (generation !== recoveryGeneration) throw abortError("Selected task recovery superseded")
  if (activeTaskID() !== taskID) throw abortError("Selected task recovery task changed")
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error || "")
}

function isAbortLike(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
}

function reportRecoveryFailure(input: { channel: string; reason: string; taskID: string; error: unknown }): void {
  const title =
    input.channel === "rewind-clear" ? t("stream.rewind_failure") : t("stream.recovery_failure")
  AppLog.error("conversation", `${input.channel} recovery failed for ${input.taskID}`, {
    taskID: input.taskID,
    reason: input.reason,
    error: formatErrorDetails(input.error),
    diagnosticID: `conversation:${input.channel}-recovery-failed:${input.taskID}`,
    diagnosticTitle: title,
    diagnosticMessage: t("stream.recovery_task", { id: input.taskID }),
    diagnosticDetails: formatErrorDetails(input.error),
  })
}

function resumeSequence(): number {
  return Math.max(0, Math.floor(Number(boardStore.taskSequence) || 0))
}

function cannotReplayWithoutFullRefresh(reason: string): boolean {
  const normalized = reason.trim().toLowerCase()
  return (
    normalized === "task.replay_expired" ||
    (normalized.includes("replay expired") && !isLiveReplayExpiredReason(reason))
  )
}

function isLiveReplayExpiredReason(reason: string): boolean {
  const normalized = reason.trim().toLowerCase()
  return normalized === "task.live_replay_expired" || normalized.includes("live replay expired")
}

export async function recoverSelectedTaskConversation(
  reason: string,
  requestedTaskID: string,
  restartStream: RestartSelectedTaskStream,
  options: SelectedTaskRecoveryOptions = {},
): Promise<number> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const selectionEpoch = boardStore.selectEpoch
  const taskID = String(requestedTaskID || "")
  if (!taskID) throw new Error(`selected-task recovery requires a taskID: ${reason}`)
  if (activeTaskID() !== taskID) {
    throw abortError("Selected task recovery task changed")
  }
  if (rewindClearPromise && rewindClearPromise.selectionEpoch === selectionEpoch && isApiAuthorityCurrent(rewindClearPromise.authority) && rewindClearTaskID === taskID) {
    return rewindClearPromise.promise
  }

  recoveryAbort?.abort(abortError("Selected task recovery superseded"))
  const controller = new AbortController()
  recoveryAbort = controller
  const generation = ++recoveryGeneration
  const startedAt = Date.now()

  recordConversationRecoveryStarted({
    channel: "selected-task-recovery",
    reason,
    taskID,
    source: "selected-task-recovery",
  })

  try {
    assertCurrentRecovery(taskID, generation, controller.signal, authority, selectionEpoch)
    if (cannotReplayWithoutFullRefresh(reason)) {
      throw new Error(`Selected task recovery refused full conversation refresh after load: ${reason}`)
    }
    const replayLive = !isLiveReplayExpiredReason(reason)
    const directory = conversationSourceDirectory({ kind: "task", id: taskID })
    if (!replayLive) resetSelectedLiveCursor()
    // Same-task restarts retain the committed timeline and its page reader.
    if (replayLive) cancelConversationReplay()
    if (options.requireFreshBoard === true) {
      await loadBoard({ requireFresh: true, authority })
      assertCurrentRecovery(taskID, generation, controller.signal, authority, selectionEpoch)
    }
    if (!replayLive) {
      await mergeLatestConversationTail(taskID, { directory, signal: controller.signal, authority })
      assertCurrentRecovery(taskID, generation, controller.signal, authority, selectionEpoch)
    }
    const sequence = resumeSequence()
    restartStream({ kind: "task", id: taskID }, sequence, {
      authority,
      replayLive,
      directory,
      connectionStatus: replayLive ? "reconnecting" : "connecting",
    })
    recordConversationRecoverySucceeded({
      channel: "selected-task-recovery",
      reason,
      taskID,
      source: "selected-task-recovery",
      durationMs: Date.now() - startedAt,
      resumeSequence: sequence,
    })
    return sequence
  } catch (error) {
    if (!isApiAuthorityCurrent(authority)) throw error
    const input = {
      channel: "selected-task-recovery",
      reason,
      taskID,
      source: "selected-task-recovery",
      durationMs: Date.now() - startedAt,
      error: errorMessage(error),
    }
    if (isAbortLike(error)) {
      recordConversationRecoveryAborted(input)
    } else {
      recordConversationRecoveryFailed(input)
      reportRecoveryFailure({ channel: "selected-task", reason, taskID, error })
    }
    throw error
  } finally {
    if (recoveryAbort === controller) recoveryAbort = null
  }
}

export async function recoverSelectedTaskAfterRewindClear(
  reason: string,
  requestedTaskID: string,
  restartStream: RestartSelectedTaskStream,
  authority = captureApiAuthority(),
): Promise<number> {
  assertApiAuthorityCurrent(authority)
  const selectionEpoch = boardStore.selectEpoch
  const taskID = String(requestedTaskID || "")
  if (!taskID) throw new Error(`rewind clear recovery requires a taskID: ${reason}`)
  if (activeTaskID() !== taskID) {
    throw abortError("Rewind clear recovery task changed")
  }
  if (rewindClearPromise && rewindClearPromise.selectionEpoch === selectionEpoch && isApiAuthorityCurrent(rewindClearPromise.authority) && rewindClearTaskID === taskID) {
    return rewindClearPromise.promise
  }

  recoveryAbort?.abort(abortError("Selected task recovery superseded"))
  const controller = new AbortController()
  recoveryAbort = controller
  const generation = ++recoveryGeneration
  const startedAt = Date.now()
  rewindClearTaskID = taskID

  recordConversationRecoveryStarted({
    channel: "rewind-clear",
    reason,
    taskID,
    source: "selected-task-recovery",
  })

  let run: Promise<number>
  run = (async () => {
    try {
      assertCurrentRecovery(taskID, generation, controller.signal, authority, selectionEpoch)
      resetSelectedLiveCursor()
      const directory = conversationSourceDirectory({ kind: "task", id: taskID })
      await hydrateTaskConversation(taskID, {
        authority,
        signal: controller.signal,
        scrollIntent: "bottom",
        resetCause: "task-rewind-clear",
        directory,
      })
      assertCurrentRecovery(taskID, generation, controller.signal, authority, selectionEpoch)
      const sequence = resumeSequence()
      restartStream({ kind: "task", id: taskID }, sequence, { directory, connectionStatus: "connecting", authority })
      recordConversationRecoverySucceeded({
        channel: "rewind-clear",
        reason,
        taskID,
        source: "selected-task-recovery",
        durationMs: Date.now() - startedAt,
        resumeSequence: sequence,
      })
      return sequence
    } catch (error) {
      if (!isApiAuthorityCurrent(authority)) throw error
      const input = {
        channel: "rewind-clear",
        reason,
        taskID,
        source: "selected-task-recovery",
        durationMs: Date.now() - startedAt,
        error: errorMessage(error),
      }
      if (isAbortLike(error)) {
        recordConversationRecoveryAborted(input)
      } else {
        recordConversationRecoveryFailed(input)
        reportRecoveryFailure({ channel: "rewind-clear", reason, taskID, error })
      }
      throw error
    } finally {
      if (recoveryAbort === controller) recoveryAbort = null
      if (rewindClearPromise?.promise === run) {
        rewindClearPromise = null
        rewindClearTaskID = ""
      }
    }
  })()
  rewindClearPromise = { promise: run, authority, selectionEpoch }
  return run
}
