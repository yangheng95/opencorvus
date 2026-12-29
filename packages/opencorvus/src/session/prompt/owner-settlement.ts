import { lstatSync, readFileSync } from "node:fs"
import { Ownership } from "@/engine/ownership"
import { ProjectGitLock } from "@/worktree/git-lock"
import { type PromptState, sessionDirectoryIndex, directoryKey, existingStateEntryByAbort, existingStateEntryForSession, deleteDirectoryIfEmpty } from "./state-directory"
import { inboxExecution } from "@/application/execution"
import { Log } from "../../util/log"
import { recordOperatorInputStop } from "../completed-reply"
import { SessionStatus } from "../status"
import { SessionControl } from "../control"
import { ExecutionCancellationError, isOperatorSessionStop, isTaskWideCancellationReason, type ExecutionCancellationOrigin } from "./cancellation"
import {
  releaseManagedWorktreeSessionOwner
} from "@/worktree/managed-session-owner"
import { SessionPromptOwner } from "./owner"

export class SessionPromptLoopFinishedError extends Error {
  constructor(public readonly sessionID: string) {
    super(`Session ${sessionID} prompt loop finished before delivering an attached result`)
    this.name = "SessionPromptLoopFinishedError"
  }
}

export const log = Log.create({ service: "session.prompt" })

export function createFinishSignal() {
  let settle!: (error?: unknown) => void
  const finished = new Promise<void>((resolve, reject) => {
    settle = (error) => (error === undefined ? resolve() : reject(error))
  })
  void finished.catch(() => undefined)
  return { finished, finish: settle }
}

type CleanupReceipt = {
  directory: string
  owner: AbortSignal
  readonly inputMessageID?: string
  finished: Promise<void>
  outcome: "pending" | "succeeded" | "failed"
  retryCleanup?: () => Promise<void>
  settle: (error?: unknown) => void
  retryRunning?: boolean
  cleanupFailures?: number
  retryTimer?: ReturnType<typeof setTimeout>
}
export type CancellationReceipt = CleanupReceipt & {
  error: ExecutionCancellationError
  reusable: Promise<void>
  reuse(): void
  settlementRequired: boolean
}
export const cancellationReceipts = new Map<string, CancellationReceipt>()
// Successors can themselves be cancelled while an older generation is still retrying.
export const retainedCleanup = new Map<string, Map<AbortSignal, CleanupReceipt>>()
const cancellationSettledListeners = new Map<string, Set<() => void>>()

function notifyCancellationSettled(sessionID: string): void {
  const listeners = cancellationSettledListeners.get(sessionID)
  if (!listeners || listeners.size === 0) return
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {}
  }
}

export function hasPendingCancellationSettlement(sessionID: string): boolean {
  return cancellationReceipts.has(sessionID)
}

export function subscribeCancellationSettled(sessionID: string, listener: () => void): () => void {
  const listeners = cancellationSettledListeners.get(sessionID) ?? new Set<() => void>()
  listeners.add(listener)
  cancellationSettledListeners.set(sessionID, listeners)
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    const current = cancellationSettledListeners.get(sessionID)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) cancellationSettledListeners.delete(sessionID)
  }
}

/** Close this owner's admission before publishing its terminal result. */
export function beginTermination(sessionID: string, owner: AbortSignal, directory?: string): boolean {
  const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  if (!match || match.abort.signal !== owner) return false
  match.standby = undefined
  if (!match.terminating && !match.cancellation) SessionPromptOwner.beginInboxClose(sessionID, match.durableOwner.generation, "finish")
  match.terminating ??= "closing"
  return true
}

/**
 * A receipt whose only unfinished obligation is the retained physical
 * worktree-owner release. Everything else about the cancelled prompt has
 * already terminated, so the retained failure is recovery evidence and must
 * not gate new prompt admission.
 */
export function hasAdoptableRetainedCleanup(receipt: CancellationReceipt): boolean {
  return receipt.outcome !== "succeeded" && !receipt.settlementRequired && receipt.retryCleanup !== undefined
}

/**
 * Exit for the retained-cleanup quarantine, tied to the ordinary next
 * prompt start: re-attempt the release now and let the receipt settle (and
 * clear) on success, instead of refusing admission until a restart.
 */
