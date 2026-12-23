import { type ResultMode as DirectoryResultMode, type PromptState, statesByDirectory, sessionDirectoryIndex, directoryKey, stateEntry, existingStateEntryBySessionID, existingStateEntryByAbort, existingStateEntryForSession, deleteDirectoryIfEmpty } from "./state-directory"
import { inboxExecution } from "@/application/execution"
import { partition } from "remeda"
import { Instance } from "../../project/instance"
import { Log } from "../../util/log"
import { Message } from "../message"
import { recordOperatorInputStop } from "../completed-reply"
import { SessionStatus } from "../status"
import type { SessionWakeHub } from "../wake-hub"
import {
  ExecutionCancellationError,
  cancellationReasonText,
  createExecutionCancellationOrigin,
  isExecutionCancellationError,
  isOperatorSessionStop,
  isTaskWideCancellationReason,
  type ExecutionCancellationOrigin,
} from "./cancellation"
import { AsyncLocalStorage } from "node:async_hooks"
import { WorktreeOwnershipCriticalSection } from "@/worktree/ownership-critical-section"
import {
  releaseManagedWorktreeSessionOwner
} from "@/worktree/managed-session-owner"
import { awaitWithAbort } from "@/util/abort"
import { SessionPromptOwner } from "./owner"
import { Database } from "@/storage/db"
import type { RuntimeExecutionReservation } from "@/runtime/execution-settlement"

