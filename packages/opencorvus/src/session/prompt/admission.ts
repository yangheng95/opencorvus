import {
  log, finish, cancelOwned, SessionPromptLoopFinishedError, createFinishSignal, cancellationReceipts,
  retainedCleanup, hasAdoptableRetainedCleanup, adoptRetainedCleanup, pendingReleases,
  releaseLocalResources, settleRelease,
} from "./owner-settlement"
import {
  type ResultMode as DirectoryResultMode, type PromptState, sessionDirectoryIndex, directoryKey,
  stateEntry, existingStateEntryBySessionID, existingStateEntryByAbort, existingStateEntryForSession,
  deleteDirectoryIfEmpty,
} from "./state-directory"
import { Instance } from "../../project/instance"
import { SessionStatus } from "../status"
import type { SessionWakeHub } from "../wake-hub"
import { createExecutionCancellationOrigin } from "./cancellation"
import { AsyncLocalStorage } from "node:async_hooks"
import { WorktreeOwnershipCriticalSection } from "@/worktree/ownership-critical-section"
import { awaitWithAbort } from "@/util/abort"
import { SessionPromptOwner } from "./owner"
import { Database } from "@/storage/db"

export const IDLE_CHAT_LIMITS = { prompts: 8, messageReceipts: 128 } as const
export type ResultMode = DirectoryResultMode

export class BusyError extends Error {
  constructor(public readonly sessionID: string) {
    super(`Session ${sessionID} is busy`)
    this.name = "BusyError"
  }
}

let processSettlementGate: symbol | undefined
const promptStartReservations = new Map<string, symbol>()
const promptSettlementReservations = new Map<string, { token: symbol; owner?: AbortSignal }>()
type OwnerCapture = (owner: AbortSignal, startedOwner: boolean, generation: string) => void
const promptOwnerCapture = new AsyncLocalStorage<{
  sessionID: string
  capture: OwnerCapture
  notified?: AbortSignal
  preflight?: (db: Database.TxOrDb) => void
  lifecycle?: (owner: AbortSignal) => Disposable
}>()

export function withPromptOwnerCapture<Result>(
  sessionID: string,
  capture: OwnerCapture,
  run: () => Result,
  preflight?: (db: Database.TxOrDb) => void,
  lifecycle?: (owner: AbortSignal) => Disposable,
): Result {
  const parent = captureFor(sessionID)
  return promptOwnerCapture.run(
    {
      sessionID,
      capture: parent
        ? (owner, startedOwner, generation) => {
            if (!parent.notified) {
              parent.notified = owner
              parent.capture(owner, startedOwner, generation)
            }
            capture(owner, startedOwner, generation)
          }
        : capture,
      preflight: SessionPromptOwner.composePreflights(parent?.preflight, preflight),
      lifecycle:
        parent?.lifecycle || lifecycle
          ? (owner) => {
              const parentDisposable = parent?.lifecycle?.(owner)
              const childDisposable = lifecycle?.(owner)
              return {
                [Symbol.dispose]() {
                  try {
                    childDisposable?.[Symbol.dispose]()
                  } finally {
                    parentDisposable?.[Symbol.dispose]()
                  }
                },
              }
            }
          : undefined,
    },
    run,
  )
}

export function captureFor(sessionID: string) {
  const target = promptOwnerCapture.getStore()
  // Detached continuations inherit AsyncLocalStorage after the original
  // acquisition. A capture (including its preflight and lifecycle) belongs
  // to one admission only, even when the next wake uses the same Session.
  return target?.sessionID === sessionID && !target.notified ? target : undefined
}

export function publishPromptOwnerCapture(sessionID: string, entry: PromptState[string], startedOwner: boolean): void {
  const target = captureFor(sessionID)
  if (!target) return
  target.notified = entry.abort.signal
  target.capture(entry.abort.signal, startedOwner, entry.durableOwner.generation)
}

export function state(directory?: string) {
  return stateEntry(directory).promptState
}

