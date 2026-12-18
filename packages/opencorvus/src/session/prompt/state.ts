import { Instance } from "../../project/instance"
import { Log } from "../../util/log"
import { Filesystem } from "../../util/filesystem"
import { Message } from "../message"
import { recordOperatorInputStop } from "../completed-reply"
import { SessionStatus } from "../status"
import {
  ExecutionCancellationError,
  cancellationReasonText,
  createExecutionCancellationOrigin,
  isExecutionCancellationError,
  type ExecutionCancellationOrigin,
} from "./cancellation"
import { AsyncLocalStorage } from "node:async_hooks"
import { WorktreeOwnershipCriticalSection } from "@/worktree/ownership-critical-section"
import {
  releaseManagedWorktreeSessionOwner,
  type ManagedWorktreeSessionOwnerAuthority,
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
  export type ResultMode = "reply" | "summary"

  class BusyError extends Error {
    constructor(public readonly sessionID: string) {
      super(`Session ${sessionID} is busy`)
      this.name = "BusyError"
    }
  }

  // Sessions manage their exact prompt controller via explicit cancel(sessionID).
  type PromptState = Record<
    string,
    {
      abort: AbortController
      callbacks: {
        resolve(input: Message.WithParts): void
        reject(reason?: any): void
        resultMode: ResultMode
        replyToMessageID?: string
        summaryControlID?: string
      }[]
      finished: Promise<void>
      finish(error?: unknown): void
      reusable: Promise<void>
      reuse(): void
      terminating?: "closing" | "releasing"
      cancellationSettlementRequired?: boolean
      timeCreated: number
      timeUpdated: number
      timeCancelled?: number
      cancellation?: ExecutionCancellationError
      durableOwner: SessionPromptOwner.Authority
      directoryOwnership: Disposable
      ownerLifecycle?: Disposable
      worktreeOwnerAuthority: ManagedWorktreeSessionOwnerAuthority
    }
  >

  function createPromptState(): PromptState {
    return {}
  }

  function createFinishSignal() {
    let settle!: (error?: unknown) => void
    const finished = new Promise<void>((resolve, reject) => {
      settle = (error) => (error === undefined ? resolve() : reject(error))
    })
    void finished.catch(() => undefined)
    return { finished, finish: settle }
  }

  const statesByDirectory = new Map<string, PromptState>()
  const sessionDirectoryIndex = new Map<string, string>()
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
    retryTimer?: ReturnType<typeof setTimeout>
  }
  const cancellationReceipts = new Map<string, CancellationReceipt>()
  let processSettlementGate: symbol | undefined
  const messageOwnersBySession = new Map<string, { owners: Map<string, AbortSignal>; latestMessageID?: string }>()
  const taskRootIngressOwners = new Map<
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
  const rootSessionProcessShutdownHandoffs = new Map<string, Set<symbol>>()
  const promptStartReservations = new Map<string, symbol>()
  const promptSettlementReservations = new Map<string, { token: symbol; owner?: AbortSignal }>()
  type OwnerCapture = (owner: AbortSignal, startedOwner: boolean, generation: string) => void
  const promptOwnerCapture = new AsyncLocalStorage<{
    sessionID: string
    capture: OwnerCapture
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
    captureFor(sessionID)?.capture(entry.abort.signal, startedOwner, entry.durableOwner.generation)
  }

  function directoryKey(directory?: string) {
    return Filesystem.resolve(directory ?? Instance.directory)
  }

  function stateEntry(directory?: string) {
    const key = directoryKey(directory)
    let promptState = statesByDirectory.get(key)
    if (!promptState) {
      promptState = createPromptState()
      statesByDirectory.set(key, promptState)
    }
    return { key, promptState }
  }

  function existingStateEntry(directory?: string) {
    const key = directoryKey(directory)
    return { key, promptState: statesByDirectory.get(key) }
  }

  function existingStateEntryBySessionID(sessionID: string) {
    const key = sessionDirectoryIndex.get(sessionID)
    if (key === undefined) return undefined
    const promptState = statesByDirectory.get(key)
    return promptState?.[sessionID] ? { key, promptState } : undefined
  }

  function existingStateEntryByAbort(sessionID: string, abort: AbortSignal) {
    const entry = existingStateEntryBySessionID(sessionID)
    return entry?.promptState[sessionID]?.abort.signal === abort ? entry : undefined
  }

  function existingStateEntryForSession(sessionID: string, directory?: string) {
    if (directory !== undefined) return existingStateEntry(directory)
    return existingStateEntryBySessionID(sessionID) ?? { key: undefined, promptState: undefined }
  }

  function deleteDirectoryIfEmpty(key: string, promptState: PromptState) {
    if (Object.keys(promptState).length === 0 && statesByDirectory.get(key) === promptState) {
      statesByDirectory.delete(key)
    }
  }

  export function state(directory?: string) {
    return stateEntry(directory).promptState
  }

  export function assertNoOwnedPrompt(sessionID: string) {
    if (existingStateEntryBySessionID(sessionID)) throw new BusyError(sessionID)
  }

  type StartAdmission =
    | { type: "owner"; abort: AbortSignal }
    | { type: "local"; authority: SessionPromptOwner.Authority }
    | { type: "peer"; authority: SessionPromptOwner.Authority }

  function admitStart(sessionID: string, directory?: string, inboxWake?: SessionPromptOwner.InboxWake): StartAdmission {
    if (processSettlementGate) throw new Error("Cannot start a Session prompt during runtime settlement")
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
    const releaseDurableAdmission = (cause: unknown): never => {
      try {
        if (!SessionPromptOwner.release(durableAdmission.authority)) {
          throw new Error(`Session ${sessionID} prompt owner generation changed during failed local admission`)
        }
      } catch (releaseError) {
        throw new AggregateError(
          [cause, releaseError],
          `Session ${sessionID} failed local prompt admission and durable owner cleanup`,
        )
      }
      throw cause
    }
    const directoryOwnership = (() => {
      try {
        return WorktreeOwnershipCriticalSection.acquire(key)
      } catch (error) {
        deleteDirectoryIfEmpty(key, s)
        return releaseDurableAdmission(error)
      }
    })()
    const controller = new AbortController()
    const finished = createFinishSignal()
    const settlement = createFinishSignal()
    const now = Date.now()
    s[sessionID] = {
      abort: controller,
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
    messageOwnersBySession.set(sessionID, { owners: new Map() })
    try {
      SessionStatus.beginPromptGeneration(sessionID, controller.signal)
      s[sessionID]!.ownerLifecycle = capture?.lifecycle?.(controller.signal)
    } catch (error) {
      const cleanupErrors: unknown[] = [error]
      try {
        s[sessionID]?.ownerLifecycle?.[Symbol.dispose]()
      } catch (lifecycleError) {
        cleanupErrors.push(lifecycleError)
      }
      SessionStatus.finishPromptGeneration(sessionID, controller.signal)
      delete s[sessionID]
      if (sessionDirectoryIndex.get(sessionID) === key) sessionDirectoryIndex.delete(sessionID)
      messageOwnersBySession.delete(sessionID)
      deleteDirectoryIfEmpty(key, s)
      try {
        directoryOwnership[Symbol.dispose]()
      } catch (releaseError) {
        cleanupErrors.push(releaseError)
      }
      releaseDurableAdmission(
        cleanupErrors.length === 1
          ? error
          : new AggregateError(cleanupErrors, `Session ${sessionID} failed prompt admission cleanup`),
      )
    }
    publishPromptOwnerCapture(sessionID, s[sessionID]!, true)
    return { type: "owner", abort: controller.signal }
  }

  export function start(sessionID: string, directory?: string) {
    const admission = admitStart(sessionID, directory)
    return admission.type === "owner" ? admission.abort : undefined
  }

  /** A completed turn may still own an idle loop that will accept its next input. */
  export function claimPromptStartReservation(sessionID: string): Disposable {
    if (processSettlementGate) throw new Error("Cannot reserve a Session prompt start during runtime settlement")
    const existing = existingStateEntryBySessionID(sessionID)?.promptState[sessionID]
    if (
      existing?.terminating ||
      existing?.abort.signal.aborted ||
      SessionStatus.isActive(sessionID) ||
      promptStartReservations.has(sessionID) ||
      promptSettlementReservations.has(sessionID) ||
      SessionPromptOwner.livePeer(sessionID)
    ) {
      throw new BusyError(sessionID)
    }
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
    SessionPromptOwner.setExecutionInput(match.durableOwner, inputMessageID)
  }

  export function enterStandby(sessionID: string, owner: AbortSignal) {
    const match = existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]
    if (match && !match.terminating && !owner.aborted) SessionPromptOwner.setExecutionInput(match.durableOwner, null)
    SessionStatus.clearContinuingPromptGeneration(sessionID, owner)
    return SessionStatus.set(sessionID, { type: "idle" }, { promptGenerationOwner: owner })
  }

  export function bindMessageOwner(sessionID: string, messageID: string, owner: AbortSignal): void {
    const active = existingStateEntryByAbort(sessionID, owner)?.promptState[sessionID]
    if (!active) throw new Error(`Session ${sessionID} cannot bind message ${messageID} to an inactive prompt owner`)
    const messageOwners = messageOwnersBySession.get(sessionID)
    if (!messageOwners) throw new Error(`Session ${sessionID} prompt message-owner registry is missing`)
    messageOwners.owners.set(messageID, owner)
    messageOwners.latestMessageID = messageID
  }

  export function messageOwner(sessionID: string, messageID: string): AbortSignal | undefined {
    return messageOwnersBySession.get(sessionID)?.owners.get(messageID)
  }

  export function latestMessageID(sessionID: string, owner: AbortSignal): string | undefined {
    const messageOwners = messageOwnersBySession.get(sessionID)
    if (!messageOwners) return undefined
    return messageOwners.latestMessageID && messageOwners.owners.get(messageOwners.latestMessageID) === owner
      ? messageOwners.latestMessageID
      : undefined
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
    if (!match.terminating && !match.cancellation) SessionPromptOwner.beginInboxClose(sessionID, match.durableOwner.generation)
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
    while (true) {
      const match = existingStateEntryForSession(input.sessionID, input.directory).promptState?.[input.sessionID]
      if (match?.terminating) {
        await match.reusable
        continue
      }
      const receipt = cancellationReceipts.get(input.sessionID)
      if (
        receipt?.directory === directoryKey(input.directory) &&
        !(!input.resumeExisting && hasAdoptableRetainedCleanup(receipt))
      ) {
        // A retained-cleanup receipt must reach start(), which adopts it and
        // re-attempts the release; waiting on it here would park this entry
        // until a background retry happens to succeed.
        await receipt.reusable
        continue
      }
      if (!input.resumeExisting) {
        const admission = admitStart(input.sessionID, input.directory, input.inboxWake)
        if (admission.type === "peer" || (input.inboxWake && admission.type === "local")) {
          return { existingOwner: admission.authority }
        }
        // A local attachment skips acquire(). Check its own wake before
        // acknowledging activation, without rebinding the owner's lifecycle.
        const preflight = captureFor(input.sessionID)?.preflight
        if (admission.type === "local" && preflight) {
          Database.immediateTransaction(db => {
            SessionPromptOwner.requireGenerationInTransaction(db, input.sessionID, admission.authority.generation)
            preflight(db)
          })
        }
        const abort = admission.type === "owner" ? admission.abort : undefined
        return {
          abort,
          startedOwner: admission.type === "owner",
          firstResult: attach(
            input.sessionID,
            input.directory,
            input.resultMode,
            input.replyToMessageID,
            input.summaryControlID,
            admission.type === "local" ? input.waitSignal : undefined,
          ),
        }
      }
      const abort = resume(input.sessionID, input.directory)
      return {
        abort,
        startedOwner: false,
        firstResult: attach(
          input.sessionID,
          input.directory,
          input.resultMode,
          input.replyToMessageID,
          input.summaryControlID,
        ),
      }
    }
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

  export function hasTaskRootIngressOwner(rootSessionID: string, ingressID: string): boolean {
    return taskRootIngressOwners.get(rootSessionID)?.entries.has(ingressID) === true
  }

  /**
   * Wait for the current physical owner of one durable wake identity to
   * settle. Callers may then re-evaluate durable state before deciding
   * whether the same wake still requires a different delivery phase.
   */
  export async function waitForRootWakeSettlement(rootSessionID: string, wakeID: string): Promise<void> {
    const execution = taskRootIngressOwners.get(rootSessionID)?.entries.get(wakeID)
    if (!execution) return
    await execution.catch(() => undefined)
  }

  /**
   * Preserve one physical writer for persisted Task ingress within a root
   * Session. The durable ingress ID is supplied by the caller; this owner
   * chain does not rank work or decide whether another Task may execute.
   */
  export function runTaskRootIngress<T>(input: {
    rootSessionID: string
    wakeID: string
    run: (signal: AbortSignal) => Promise<T>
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
    let ownership = taskRootIngressOwners.get(input.rootSessionID)
    if (!ownership) {
      ownership = {
        tail: Promise.resolve(),
        entries: new Map(),
        controllers: new Map(),
        idleWaiters: new Set(),
      }
      taskRootIngressOwners.set(input.rootSessionID, ownership)
    }
    const existing = ownership.entries.get(input.wakeID)
    if (existing) return existing as Promise<T>

    const controller = new AbortController()
    ownership.controllers.set(input.wakeID, controller)
    const execution = ownership.tail
      .catch(() => undefined)
      .then(async () => {
        if (controller.signal.aborted) {
          if (!isExecutionCancellationError(controller.signal.reason)) {
            throw new Error(`Root Session wake ${input.wakeID} has an untyped cancellation reason`)
          }
          throw controller.signal.reason
        }
        return await input.run(controller.signal)
      })
    ownership.entries.set(input.wakeID, execution)
    ownership.tail = execution.then(
      () => undefined,
      () => undefined,
    )
    void execution
      .finally(() => {
        const current = taskRootIngressOwners.get(input.rootSessionID)
        if (!current || current.entries.get(input.wakeID) !== execution) return
        current.entries.delete(input.wakeID)
        current.controllers.delete(input.wakeID)
        if (current.entries.size > 0) return
        taskRootIngressOwners.delete(input.rootSessionID)
        for (const resolve of current.idleWaiters) resolve()
        current.idleWaiters.clear()
      })
      .catch(() => undefined)
    return execution
  }

  export function cancelTaskRootIngresses(rootSessionID: string, origin: RootSessionDestructiveOrigin): number {
    const ownership = taskRootIngressOwners.get(rootSessionID)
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

  /**
   * Process shutdown is the one destructive lifecycle that must leave its
   * durable Task wake for the replacement process. Keep that policy separate
   * from cancel/delete/archive/rewind scopes, whose concurrent wakes retain
   * their existing rejection semantics.
   */
  export function beginRootSessionProcessShutdownHandoff(
    rootSessionID: string,
    origin: RootSessionDestructiveOrigin,
  ): {
    cancelledWakes: number
    close(): void
  } {
    const destructive = beginRootSessionDestructiveScope(rootSessionID, origin)
    const token = Symbol(rootSessionID)
    const handoffs = rootSessionProcessShutdownHandoffs.get(rootSessionID) ?? new Set<symbol>()
    handoffs.add(token)
    rootSessionProcessShutdownHandoffs.set(rootSessionID, handoffs)
    let closed = false
    return {
      cancelledWakes: destructive.cancelledWakes,
      close() {
        if (closed) return
        closed = true
        const current = rootSessionProcessShutdownHandoffs.get(rootSessionID)
        current?.delete(token)
        if (current?.size === 0) rootSessionProcessShutdownHandoffs.delete(rootSessionID)
        destructive.close()
      },
    }
  }

  export function isRootSessionProcessShutdownHandoffActive(rootSessionID: string): boolean {
    return (rootSessionProcessShutdownHandoffs.get(rootSessionID)?.size ?? 0) > 0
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
    let remaining = taskRootIngressOwners.get(rootSessionID)?.entries.size ?? 0
    if (remaining === 0) return
    let inactiveAt = Date.now() + inactivityTimeoutMs
    const pollMs = Math.min(250, Math.max(25, Math.floor(inactivityTimeoutMs / 10)))
    while (remaining > 0) {
      const ownership = taskRootIngressOwners.get(rootSessionID)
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
      const next = taskRootIngressOwners.get(rootSessionID)?.entries.size ?? 0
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

  export function hasGeneration(sessionID: string): boolean {
    return messageOwnersBySession.has(sessionID)
  }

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
    cancellationReceipts.delete(sessionID)
    if (receipt.retryTimer) {
      clearTimeout(receipt.retryTimer)
      receipt.retryTimer = undefined
    }
    startCancellationReceiptRetry(sessionID, receipt)
  }

  function startCancellationReceiptRetry(sessionID: string, receipt: CancellationReceipt): void {
    if (receipt.outcome !== "failed" || !receipt.retryCleanup || receipt.retryRunning || receipt.retryTimer) return
    const retry = receipt.retryCleanup
    receipt.outcome = "pending"
    receipt.retryRunning = true
    void Promise.resolve()
      .then(retry)
      .then(
        () => {
          receipt.retryRunning = false
          receipt.outcome = "succeeded"
          receipt.retryCleanup = undefined
          receipt.settle()
          if (!receipt.settlementRequired) {
            receipt.reuse()
            if (cancellationReceipts.get(sessionID) === receipt) cancellationReceipts.delete(sessionID)
          }
        },
        () => {
          receipt.retryRunning = false
          receipt.outcome = "failed"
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
    const receipt = cancellationReceipts.get(sessionID)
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
    directory: string | undefined,
    match: NonNullable<PromptState[string]>,
    options: { origin: ExecutionCancellationOrigin; settlementRequired?: boolean },
  ): CancellationReceipt {
    log.info("cancel", { sessionID })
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
    SessionPromptOwner.beginInboxClose(sessionID, generation, (db, executingID) => {
      if (executingID === inputMessageID) recordOperatorInputStop(db, sessionID, executingID, generation, error.origin)
    })
    match.cancellation = error
    const resourceSettlement = createFinishSignal()
    const reuseSettlement = createFinishSignal()
    const receipt: CancellationReceipt = {
      directory: directoryKey(directory),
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
    return cancelMatch(sessionID, directory, match, options)
  }

  export function cancelOwned(
    sessionID: string,
    directory: string | undefined,
    owner: AbortSignal,
    options: { origin: ExecutionCancellationOrigin; settlementRequired?: boolean },
  ): CancellationReceipt | undefined {
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (!match || match.abort.signal !== owner) return undefined
    return cancelMatch(sessionID, directory, match, options)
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
    const receipt = cancellationReceipts.get(sessionID)
    if (receipt?.directory === directoryKey(directory) && receipt.owner === owner) return receipt.finished
    const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
    if (match?.abort.signal === owner) return match.finished
    return Promise.resolve()
  }

  export const TestHooks = {
    taskRootIngressSnapshot(rootSessionID: string) {
      const ownership = taskRootIngressOwners.get(rootSessionID)
      return ownership ? { entries: ownership.entries.size, idleWaiters: ownership.idleWaiters.size } : undefined
    },
    promptResourceSnapshot(sessionID: string) {
      const entry = existingStateEntryBySessionID(sessionID)
      return {
        promptOwners: entry?.promptState[sessionID] ? 1 : 0,
        messageOwnerRegistries: messageOwnersBySession.has(sessionID) ? 1 : 0,
        startReservations:
          (promptStartReservations.has(sessionID) ? 1 : 0) + (promptSettlementReservations.has(sessionID) ? 1 : 0),
        cancellationReceipts: cancellationReceipts.has(sessionID) ? 1 : 0,
      }
    },
    isPromptTerminating(sessionID: string, directory?: string) {
      return Boolean(existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]?.terminating)
    },
  }

  async function releaseDurableOwnerUntilSettled(
    authority: SessionPromptOwner.Authority,
  ): Promise<number | undefined> {
    let attempts = 0
    while (true) {
      attempts += 1
      try {
        return SessionPromptOwner.releaseWithInboxWake(authority)
      } catch (error) {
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
    try {
      if (match && key !== undefined) {
        const error = input.reason ?? new SessionPromptLoopFinishedError(input.sessionID)
        for (const callback of match.callbacks) {
          try {
            callback.reject(error)
          } catch (callbackError) {
            errors.push(callbackError)
          }
        }
        match.callbacks = []
        try {
          SessionStatus.finishPromptGeneration(input.sessionID, match.abort.signal)
        } catch (statusError) {
          errors.push(statusError)
        }
      }
    } finally {
      if (match && key !== undefined) {
        try {
          match.ownerLifecycle?.[Symbol.dispose]()
        } catch (lifecycleError) {
          errors.push(lifecycleError)
        }
        try {
          match.directoryOwnership[Symbol.dispose]()
        } catch (ownershipError) {
          errors.push(ownershipError)
        }
        try {
          await releaseManagedWorktreeSessionOwner(match.worktreeOwnerAuthority)
        } catch (releaseError) {
          worktreeReleaseError = releaseError
          errors.push(releaseError)
        }
        const durableOwnerRelease = await releaseDurableOwnerUntilSettled(match.durableOwner)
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
      messageOwnersBySession.delete(input.sessionID)
    }
    const terminalError =
      errors.length === 1
        ? errors[0]
        : errors.length > 1
          ? new AggregateError(errors, `Failed to terminate prompt resources for ${input.sessionID}`)
          : undefined
    const receipt = match ? cancellationReceipts.get(input.sessionID) : undefined
    if (receipt && match && receipt.owner === match.abort.signal) {
      receipt.outcome = terminalError ? "failed" : "succeeded"
      if (terminalError && errors.length === 1 && worktreeReleaseError !== undefined) {
        receipt.retryCleanup = async () => {
          await releaseManagedWorktreeSessionOwner(match.worktreeOwnerAuthority)
        }
        startCancellationReceiptRetry(input.sessionID, receipt)
      } else {
        receipt.settle(terminalError)
      }
    }
    if (!terminalError && match) {
      if (!receipt || !receipt.settlementRequired) {
        match.reuse()
        if (receipt?.owner === match.abort.signal) {
          receipt.reuse()
          cancellationReceipts.delete(input.sessionID)
        }
      }
    }
    match?.finish(terminalError)
    if (terminalError) throw terminalError
    if (through && key) return { directory: key, through }
  }

  export async function finish(sessionID: string, abort?: AbortSignal, directory?: string, reason?: unknown) {
    const wake = await terminatePromptResources({ sessionID, abort, directory, reason })
    if (!wake) return false
    const { SessionInboxRunner } = await import("../inbox-runner")
    return SessionInboxRunner.wakeReleased(sessionID, wake.directory, wake.through)
  }

  export async function release(sessionID: string, directory?: string): Promise<void> {
    await terminatePromptResources({ sessionID, directory })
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
    const matching = s.callbacks.filter(matches)
    s.callbacks = s.callbacks.filter((callback) => !matches(callback))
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
    const matching = s.callbacks.filter(matches)
    s.callbacks = s.callbacks.filter((callback) => !matches(callback))
    for (const callback of matching) callback.reject(error)
    return matching.length
  }
}