export function adoptRetainedCleanup(sessionID: string, receipt: CleanupReceipt): void {
  log.warn("retrying retained prompt cleanup", {
    sessionID,
    directory: receipt.directory,
  })
  if (cancellationReceipts.get(sessionID) === receipt) {
    const generations = retainedCleanup.get(sessionID) ?? new Map<AbortSignal, CleanupReceipt>()
    generations.set(receipt.owner, receipt)
    retainedCleanup.set(sessionID, generations)
    cancellationReceipts.delete(sessionID)
    notifyCancellationSettled(sessionID)
  }
  if (receipt.retryTimer) {
    clearTimeout(receipt.retryTimer)
    receipt.retryTimer = undefined
  }
  startCleanupRetry(sessionID, receipt)
}

function startCleanupRetry(sessionID: string, receipt: CleanupReceipt): void {
  if (receipt.outcome !== "failed" || !receipt.retryCleanup || receipt.retryRunning || receipt.retryTimer) return
  const retry = receipt.retryCleanup
  if ((receipt.cleanupFailures ?? 0) >= 8) {
    // The exhausted attempt already reported failure to its waiters.
    // New joiners wait for the fresh attempt on this same generation.
    const settlement = createFinishSignal()
    receipt.finished = settlement.finished
    receipt.settle = settlement.finish
  }
  receipt.outcome = "pending"
  receipt.retryRunning = true
  void Promise.resolve()
    .then(retry)
    .then(
      () => {
        receipt.retryRunning = false
        receipt.outcome = "succeeded"
        receipt.retryCleanup = undefined
        const generations = retainedCleanup.get(sessionID)
        if (generations?.delete(receipt.owner) && !generations.size) retainedCleanup.delete(sessionID)
        receipt.settle()
        if (isCancellation(receipt) && !receipt.settlementRequired) {
          receipt.reuse()
          if (cancellationReceipts.get(sessionID) === receipt) {
            cancellationReceipts.delete(sessionID)
            notifyCancellationSettled(sessionID)
          }
        }
      },
      (error) => {
        receipt.retryRunning = false
        receipt.outcome = "failed"
        receipt.cleanupFailures = (receipt.cleanupFailures ?? 0) + 1
        if (receipt.cleanupFailures >= 8) {
          log.error("Worktree prompt cleanup retained for readmission", { sessionID, error: String(error) })
          receipt.settle(error)
          return
        }
        const timer = setTimeout(() => {
          if (receipt.retryTimer === timer) receipt.retryTimer = undefined
          startCleanupRetry(sessionID, receipt)
        }, 250)
        timer.unref()
        receipt.retryTimer = timer
      },
    )
}

function isCancellation(receipt: CleanupReceipt): receipt is CancellationReceipt {
  return "error" in receipt
}

export function cancellationReceipt(sessionID: string, directory?: string, owner?: AbortSignal) {
  const receipt = (owner && retainedCleanup.get(sessionID)?.get(owner)) ?? cancellationReceipts.get(sessionID)
  if (!receipt || !isCancellation(receipt)) return undefined
  if (directory !== undefined && receipt.directory !== directoryKey(directory)) return undefined
  if (owner !== undefined && receipt.owner !== owner) return undefined
  const pending = pendingReleases.get(sessionID)
  if (pending && cancellationReceipts.get(sessionID) === receipt) void retryPending(sessionID, pending).catch(() => undefined)
  else startCleanupRetry(sessionID, receipt)
  return receipt
}

export function joinCancellationSettlement(input: {
  sessionID: string
  directory: string
  owner?: AbortSignal
  settlementRequired: boolean
}) {
  const retained = input.owner && retainedCleanup.get(input.sessionID)?.get(input.owner)
  if (retained && isCancellation(retained) && retained.directory === directoryKey(input.directory)) {
    startCleanupRetry(input.sessionID, retained)
    return { status: "joined" as const, receipt: retained }
  }
  const receipt = cancellationReceipts.get(input.sessionID)
  if (!receipt) return { status: "missing" as const }
  if (receipt.directory !== directoryKey(input.directory) || (input.owner && receipt.owner !== input.owner)) {
    return { status: "mismatch" as const }
  }
  const match = existingStateEntryForSession(input.sessionID, input.directory).promptState?.[input.sessionID]
  if (match) {
    if (match.abort.signal !== receipt.owner) return { status: "mismatch" as const }
    if (input.settlementRequired) match.cancellationSettlementRequired = true
  }
  if (input.settlementRequired) receipt.settlementRequired = true
  cancellationReceipt(input.sessionID, input.directory, receipt.owner)
  return { status: "joined" as const, receipt }
}