type StartAdmission =
  | { type: "owner"; abort: AbortSignal }
  | { type: "local"; authority: SessionPromptOwner.Authority }
  | { type: "peer"; authority: SessionPromptOwner.Authority }

export function admitStart(sessionID: string, directory?: string, inboxWake?: SessionPromptOwner.InboxWake): StartAdmission {
  if (processSettlementGate) throw new Error("Cannot start a Session prompt during runtime settlement")
  if (pendingReleases.has(sessionID)) throw new BusyError(sessionID)
  for (const retained of retainedCleanup.get(sessionID)?.values() ?? []) {
    adoptRetainedCleanup(sessionID, retained)
  }
  const priorCancellation = cancellationReceipts.get(sessionID)
  if (priorCancellation?.outcome === "succeeded" && !priorCancellation.settlementRequired) {
    priorCancellation.reuse()
    cancellationReceipts.delete(sessionID)
  }
  if (priorCancellation && priorCancellation.outcome !== "succeeded") {
    if (!hasAdoptableRetainedCleanup(priorCancellation)) throw new BusyError(sessionID)
    adoptRetainedCleanup(sessionID, priorCancellation)
  }
  if (priorCancellation?.settlementRequired) throw new BusyError(sessionID)
  const existing = existingStateEntryBySessionID(sessionID)?.promptState[sessionID]
  if (existing?.terminating) throw new BusyError(sessionID)
  if (existing) return { type: "local", authority: existing.durableOwner }
  if (promptStartReservations.has(sessionID) || promptSettlementReservations.has(sessionID)) {
    throw new BusyError(sessionID)
  }
  const key = directoryKey(directory)
  const capture = captureFor(sessionID)
  const durableAdmission = SessionPromptOwner.acquire({
    sessionID,
    projectID: Instance.project.id,
    directory: key,
    inboxWake,
    preflight: capture?.preflight,
  })
  if (!durableAdmission.acquired) return { type: "peer", authority: durableAdmission.authority }
  const s = state(key)
  const rollback = (cause: unknown, match?: PromptState[string]): never => {
    const errors: unknown[] = []
    if (match) {
      match.terminating = "releasing"
      releaseLocalResources(sessionID, match, cause, errors)
      delete s[sessionID]
      if (sessionDirectoryIndex.get(sessionID) === key) sessionDirectoryIndex.delete(sessionID)
    }
    deleteDirectoryIfEmpty(key, s)
    try {
      if (!SessionPromptOwner.release(durableAdmission.authority)) {
        throw new Error(`Session ${sessionID} prompt owner generation changed during failed local admission`)
      }
    } catch (error) {
      errors.push(error)
    }
    if (match) settleRelease(sessionID, match, errors)
    if (errors.length) throw new AggregateError([cause, ...errors], `Session ${sessionID} failed prompt admission cleanup`)
    throw cause
  }
  let directoryOwnership: WorktreeOwnershipCriticalSection.Acquisition
  try {
    directoryOwnership = WorktreeOwnershipCriticalSection.acquire(key)
  } catch (error) {
    return rollback(error)
  }
  const controller = new AbortController()
  const finished = createFinishSignal()
  const settlement = createFinishSignal()
  const now = Date.now()
  s[sessionID] = {
    abort: controller,
    messageIDs: new Set(),
    callbacks: [],
    finished: finished.finished,
    finish: finished.finish,
    reusable: settlement.finished,
    reuse: settlement.finish,
    timeCreated: now,
    timeUpdated: now,
    durableOwner: durableAdmission.authority,
    directoryOwnership,
    worktreeOwnerAuthority: {
      projectID: Instance.project.id,
      primaryWorktreeDir: Instance.project.worktree,
      directory: key,
      sessionID,
    },
  }
  sessionDirectoryIndex.set(sessionID, key)
  const match = s[sessionID]!
  try {
    SessionStatus.beginPromptGeneration(sessionID, controller.signal, inputID => {
      controller.signal.throwIfAborted()
      if (match.terminating) throw new SessionPromptLoopFinishedError(sessionID)
      SessionPromptOwner.setExecutionInput(match.durableOwner, inputID)
      match.standby = undefined
    })
    match.ownerLifecycle = capture?.lifecycle?.(controller.signal)
    publishPromptOwnerCapture(sessionID, match, true)
  } catch (error) {
    return rollback(error, match)
  }
  return { type: "owner", abort: controller.signal }
}