export class SessionPromptLoopFinishedError extends Error {
  constructor(public readonly sessionID: string) {
    super(`Session ${sessionID} prompt loop finished before delivering an attached result`)
    this.name = "SessionPromptLoopFinishedError"
  }
}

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
  export const log = Log.create({ service: "session.prompt" })
  export const IDLE_CHAT_LIMITS = { prompts: 8, messageReceipts: 128 } as const
  export type ResultMode = DirectoryResultMode

  class BusyError extends Error {
    constructor(public readonly sessionID: string) {
      super(`Session ${sessionID} is busy`)
      this.name = "BusyError"
    }
  }

  function createFinishSignal() {
    let settle!: (error?: unknown) => void
    const finished = new Promise<void>((resolve, reject) => {
      settle = (error) => (error === undefined ? resolve() : reject(error))
    })
    void finished.catch(() => undefined)
    return { finished, finish: settle }
  }

  export type CancellationReceipt = {
    directory: string
    owner: AbortSignal
    readonly inputMessageID?: string
    error: ExecutionCancellationError
    finished: Promise<void>
    outcome: "pending" | "succeeded" | "failed"
    retryCleanup?: () => Promise<void>
    settle: (error?: unknown) => void
    reusable: Promise<void>
    reuse(): void
    settlementRequired: boolean
    retryRunning?: boolean
    cleanupFailures?: number
    retryTimer?: ReturnType<typeof setTimeout>
  }
  const cancellationReceipts = new Map<string, CancellationReceipt>()
  // Successors can themselves be cancelled while an older generation is still retrying.
  const retainedCleanup = new Map<string, Map<AbortSignal, CancellationReceipt>>()
  let processSettlementGate: symbol | undefined
  const missionPublicationOwners = new Map<
    string,
    {
      tail: Promise<void>
      entries: Map<string, Promise<unknown>>
      controllers: Map<string, AbortController>
      idleWaiters: Set<() => void>
    }
  >()
  type RootSessionDestructiveOrigin = Omit<ExecutionCancellationOrigin, "targetSessionID" | "wakeID">
  const rootSessionDestructiveScopes = new Map<string, Map<symbol, RootSessionDestructiveOrigin>>()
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

  function rootSessionDestructiveOrigin(rootSessionID: string): RootSessionDestructiveOrigin | undefined {
    return rootSessionDestructiveScopes.get(rootSessionID)?.values().next().value
  }

  export function withPromptOwnerCapture<Result>(
    sessionID: string,
    capture: OwnerCapture,
    run: () => Result,
    preflight?: (db: Database.TxOrDb) => void,
    lifecycle?: (owner: AbortSignal) => Disposable,
  ): Result {
    return promptOwnerCapture.run({ sessionID, capture, preflight, lifecycle }, run)
  }

  function captureFor(sessionID: string) {
    const target = promptOwnerCapture.getStore()
    return target?.sessionID === sessionID ? target : undefined
  }

  function publishPromptOwnerCapture(sessionID: string, entry: PromptState[string], startedOwner: boolean): void {
    const target = captureFor(sessionID)
    if (!target || target.notified === entry.abort.signal) return
    target.capture(entry.abort.signal, startedOwner, entry.durableOwner.generation)
    target.notified = entry.abort.signal
  }

  export function state(directory?: string) {
    return stateEntry(directory).promptState
  }

  type StartAdmission =
    | { type: "owner"; abort: AbortSignal }
    | { type: "local"; authority: SessionPromptOwner.Authority }
    | { type: "peer"; authority: SessionPromptOwner.Authority }

  function admitStart(sessionID: string, directory?: string, inboxWake?: SessionPromptOwner.InboxWake): StartAdmission {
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
      reusable: Promise.all([finished.finished.catch(() => undefined), settlement.finished]).then(() => undefined),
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
      SessionStatus.beginPromptGeneration(sessionID, controller.signal)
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

  function isIdleStandbyEntry(sessionID: string, match: PromptState[string] | undefined): match is PromptState[string] {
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
    match.standby = undefined
    SessionStatus.beginExecutionOccurrence(sessionID, inputMessageID, owner)
    SessionPromptOwner.setExecutionInput(match.durableOwner, inputMessageID)
  }

  export function enterStandby(sessionID: string, owner: AbortSignal, options?: { idle?: boolean }) {
    const match = existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]
    if (match && !match.terminating && !owner.aborted) {
      SessionPromptOwner.setExecutionInput(match.durableOwner, null)
      match.standby = options?.idle ? {} : undefined
    }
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
    if (match.terminating) return Promise.reject(new BusyError(sessionID))
    match.standby = undefined
    publishPromptOwnerCapture(sessionID, match, false)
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

  export function attachedReplyTargets(sessionID: string, directory?: string): string[] {
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    return (
      match?.callbacks.flatMap((callback) =>
        callback.resultMode === "reply" && callback.replyToMessageID !== undefined ? [callback.replyToMessageID] : [],
      ) ?? []
    )
  }

  export function hasAttachedPromptWork(sessionID: string, directory?: string): boolean {
    return (existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]?.callbacks.length ?? 0) > 0
  }

  /** Close this exact owner's admission before publishing its terminal result.
   * Resource release still belongs to finish(), and retains the same receipt. */
  export function beginTermination(sessionID: string, owner: AbortSignal, directory?: string): boolean {
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (!match || match.abort.signal !== owner) return false
    match.standby = undefined
    if (!match.terminating && !match.cancellation) SessionPromptOwner.beginInboxClose(sessionID, match.durableOwner.generation, "finish")
    match.terminating ??= "closing"
    return true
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
      const admission = admitStart(sessionID, directory, input.inboxWake)
      if (admission.type === "peer" || (input.inboxWake && admission.type === "local")) {
        return { existingOwner: admission.authority }
      }
      if (admission.type === "owner") abort = admission.abort
      else {
        // Local attachments skip acquire(). Verify this wake against the same generation.
        const preflight = captureFor(sessionID)?.preflight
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

  /**
   * Wait for the current physical owner of one durable wake identity to
   * settle. Callers may then re-evaluate durable state before deciding
   * whether the same wake still requires a different delivery phase.
   */
  export async function waitForRootWakeSettlement(rootSessionID: string, wakeID: string): Promise<void> {
    const execution = missionPublicationOwners.get(rootSessionID)?.entries.get(wakeID)
    if (!execution) return
    await execution.catch(() => undefined)
  }

  /**
   * Serialize Mission acceptance publication within one root Session.
   * The wake ID belongs to the acceptance occurrence. Physical Task
   * activations are owned by their runtime execution reservations.
   * Joiners receive the writer's result and must verify their own request identity.
   */
  export function runTaskRootIngress<T>(input: {
    rootSessionID: string
    wakeID: string
    run: () => Promise<T>
  }): Promise<T> {
    const destructiveOrigin = rootSessionDestructiveOrigin(input.rootSessionID)
    if (destructiveOrigin) {
      return Promise.reject(
        new ExecutionCancellationError({
          source: "session_prompt",
          sessionID: input.rootSessionID,
          message: destructiveOrigin.reason,
          origin: {
            ...destructiveOrigin,
            targetSessionID: input.rootSessionID,
            wakeID: input.wakeID,
          },
        }),
      )
    }
    let ownership = missionPublicationOwners.get(input.rootSessionID)
    if (!ownership) {
      ownership = {
        tail: Promise.resolve(),
        entries: new Map(),
        controllers: new Map(),
        idleWaiters: new Set(),
      }
      missionPublicationOwners.set(input.rootSessionID, ownership)
    }
    const existing = ownership.entries.get(input.wakeID)
    if (existing) return existing as Promise<T>

    const controller = new AbortController()
    ownership.controllers.set(input.wakeID, controller)
    const execution = ownership.tail.then(() => {
      if (controller.signal.aborted) {
        if (!isExecutionCancellationError(controller.signal.reason)) {
          throw new Error(`Root Session wake ${input.wakeID} has an untyped cancellation reason`)
        }
        throw controller.signal.reason
      }
      return input.run()
    })
    ownership.entries.set(input.wakeID, execution)
    ownership.tail = execution.then(
      () => undefined,
      () => undefined,
    )
    void execution
      .finally(() => {
        const current = missionPublicationOwners.get(input.rootSessionID)
        if (!current || current.entries.get(input.wakeID) !== execution) return
        current.entries.delete(input.wakeID)
        current.controllers.delete(input.wakeID)
        if (current.entries.size > 0) return
        missionPublicationOwners.delete(input.rootSessionID)
        for (const resolve of current.idleWaiters) resolve()
        current.idleWaiters.clear()
      })
      .catch(() => undefined)
    return execution
  }

  export function cancelTaskRootIngresses(rootSessionID: string, origin: RootSessionDestructiveOrigin): number {
    const ownership = missionPublicationOwners.get(rootSessionID)
    if (!ownership) return 0
    let cancelled = 0
    for (const [wakeID, controller] of ownership.controllers) {
      if (controller.signal.aborted) continue
      controller.abort(
        new ExecutionCancellationError({
          source: "session_prompt",
          sessionID: rootSessionID,
          message: origin.reason,
          origin: {
            ...origin,
            targetSessionID: rootSessionID,
            wakeID,
          },
        }),
      )
      cancelled += 1
    }
    return cancelled
  }

  export function assertSessionCreationAllowed(ancestorSessionIDs: readonly string[]): void {
    const blocked = ancestorSessionIDs
      .map((sessionID) => ({ sessionID, origin: rootSessionDestructiveOrigin(sessionID) }))
      .find((candidate) => candidate.origin)
    if (!blocked?.origin) return
    throw new ExecutionCancellationError({
      source: "session_prompt",
      sessionID: blocked.sessionID,
      message: blocked.origin.reason,
      origin: { ...blocked.origin, targetSessionID: blocked.sessionID },
    })
  }

  export function beginRootSessionDestructiveScope(
    rootSessionID: string,
    origin: RootSessionDestructiveOrigin,
  ): {
    cancelledWakes: number
    close(): void
  } {
    const token = Symbol(rootSessionID)
    const scopes = rootSessionDestructiveScopes.get(rootSessionID) ?? new Map<symbol, RootSessionDestructiveOrigin>()
    scopes.set(token, origin)
    rootSessionDestructiveScopes.set(rootSessionID, scopes)
    const cancelledWakes = cancelTaskRootIngresses(rootSessionID, origin)
    let closed = false
    return {
      cancelledWakes,
      close() {
        if (closed) return
        closed = true
        const current = rootSessionDestructiveScopes.get(rootSessionID)
        if (!current?.delete(token)) return
        if (current.size === 0) rootSessionDestructiveScopes.delete(rootSessionID)
      },
    }
  }

  /** The shutdown writer persists recovery facts while this destructive scope fences new ingress. */
  export function beginRootSessionProcessShutdownHandoff(
    rootSessionID: string,
    origin: RootSessionDestructiveOrigin,
  ) {
    return beginRootSessionDestructiveScope(rootSessionID, origin)
  }

  export async function waitForTaskRootIngressIdle(
    rootSessionID: string,
    inactivityTimeoutMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted()
    if (!Number.isInteger(inactivityTimeoutMs) || inactivityTimeoutMs <= 0) {
      throw new Error(`Invalid root Session wake idle timeout ${inactivityTimeoutMs}`)
    }
    let remaining = missionPublicationOwners.get(rootSessionID)?.entries.size ?? 0
    if (remaining === 0) return
    let inactiveAt = Date.now() + inactivityTimeoutMs
    const pollMs = Math.min(250, Math.max(25, Math.floor(inactivityTimeoutMs / 10)))
    while (remaining > 0) {
      const ownership = missionPublicationOwners.get(rootSessionID)
      if (!ownership || ownership.entries.size === 0) return
      let timer: ReturnType<typeof setTimeout> | undefined
      let onIdle: (() => void) | undefined
      const step = new Promise<void>((resolve) => {
        onIdle = () => resolve()
        ownership.idleWaiters.add(onIdle)
        timer = setTimeout(resolve, pollMs)
      })
      try {
        await awaitWithAbort(step, signal)
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        if (onIdle) ownership.idleWaiters.delete(onIdle)
      }
      signal?.throwIfAborted()
      const next = missionPublicationOwners.get(rootSessionID)?.entries.size ?? 0
      if (next === 0) return
      if (next !== remaining) {
        remaining = next
        inactiveAt = Date.now() + inactivityTimeoutMs
        continue
      }
      if (Date.now() >= inactiveAt) {
        throw new Error(
          `Root Session ${rootSessionID} root ingress delivery made no settlement progress for ${inactivityTimeoutMs}ms; ${remaining} wake(s) remain`,
        )
      }
    }
  }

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

  export function capturePromptOwner(sessionID: string, directory?: string): AbortSignal | undefined {
    const entry = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (entry) publishPromptOwnerCapture(sessionID, entry, false)
    return entry?.abort.signal
  }

  export const hasGeneration = hasOwnedPromptInAnyDirectory

  export function waitForFinish(sessionID: string, directory?: string): Promise<void> {
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (match) return match.finished
    return cancellationReceipt(sessionID, directory)?.finished ?? Promise.resolve()
  }

  /**
   * A receipt whose only unfinished obligation is the retained physical
   * worktree-owner release. Everything else about the cancelled prompt has
   * already terminated, so the retained failure is recovery evidence and must
   * not gate new prompt admission.
   */
  function hasAdoptableRetainedCleanup(receipt: CancellationReceipt): boolean {
    return receipt.outcome !== "succeeded" && !receipt.settlementRequired && receipt.retryCleanup !== undefined
  }

  /**
   * Exit for the retained-cleanup quarantine, tied to the ordinary next
   * prompt start: re-attempt the release now and let the receipt settle (and
   * clear) on success, instead of refusing admission until a restart.
   */
  function adoptRetainedCleanup(sessionID: string, receipt: CancellationReceipt): void {
    log.warn("retrying retained cancellation cleanup on prompt start", {
      sessionID,
      directory: receipt.directory,
    })
    if (cancellationReceipts.get(sessionID) === receipt) {
      const generations = retainedCleanup.get(sessionID) ?? new Map<AbortSignal, CancellationReceipt>()
      generations.set(receipt.owner, receipt)
      retainedCleanup.set(sessionID, generations)
      cancellationReceipts.delete(sessionID)
    }
    if (receipt.retryTimer) {
      clearTimeout(receipt.retryTimer)
      receipt.retryTimer = undefined
    }
    startCancellationReceiptRetry(sessionID, receipt)
  }

  function startCancellationReceiptRetry(sessionID: string, receipt: CancellationReceipt): void {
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
          if (!receipt.settlementRequired) {
            receipt.reuse()
            if (cancellationReceipts.get(sessionID) === receipt) cancellationReceipts.delete(sessionID)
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
            startCancellationReceiptRetry(sessionID, receipt)
          }, 250)
          timer.unref()
          receipt.retryTimer = timer
        },
      )
  }

  export function cancellationReceipt(sessionID: string, directory?: string, owner?: AbortSignal) {
    const receipt = (owner && retainedCleanup.get(sessionID)?.get(owner)) ?? cancellationReceipts.get(sessionID)
    if (!receipt) return undefined
    if (directory !== undefined && receipt.directory !== directoryKey(directory)) return undefined
    if (owner !== undefined && receipt.owner !== owner) return undefined
    startCancellationReceiptRetry(sessionID, receipt)
    return receipt
  }

  export function joinCancellationSettlement(input: {
    sessionID: string
    directory: string
    owner?: AbortSignal
    settlementRequired: boolean
  }) {
    const retained = input.owner && retainedCleanup.get(input.sessionID)?.get(input.owner)
    if (retained && retained.directory === directoryKey(input.directory)) {
      startCancellationReceiptRetry(input.sessionID, retained)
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
      if (input.settlementRequired) {
        match.cancellationSettlementRequired = true
        receipt.settlementRequired = true
      }
    }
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
  }

  export function resume(sessionID: string, directory?: string) {
    if (cancellationReceipts.has(sessionID)) throw new BusyError(sessionID)
    const { promptState: s } = existingStateEntryForSession(sessionID, directory)
    if (!s?.[sessionID]) return
    if (s[sessionID].terminating) throw new BusyError(sessionID)

    return s[sessionID].abort.signal
  }

  function cancelMatch(
    sessionID: string,
    match: NonNullable<PromptState[string]>,
    options: { origin: ExecutionCancellationOrigin; settlementRequired?: boolean },
  ): CancellationReceipt {
    log.info("cancel", { sessionID })
    match.standby = undefined
    if (match.cancellation) {
      const receipt = cancellationReceipts.get(sessionID)
      if (receipt?.owner === match.abort.signal) {
        if (options.settlementRequired) {
          match.cancellationSettlementRequired = true
          receipt.settlementRequired = true
        }
        startCancellationReceiptRetry(sessionID, receipt)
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
    const occurrence = SessionStatus.executionOccurrence(sessionID)
    const inputMessageID =
      occurrence?.owner === match.abort.signal &&
      occurrence.status?.type !== "idle" &&
      occurrence.status?.type !== "terminal"
        ? occurrence.inputMessageID
        : undefined
    if (options.settlementRequired) match.cancellationSettlementRequired = true
    const generation = match.durableOwner.generation
    // Commit the instruction before an abort listener can release the owner.
    const stop = isOperatorSessionStop(error.origin, sessionID) || isTaskWideCancellationReason(error)
    SessionPromptOwner.beginInboxClose(sessionID, generation, stop ? "stop" : "finish", (db, executingID) => {
      if (executingID === inputMessageID) recordOperatorInputStop(db, sessionID, executingID, generation, error.origin)
    })
    const resourceSettlement = createFinishSignal()
    const reuseSettlement = createFinishSignal()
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
      reusable: Promise.all([resourceSettlement.finished.catch(() => undefined), reuseSettlement.finished]).then(
        () => undefined,
      ),
      reuse() {
        match.reuse()
        reuseSettlement.finish()
      },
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

  export function waitForOwnedFinish(sessionID: string, directory: string, owner: AbortSignal): Promise<void> {
    const receipt = retainedCleanup.get(sessionID)?.get(owner) ?? cancellationReceipts.get(sessionID)
    if (receipt?.directory === directoryKey(directory) && receipt.owner === owner) return receipt.finished
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (match?.abort.signal === owner) return match.finished
    return Promise.resolve()
  }

  export const TestHooks = {
    taskRootIngressSnapshot(rootSessionID: string) {
      const ownership = missionPublicationOwners.get(rootSessionID)
      return ownership ? { entries: ownership.entries.size, idleWaiters: ownership.idleWaiters.size } : undefined
    },
    promptResourceSnapshot(sessionID: string) {
      const entry = existingStateEntryBySessionID(sessionID)
      return {
        promptOwners: entry?.promptState[sessionID] ? 1 : 0,
        messageOwnerRegistries: entry?.promptState[sessionID]?.messageIDs ? 1 : 0,
        startReservations:
          (promptStartReservations.has(sessionID) ? 1 : 0) + (promptSettlementReservations.has(sessionID) ? 1 : 0),
        cancellationReceipts: (cancellationReceipts.has(sessionID) ? 1 : 0) + (retainedCleanup.get(sessionID)?.size ?? 0),
      }
    },
    isPromptTerminating(sessionID: string, directory?: string) {
      return Boolean(existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]?.terminating)
    },
  }

  // Keep the exact generation fenced for a subsequent cleanup attempt. A
  // process restart can also recover it through normal dead-owner admission.
  const pendingReleases = new Map<string, { authority: SessionPromptOwner.Authority; error: unknown; attempts: number }>()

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
    authority: SessionPromptOwner.Authority,
  ): Promise<number | undefined> {
    const deadline = Date.now() + 5000
    let attempts = 0
    while (true) {
      attempts += 1
      try {
        return SessionPromptOwner.releaseWithInboxWake(authority)
      } catch (error) {
        if (attempts >= 8 || Date.now() >= deadline || !retryableRelease(error, attempts)) {
          pendingReleases.set(authority.session_id, { authority, error, attempts })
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

  function releaseLocalResources(sessionID: string, match: PromptState[string], reason: unknown, errors: unknown[]) {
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

  function settleRelease(
    sessionID: string,
    match: PromptState[string] | undefined,
    errors: unknown[],
    worktreeReleaseError?: unknown,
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
      if (terminalError && errors.length === 1 && worktreeReleaseError !== undefined) {
        receipt.retryCleanup = async () => {
          await releaseManagedWorktreeSessionOwner(match.worktreeOwnerAuthority)
        }
        startCancellationReceiptRetry(sessionID, receipt)
      } else {
        receipt.settle(terminalError)
      }
    }
    if (!terminalError && match) {
      if (!receipt || !receipt.settlementRequired) {
        match.reuse()
        if (receipt?.owner === match.abort.signal) {
          receipt.reuse()
          cancellationReceipts.delete(sessionID)
        }
      }
    }
    if (match && pendingReleases.has(sessionID)) {
      // Wake admission waiters so they can observe or retry the retained
      // generation instead of waiting on a permanently failed receipt.
      match.reuse()
      if (receipt?.owner === match.abort.signal && !receipt.settlementRequired) receipt.reuse()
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
    if (match) {
      beginTermination(input.sessionID, match.abort.signal, key)
      match.terminating = "releasing"
    }
    let through = 0
    const errors: unknown[] = []
    let worktreeReleaseError: unknown
    if (match && key !== undefined) {
      releaseLocalResources(input.sessionID, match, input.reason ?? new SessionPromptLoopFinishedError(input.sessionID), errors)
      try {
        await releaseManagedWorktreeSessionOwner(match.worktreeOwnerAuthority)
      } catch (releaseError) {
        worktreeReleaseError = releaseError
        errors.push(releaseError)
      }
      const durableOwnerRelease = await releaseDurableOwnerUntilSettled(match.durableOwner).catch(error => {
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
    const terminalError = settleRelease(input.sessionID, match, errors, worktreeReleaseError)
    return { terminalError, wake: through && key ? { directory: key, through } : undefined }
  }

  export async function finish(sessionID: string, abort?: AbortSignal, directory?: string, reason?: unknown) {
    const retained = pendingReleases.get(sessionID)
    if (retained && !abort) {
      if (directory && directoryKey(directory) !== directoryKey(retained.authority.directory)) return false
      const through = await releaseDurableOwnerUntilSettled(retained.authority)
      if (pendingReleases.get(sessionID) !== retained) return false
      pendingReleases.delete(sessionID)
      const receipt = cancellationReceipts.get(sessionID)
      if (receipt && receipt.outcome === "failed") {
        receipt.outcome = "succeeded"
        if (!receipt.settlementRequired) cancellationReceipts.delete(sessionID)
      }
      if (through) {
        const SessionInboxRunner = await inboxExecution.get().runner()
        return SessionInboxRunner.wakeReleased(sessionID, retained.authority.directory, through)
      }
      return false
    }
    const release = await terminatePromptResources({ sessionID, abort, directory, reason })
    let resumed = false
    if (release?.wake) {
      // Deleting the durable owner already consumed this generation's wake.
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

  function callbackMatchesResult(
    callback: PromptState[string]["callbacks"][number],
    result: Message.WithParts,
    resultMode: ResultMode,
    summaryControlID?: string,
  ): boolean {
    if (callback.resultMode !== resultMode) return false
    if (resultMode === "summary") return callback.summaryControlID === summaryControlID
    return (
      result.info.role === "assistant" &&
      (callback.replyToMessageID === undefined || Message.acceptsInputMessage(result.info, callback.replyToMessageID))
    )
  }

  export function hasCallbacksBeyondResult(
    sessionID: string,
    result: Message.WithParts,
    directory: string | undefined,
    resultMode: ResultMode,
    summaryControlID?: string,
  ): boolean {
    const s = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    return s?.callbacks.some((callback) => !callbackMatchesResult(callback, result, resultMode, summaryControlID)) ?? false
  }

  export function flushCallbacks(
    sessionID: string,
    result: Message.WithParts,
    directory?: string,
    resultMode: ResultMode = "reply",
    summaryControlID?: string,
  ): number {
    const s = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (!s) return 0
    s.timeUpdated = Date.now()
    const matches = (callback: (typeof s.callbacks)[number]) =>
      callbackMatchesResult(callback, result, resultMode, summaryControlID)
    const [matching, remaining] = partition(s.callbacks, matches)
    s.callbacks = remaining
    for (const callback of matching) callback.resolve(result)
    return matching.length
  }

  export function rejectAttachedCallbacks(
    sessionID: string,
    error: unknown,
    directory: string | undefined,
    resultMode: ResultMode,
    replyToMessageID: string | undefined,
    summaryControlID?: string,
  ): number {
    const s = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (!s) return 0
    const matches = (callback: (typeof s.callbacks)[number]) =>
      callback.resultMode === resultMode &&
      callback.replyToMessageID === replyToMessageID &&
      callback.summaryControlID === summaryControlID
    const [matching, remaining] = partition(s.callbacks, matches)
    s.callbacks = remaining
    for (const callback of matching) callback.reject(error)
    return matching.length
  }
}