export function clearCancellationReceipt(sessionID: string, owner: AbortSignal): void {
  const receipt = cancellationReceipts.get(sessionID)
  // A failed cleanup stays visible to later cancellation barriers until its
  // retained release succeeds — through the background retry or through
  // adoption by the next prompt start — so an explicit clear only applies
  // to receipts that already settled successfully.
  if (receipt?.owner !== owner || receipt.outcome !== "succeeded") return
  receipt.reuse()
  cancellationReceipts.delete(sessionID)
  notifyCancellationSettled(sessionID)
}

function cancelMatch(
  sessionID: string,
  match: NonNullable<PromptState[string]>,
  options: { origin: ExecutionCancellationOrigin; settlementRequired?: boolean },
): CancellationReceipt {
  log.info("cancel", { sessionID })
  const standbyWait = match.standby?.wait
  const wasIdleStandby = Boolean(match.standby && !match.terminating && !SessionStatus.isActive(sessionID))
  match.standby = undefined
  if (wasIdleStandby) match.terminating = "closing"
  if (match.cancellation) {
    const receipt = cancellationReceipts.get(sessionID)
    if (receipt?.owner === match.abort.signal) {
      if (options.settlementRequired) {
        match.cancellationSettlementRequired = true
        receipt.settlementRequired = true
      }
      startCleanupRetry(sessionID, receipt)
      return receipt
    }
    throw new Error(`Session ${sessionID} cancelled prompt owner is missing its settlement receipt`)
  }
  const error = new ExecutionCancellationError({
    source: "session_prompt",
    sessionID,
    message: options.origin.reason,
    origin: options.origin,
  })
  // The generation can bind a new input before the in-memory status is published.
  let inputMessageID: string | undefined
  if (options.settlementRequired) match.cancellationSettlementRequired = true
  const generation = match.durableOwner.generation
  // Commit the instruction before an abort listener can release the owner.
  // An operator stop (including one guarded by expectedInputMessageID once it
  // matches the active executing turn) retires pending inbox wakes so queued
  // items remain parked until explicit resume (R7-01).
  const stop = isOperatorSessionStop(error.origin, sessionID) || isTaskWideCancellationReason(error)
  const attachedSummaryControlIDs = match.callbacks
    .map((cb) => cb.summaryControlID)
    .filter((id): id is string => typeof id === "string" && id.length > 0)
  const compactionCancelMessage = error.origin.reason || error.message || "Compaction cancelled"
  SessionPromptOwner.beginInboxClose(
    sessionID,
    generation,
    stop ? "stop" : "finish",
    (db, executingID) => {
      const occurrence = SessionStatus.executionOccurrence(sessionID)
      if (
        occurrence?.owner === match.abort.signal &&
        occurrence.inputMessageID === executingID &&
        occurrence.status &&
        !SessionStatus.isExecuting(occurrence.status)
      )
        return
      inputMessageID = executingID
      recordOperatorInputStop(db, sessionID, executingID, generation, error.origin)
    },
    stop || attachedSummaryControlIDs.length > 0
      ? (db) => {
          SessionControl.cancelPendingUnleasedInTransaction(db, {
            sessionID,
            ...(attachedSummaryControlIDs.length > 0 ? { controlIDs: attachedSummaryControlIDs } : {}),
            ...(stop ? { kinds: ["manual_summarize"] as const } : {}),
            error: `CompactionCancelledError: ${compactionCancelMessage}`,
            payload: {
              error_name: "CompactionCancelledError",
              error_reason: "cancelled",
              error_message: compactionCancelMessage,
              error_data: {
                sessionID,
                message: compactionCancelMessage,
                source: error.origin.source,
                ...(error.origin.requestID ? { requestID: error.origin.requestID } : {}),
              },
            },
          })
        }
      : undefined,
  )
  const resourceSettlement = createFinishSignal()
  const receipt: CancellationReceipt = {
    // A detached stop can run outside any Instance or inside a different
    // Project. The matched generation already owns its resolved directory.
    directory: match.durableOwner.directory,
    owner: match.abort.signal,
    inputMessageID,
    error,
    finished: resourceSettlement.finished,
    outcome: "pending",
    settle: resourceSettlement.finish,
    reusable: match.reusable,
    reuse: match.reuse,
    settlementRequired: options.settlementRequired === true,
  }
  match.cancellation = error
  cancellationReceipts.set(sessionID, receipt)
  const now = Date.now()
  match.timeCancelled = now
  match.timeUpdated = now
  // An abort listener can synchronously finish the owner and reject its
  // callbacks. Deliver the exact cancellation before requesting cleanup.
  const callbacks = match.callbacks
  match.callbacks = []
  for (const cb of callbacks) {
    cb.reject(error)
  }
  try {
    SessionStatus.abortActivityMonitor(sessionID, error)
  } finally {
    match.abort.abort(error)
    standbyWait?.finish()
  }
  // Keep the busy slot until the owning prompt loop observes the abort and
  // calls finish(sessionID, sameAbortSignal). Deleting here lets a retry
  // start in the same session while the old provider/tool stack is still
  // unwinding, which races runtime contracts and terminal collectors.
  return receipt
}