export function start(sessionID: string, directory?: string) {
  const admission = admitStart(sessionID, directory)
  return admission.type === "owner" ? admission.abort : undefined
}

export function isIdleStandbyEntry(sessionID: string, match: PromptState[string] | undefined): match is PromptState[string] {
  return Boolean(
    match &&
      match.standby &&
      !match.terminating &&
      !match.abort.signal.aborted &&
      !match.cancellation &&
      match.callbacks.length === 0 &&
      !SessionStatus.isActive(sessionID),
  )
}

/** Classify this process's local prompt occupancy for a Session without retiring it. */
export function localPromptOccupancy(
  sessionID: string,
): { status: "unowned" } | { status: "idle_standby"; generation: string } | { status: "busy" } {
  if (
    promptStartReservations.has(sessionID) ||
    promptSettlementReservations.has(sessionID) ||
    SessionStatus.isActive(sessionID)
  ) {
    return { status: "busy" }
  }
  const match = existingStateEntryBySessionID(sessionID)?.promptState[sessionID]
  if (!match) return { status: "unowned" }
  if (isIdleStandbyEntry(sessionID, match)) {
    return { status: "idle_standby", generation: match.durableOwner.generation }
  }
  return { status: "busy" }
}

/** Acquire exclusive local ownership for an operation that cannot attach to a
 *  Prompt loop (such as direct operator shell). Retires only an idle, unattached
 *  local standby owner in this process; cross-process peers and active executions
 *  continue to fail with BusyError. */
export async function startExclusive(
  sessionID: string,
  directory?: string,
  waitSignal?: AbortSignal,
): Promise<AbortSignal | undefined> {
  while (true) {
    waitSignal?.throwIfAborted()
    if (pendingReleases.has(sessionID)) await finish(sessionID, undefined, directory)
    const entry = existingStateEntryForSession(sessionID, directory)
    const match = entry.promptState?.[sessionID]
    if (match?.terminating) {
      await awaitWithAbort(match.reusable, waitSignal)
      continue
    }
    if (isIdleStandbyEntry(sessionID, match)) {
      const receipt = cancelOwned(sessionID, entry.key, match.abort.signal, {
        origin: createExecutionCancellationOrigin({
          actor: "runtime",
          source: "runtime.prompt_owner",
          surface: "session.shell",
          reason: "Retire idle standby prompt owner for exclusive session execution",
          targetSessionID: sessionID,
        }),
      })
      if (receipt) {
        await awaitWithAbort(receipt.reusable, waitSignal)
        continue
      }
    }
    const receipt = cancellationReceipts.get(sessionID)
    if (receipt?.directory === directoryKey(directory) && !hasAdoptableRetainedCleanup(receipt)) {
      await awaitWithAbort(receipt.reusable, waitSignal)
      continue
    }
    return start(sessionID, directory)
  }
}

/** A completed turn may still own an idle loop that will accept its next input. */
export function assertLocalPromptIdle(sessionID: string) {
  if (processSettlementGate) throw new Error("Cannot reserve a Session prompt start during runtime settlement")
  const existing = existingStateEntryBySessionID(sessionID)?.promptState[sessionID]
  if (
    existing?.terminating ||
    existing?.abort.signal.aborted ||
    SessionStatus.isActive(sessionID) ||
    promptStartReservations.has(sessionID) ||
    promptSettlementReservations.has(sessionID)
  ) {
    throw new BusyError(sessionID)
  }
}