export function cancel(
  sessionID: string,
  directory: string | undefined,
  options: { origin: ExecutionCancellationOrigin; settlementRequired?: boolean },
): CancellationReceipt | undefined {
  const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  if (!match) return undefined
  return cancelMatch(sessionID, match, options)
}

export function cancelOwned(
  sessionID: string,
  directory: string | undefined,
  owner: AbortSignal,
  options: { origin: ExecutionCancellationOrigin; settlementRequired?: boolean },
): CancellationReceipt | undefined {
  const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  if (!match || match.abort.signal !== owner) return undefined
  return cancelMatch(sessionID, match, options)
}

export function waitForOwnedFinish(sessionID: string, directory: string, owner: AbortSignal): Promise<void> {
  const receipt = retainedCleanup.get(sessionID)?.get(owner) ?? cancellationReceipts.get(sessionID)
  if (receipt?.directory === directoryKey(directory) && receipt.owner === owner) return receipt.finished
  const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  if (match?.abort.signal === owner) return match.finished
  return Promise.resolve()
}

// Keep the exact generation fenced for a subsequent cleanup attempt. A
// process restart can also recover it through normal dead-owner admission.
type PendingRelease = {
  authority: SessionPromptOwner.Authority
  error: unknown
  attempts: number
  close: boolean
  worktree?: () => Promise<void>
  localErrors: unknown[]
  running?: Promise<boolean>
}
export const pendingReleases = new Map<string, PendingRelease>()

// A marker can be atomically replaced at the same path, even in the same
// millisecond. Keep the original file occurrence across every release attempt.
function worktreeRelease(authority: PromptState[string]["worktreeOwnerAuthority"]) {
  let captured: Map<string, string> | undefined
  const inspectMarkers = async () => {
    const snapshot = await Ownership.Worktree.snapshot(authority.primaryWorktreeDir)
    Ownership.Worktree.requireCompleteRelease({ released: [], integrity: snapshot.integrity })
    const markers = new Map<string, string>()
    for (const entry of snapshot.entries) {
      if (entry.status !== "valid" || entry.marker.sessionID !== authority.sessionID) continue
      const stat = lstatSync(entry.markerPath, { bigint: true })
      if (!stat.isFile()) throw new Error(`Invalid Session marker ${entry.markerPath}`)
      markers.set(entry.markerPath, `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${readFileSync(entry.markerPath, "utf8")}`)
    }
    return markers
  }
  const release = async () => {
    // Fast-path sessions with no owned worktree markers without contending on ProjectGitLock,
    // mirroring Ownership.Worktree.captureTaskRelease while preserving fail-closed observation.
    const preflight = await inspectMarkers()
    if (preflight.size === 0) {
      captured ??= preflight
      return
    }
    await ProjectGitLock.withLease(authority, async (lease) => {
      const markers = await inspectMarkers()
      lease.assertOwned()
      captured ??= markers
      if (markers.size === 0) return
      if ([...markers].some(([path, occurrence]) => captured!.get(path) !== occurrence)) return
      await releaseManagedWorktreeSessionOwner(authority)
    })
  }
  return { release, captured: () => captured !== undefined }
}

export function pendingOwnerReleases() {
  return [...pendingReleases.values()].map(({ authority, error, attempts }) => ({
    sessionID: authority.session_id, generation: authority.generation, error, attempts,
  }))
}

function retryableRelease(error: unknown, attempts: number) {
  const seen = new Set<unknown>()
  while (error instanceof Error && !seen.has(error)) {
    seen.add(error)
    const code = (error as NodeJS.ErrnoException).code
    if (code) return /^(SQLITE_BUSY|SQLITE_LOCKED)(_|$)/.test(code)
    if (!error.cause) return error.constructor === Error && attempts === 1
    error = error.cause
  }
  return false
}

async function releaseDurableOwnerUntilSettled(
  pending: PendingRelease,
): Promise<number | undefined> {
  const { authority } = pending
  const deadline = Date.now() + 5000
  let attempts = 0
  while (true) {
    attempts += 1
    try {
      if (pending.close) {
        SessionPromptOwner.beginInboxClose(authority.session_id, authority.generation, "finish")
        pending.close = false
      }
      return SessionPromptOwner.releaseWithInboxWake(authority)
    } catch (error) {
      if (attempts >= 8 || Date.now() >= deadline || !retryableRelease(error, attempts)) {
        Object.assign(pending, { error, attempts })
        pendingReleases.set(authority.session_id, pending)
        log.error("Session prompt owner cleanup required", {
          sessionID: authority.session_id, generation: authority.generation, attempts, error: String(error),
        })
        throw error
      }
      log.warn("retrying exact durable Session prompt owner release", {
        sessionID: authority.session_id,
        generation: authority.generation,
        attempts,
        error: error instanceof Error ? error.message : String(error),
      })
      await new Promise<void>((resolve) => setTimeout(resolve, 250))
    }
  }
}

export function releaseLocalResources(sessionID: string, match: PromptState[string], reason: unknown, errors: unknown[]) {
  for (const callback of match.callbacks) {
    try {
      callback.reject(reason)
    } catch (error) {
      errors.push(error)
    }
  }
  match.callbacks = []
  try {
    SessionStatus.finishPromptGeneration(sessionID, match.abort.signal)
  } catch (error) {
    errors.push(error)
  }
  try {
    match.ownerLifecycle?.[Symbol.dispose]()
  } catch (error) {
    errors.push(error)
  }
  try {
    match.directoryOwnership[Symbol.dispose]()
  } catch (error) {
    errors.push(error)
  }
}

export function settleRelease(
  sessionID: string,
  match: PromptState[string] | undefined,
  errors: unknown[],
  retryWorktree?: () => Promise<void>,
) {
  const terminalError =
    errors.length === 1
      ? errors[0]
      : errors.length > 1
        ? new AggregateError(errors, `Failed to terminate prompt resources for ${sessionID}`)
        : undefined
  const receipt = match ? cancellationReceipts.get(sessionID) : undefined
  if (receipt && match && receipt.owner === match.abort.signal) {
    receipt.outcome = terminalError ? "failed" : "succeeded"
    if (terminalError && errors.length === 1 && retryWorktree) {
      receipt.retryCleanup = retryWorktree
      startCleanupRetry(sessionID, receipt)
    } else {
      receipt.settle(terminalError)
    }
  }
  if (match && retryWorktree && receipt?.retryCleanup !== retryWorktree) {
    // A captured occurrence can finish independently of directory disposal,
    // durable release and a later generation's cancellation.
    const signal = createFinishSignal()
    const retained: CleanupReceipt = {
      owner: match.abort.signal, directory: match.durableOwner.directory,
      retryCleanup: retryWorktree, outcome: "failed",
      finished: signal.finished, settle: signal.finish,
    }
    const generations = retainedCleanup.get(sessionID) ?? new Map<AbortSignal, CleanupReceipt>()
    generations.set(retained.owner, retained)
    retainedCleanup.set(sessionID, generations)
    startCleanupRetry(sessionID, retained)
  }
  if (match) {
    const cancellation = receipt?.owner === match.abort.signal ? receipt : undefined
    if (!cancellation) match.reuse(terminalError)
    else if (!terminalError && !cancellation.settlementRequired) {
      cancellation.reuse()
      cancellationReceipts.delete(sessionID)
    }
  }
  match?.finish(terminalError)
  return terminalError
}