export function claimPromptStartReservation(sessionID: string): Disposable {
  assertLocalPromptIdle(sessionID)
  if (SessionPromptOwner.livePeer(sessionID)) throw new BusyError(sessionID)
  const token = Symbol("prompt-start-reservation")
  promptStartReservations.set(sessionID, token)
  return {
    [Symbol.dispose]: () => {
      if (promptStartReservations.get(sessionID) === token) promptStartReservations.delete(sessionID)
    },
  }
}

export function acquireProcessSettlementGate(): Disposable {
  if (processSettlementGate) throw new Error("Session prompt runtime settlement is already in progress")
  const token = Symbol("session-prompt-runtime-settlement")
  processSettlementGate = token
  return {
    [Symbol.dispose]() {
      if (processSettlementGate === token) processSettlementGate = undefined
    },
  }
}

/**
 * Hold generation admission while one exact prompt owner crosses from
 * physical cleanup to durable terminal publication.
 */
export function claimPromptSettlementReservation(
  sessionID: string,
  directory: string,
  owner?: AbortSignal,
): Disposable {
  const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  if (
    (match && match.abort.signal !== owner) ||
    promptStartReservations.has(sessionID) ||
    promptSettlementReservations.has(sessionID)
  ) {
    throw new BusyError(sessionID)
  }
  const token = Symbol("prompt-settlement-reservation")
  promptSettlementReservations.set(sessionID, { token, owner })
  return {
    [Symbol.dispose]: () => {
      if (promptSettlementReservations.get(sessionID)?.token === token) {
        promptSettlementReservations.delete(sessionID)
      }
    },
  }
}

export function beginExecutionOccurrence(sessionID: string, inputMessageID: string, owner: AbortSignal) {
  owner.throwIfAborted()
  const match = existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]
  if (!match || match.terminating) throw new SessionPromptLoopFinishedError(sessionID)
  SessionStatus.beginExecutionOccurrence(sessionID, inputMessageID, owner)
}

export function beginControlExecution(sessionID: string, controlID: string, owner: AbortSignal) {
  owner.throwIfAborted()
  const match = existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]
  if (!match || match.terminating) throw new SessionPromptLoopFinishedError(sessionID)
  SessionPromptOwner.setExecutionInput(match.durableOwner, null)
  SessionStatus.beginControlOccurrence(sessionID, controlID, owner)
}

export function enterStandby(sessionID: string, owner: AbortSignal, options?: { idle?: boolean }) {
  const match = existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]
  if (match && !match.terminating && !owner.aborted) {
    SessionPromptOwner.setExecutionInput(match.durableOwner, null)
    match.standby = options?.idle ? {} : undefined
  }
  SessionStatus.clearControlOccurrence(sessionID, owner)
  SessionStatus.clearContinuingPromptGeneration(sessionID, owner)
  return SessionStatus.set(sessionID, { type: "idle" }, { promptGenerationOwner: owner })
}

// A standby loop outlives the Project instance. Bound warm chat loops using
// the existing owner registry, without a second queue or per-chat timers.
export function retainIdleChat(sessionID: string, owner: AbortSignal, wait: SessionWakeHub.IdleWait) {
  const current = existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]
  if (!current?.standby || current.terminating || owner.aborted) return
  current.standby.wait = wait
  if (processSettlementGate) return
  const idle = [...sessionDirectoryIndex.keys()].flatMap(id => {
    const match = existingStateEntryBySessionID(id)?.promptState[id]
    if (!match?.standby?.wait || !isIdleStandbyEntry(id, match)) return []
    return [{ id, match, wait: match.standby.wait }]
  })
  // Message receipts must remain exact for the entire live generation.
  // Release that generation at an idle boundary instead of trimming its set.
  let excess = idle.length - IDLE_CHAT_LIMITS.prompts
  for (const item of idle.sort((a, b) => a.match.timeUpdated - b.match.timeUpdated)) {
    const { id, match } = item
    if (match.messageIDs.size < IDLE_CHAT_LIMITS.messageReceipts && (excess <= 0 || id === sessionID)) continue
    if (promptStartReservations.has(id) || promptSettlementReservations.has(id)) continue
    try {
      const claimed = Database.immediateTransaction(db => {
        const durable = SessionPromptOwner.currentInTransaction(db, id)
        if (!durable || durable.generation !== match.durableOwner.generation ||
            durable.active_input_message_id || durable.inbox_closing || durable.inbox_wake_seq ||
            item.wait.isReady()) return false
        // Normal close transfers a concurrent inbox wake to the successor.
        SessionPromptOwner.beginInboxClose(id, durable.generation, "finish")
        return true
      })
      if (!claimed) continue
      match.terminating = "closing"
      match.standby = undefined
      item.wait.finish()
      excess--
    } catch (error) {
      log.warn("could not release idle chat prompt", { sessionID: id, error })
    }
  }
}

/**
 * Atomically retire every idle standby prompt controller in the target set
 * (or across all open directories when `sessionIDs` is omitted) and wait for
 * each retired owner to release its directory lock and durable owner row.
 * Truly busy/active prompts and standby loops that wake concurrently remain
 * untouched so callers can re-check physical ownership honestly.
 */
export async function retireIdleStandbyPrompts(sessionIDs?: readonly string[]): Promise<void> {
  const candidates = sessionIDs ? [...new Set(sessionIDs)] : [...sessionDirectoryIndex.keys()]
  const settling: Promise<void>[] = []
  for (const id of candidates) {
    if (promptStartReservations.has(id) || promptSettlementReservations.has(id)) continue
    const entry = existingStateEntryBySessionID(id)
    const match = entry?.promptState[id]
    if (!entry || !isIdleStandbyEntry(id, match)) continue
    const wait = match.standby?.wait
    if (wait) {
      try {
        const claimed = Database.immediateTransaction((db) => {
          const durable = SessionPromptOwner.currentInTransaction(db, id)
          if (
            !durable ||
            durable.generation !== match.durableOwner.generation ||
            durable.active_input_message_id ||
            durable.inbox_closing ||
            durable.inbox_wake_seq ||
            wait.isReady()
          )
            return false
          // Normal close transfers any concurrent inbox wake to a fresh successor.
          SessionPromptOwner.beginInboxClose(id, durable.generation, "finish")
          return true
        })
        if (!claimed) continue
        match.terminating = "closing"
        match.standby = undefined
        wait.finish()
        settling.push(match.reusable)
      } catch (error) {
        log.warn("could not retire idle standby prompt", { sessionID: id, error })
      }
      continue
    }
    const receipt = cancelOwned(id, entry.key, match.abort.signal, {
      origin: createExecutionCancellationOrigin({
        actor: "runtime",
        source: "runtime.prompt_owner",
        surface: "runtime",
        reason: "Retire idle standby prompt owner for project operation",
        targetSessionID: id,
      }),
    })
    if (receipt) settling.push(receipt.reusable)
  }
  if (settling.length > 0) {
    await Promise.all(settling)
  }
}

export function capturePromptOwner(sessionID: string, directory?: string): AbortSignal | undefined {
  const entry = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  if (entry) publishPromptOwnerCapture(sessionID, entry, false)
  return entry?.abort.signal
}

export function resume(sessionID: string, directory?: string) {
  if (cancellationReceipts.has(sessionID)) throw new BusyError(sessionID)
  const { promptState: s } = existingStateEntryForSession(sessionID, directory)
  if (!s?.[sessionID]) return
  if (s[sessionID].terminating) throw new BusyError(sessionID)

  return s[sessionID].abort.signal
}

export function reservationCount(sessionID: string) {
  return Number(promptStartReservations.has(sessionID)) + Number(promptSettlementReservations.has(sessionID))
}