async function terminatePromptResources(input: {
  sessionID: string
  abort?: AbortSignal
  directory?: string
  reason?: unknown
}) {
  const entry =
    (input.abort ? existingStateEntryByAbort(input.sessionID, input.abort) : undefined) ??
    existingStateEntryForSession(input.sessionID, input.directory)
  const { key, promptState } = entry
  const match = promptState?.[input.sessionID]
  if (input.abort && match && match.abort.signal !== input.abort) return
  if (match?.terminating === "releasing") {
    await match.finished
    return
  }
  let through = 0
  const errors: unknown[] = []
  let retryWorktree: (() => Promise<void>) | undefined
  if (match && key !== undefined) {
    const pending: PendingRelease = {
      authority: match.durableOwner, attempts: 0, error: undefined, close: false, localErrors: [],
    }
    try {
      beginTermination(input.sessionID, match.abort.signal, key)
    } catch (error) {
      Object.assign(pending, { close: true, error, attempts: 1 })
      errors.push(error)
    }
    match.terminating = "releasing"
    const releaseMarker = worktreeRelease(match.worktreeOwnerAuthority)
    releaseLocalResources(input.sessionID, match, input.reason ?? new SessionPromptLoopFinishedError(input.sessionID), pending.localErrors)
    errors.push(...pending.localErrors)
    try {
      await releaseMarker.release()
    } catch (releaseError) {
      if (releaseMarker.captured() && !pending.close) retryWorktree = releaseMarker.release
      else Object.assign(pending, { worktree: releaseMarker.release, error: releaseError, attempts: 1 })
      errors.push(releaseError)
    }
    let durableOwnerRelease: number | undefined = 0
    // Without a captured file occurrence, the durable generation must remain
    // exclusive until retry can observe its own markers under the Git lease.
    if (pending.close || pending.worktree) pendingReleases.set(input.sessionID, pending)
    else durableOwnerRelease = await releaseDurableOwnerUntilSettled(pending).catch(error => {
      errors.push(error)
      return 0
    })
    if (durableOwnerRelease !== undefined) through = durableOwnerRelease
    else {
      log.warn("Session prompt owner release settled after generation was superseded", {
        sessionID: input.sessionID,
        generation: match.durableOwner.generation,
      })
    }
    delete promptState[input.sessionID]
    if (sessionDirectoryIndex.get(input.sessionID) === key) sessionDirectoryIndex.delete(input.sessionID)
    deleteDirectoryIfEmpty(key, promptState)
  }
  const terminalError = settleRelease(input.sessionID, match, errors, retryWorktree)
  return { terminalError, wake: through && key ? { directory: key, through } : undefined }
}

function retryPending(sessionID: string, pending: PendingRelease): Promise<boolean> {
  if (pending.running) return pending.running
  const receipt = cancellationReceipts.get(sessionID)
  if (receipt) {
    const attempt = createFinishSignal()
    receipt.finished = attempt.finished
    receipt.settle = attempt.finish
    receipt.outcome = "pending"
  }
  pending.running = Promise.resolve().then(async () => {
    let through: number | undefined
    try {
      await pending.worktree?.()
      pending.worktree = undefined
      through = await releaseDurableOwnerUntilSettled(pending)
      pendingReleases.delete(sessionID)
    } catch (error) {
      pending.error = error
      if (receipt) {
        receipt.outcome = "failed"
        receipt.settle(error)
      }
      throw error
    }
    if (pending.localErrors.length) {
      const failure = new AggregateError(pending.localErrors, "Prompt local release failed")
      if (receipt) {
        receipt.outcome = "failed"
        receipt.settle(failure)
      }
      throw failure
    }
    if (receipt) {
      receipt.outcome = "succeeded"
      receipt.settle()
      if (!receipt.settlementRequired) clearCancellationReceipt(sessionID, receipt.owner)
    }
    if (!through) return false
    const runner = await inboxExecution.get().runner()
    return runner.wakeReleased(sessionID, pending.authority.directory, through)
  }).finally(() => { pending.running = undefined })
  return pending.running
}

export async function finish(sessionID: string, abort?: AbortSignal, directory?: string, reason?: unknown) {
  const cleanup = abort && retainedCleanup.get(sessionID)?.get(abort)
  if (cleanup && (!directory || directoryKey(directory) === directoryKey(cleanup.directory))) {
    adoptRetainedCleanup(sessionID, cleanup)
    await cleanup.finished
    return false
  }
  const retained = pendingReleases.get(sessionID)
  if (retained && !abort) {
    if (directory && directoryKey(directory) !== directoryKey(retained.authority.directory)) return false
    return retryPending(sessionID, retained)
  }
  const release = await terminatePromptResources({ sessionID, abort, directory, reason })
  let resumed = false
  if (release?.wake) {
    // The durable handoff survives failure to start the next driver.
    // Transfer it before surfacing any independent cleanup failure.
    try {
      const SessionInboxRunner = await inboxExecution.get().runner()
      resumed = SessionInboxRunner.wakeReleased(sessionID, release.wake.directory, release.wake.through)
    } catch (error) {
      if (release.terminalError) throw new AggregateError([release.terminalError, error], "Session release and inbox wake failed")
      throw error
    }
  }
  if (release?.terminalError) throw release.terminalError
  return resumed
}

export async function release(sessionID: string, directory?: string): Promise<void> {
  await finish(sessionID, undefined, directory)
}
