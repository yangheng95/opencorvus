import { sessionExecution } from "@/application/execution"

import { Bus } from "@/bus"

import { notifySubagentStop } from "@/hooks/runtime"
import { Identifier } from "@/id/id"
import { ProjectInstanceContext } from "@/project/instance-context"
import { DEFAULT_SUBAGENT_WAIT_MS, MAX_SUBAGENT_WAIT_MS } from "./harness-protocol"
import { createInstanceState } from "@/project/instance-state"
import { Session } from "@/session"
import { isCompletedReplyToUserMessage } from "@/session/completed-reply"
import { Message } from "@/session/message"

import {
  cancellationReasonText,
  createExecutionCancellationOrigin,
  ExecutionCancellationError,
  isExecutionCancellationError,
  isTaskWideCancellationReason,
  type ExecutionCancellationOrigin,
} from "@/session/prompt/cancellation"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
import { readSessionTerminalReceipt } from "@/session/terminal-receipt"
import { SessionWakeHub } from "@/session/wake-hub"
import { Database, NotFoundError, and, eq, inArray, sql } from "@/storage/db"
import { abortAfterAny, awaitWithAbort } from "@/util/abort"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { Log } from "@/util/log"
import { AgentRunError, buildHardErrorFromFinalMessage } from "./run-error"
import {
  type SubagentStreamError,
  type SubagentSessionTarget,
  type SubagentCancellationFallback,
  type SubagentCancelSessionFn,
  type SubagentCancelOptions,
  type SubagentAbortBridge,
  type SubagentPromptReceiptAuthority,
  type SubagentTurnOutcome,
  type TurnReceipt,
  type SubagentRunHandle,
  type SubagentTurnExecutionInput,
  type SubagentSpawnInput,
  type SubagentResumeInput,
  type SubagentForkInput,
  type ManagedSubagentRunStatus,
  type ManagedSubagentRunSnapshot,
  type ManagedSubagentEntry,
  MAX_MANAGED_RUNS_PER_PARENT,
  handoffText,
  emptyHandoffError,
  delegationFlags,
  type RunActivity,
  type ObservedRun,
  readPersistedManagedRuns,
} from "./subagent-history"
export {
  type SubagentStreamError,
  type SubagentSessionTarget,
  type SubagentCancellationFallback,
  type SubagentCancelSessionFn,
  type SubagentCancelOptions,
  type SubagentAbortBridge,
  type SubagentPromptReceiptAuthority,
  type SubagentTurnOutcome,
  type SubagentRunHandle,
  type SubagentTurnExecutionInput,
  type SubagentSpawnInput,
  type SubagentResumeInput,
  type SubagentForkInput,
  type ManagedSubagentRunStatus,
  type ManagedSubagentRunSnapshot,
} from "./subagent-history"

const log = Log.create({ service: "runtime.subagent" })

const MAX_TRACKED_PARENTS = 256

async function defaultCancelSession(input: {
  session: SubagentSessionTarget
  origin: ExecutionCancellationOrigin
}): Promise<void> {
  const SessionPrompt = await sessionExecution.get().prompt()
  SessionPrompt.cancel(input.session.id, input.session.directory, input.origin)
}

export namespace SubagentRuntime {
  /**
   * Resolves a canonical `ExecutionCancellationOrigin` targeting `targetSessionID`.
   * Preserves an upstream `ExecutionCancellationError`'s structured origin when
   * present, and lazily caches a single fallback origin when the signal carried
   * an untyped abort reason.
   */
  export function createCancellationOriginResolver(input: {
    signal?: AbortSignal
    targetSessionID: string
    fallback: SubagentCancellationFallback
  }): () => ExecutionCancellationOrigin {
    let cachedFallback: ExecutionCancellationOrigin | undefined
    return () => resolveCancellationOrigin(input.signal?.reason, input.targetSessionID, input.fallback, () => {
      cachedFallback ??= createExecutionCancellationOrigin({
        ...input.fallback,
        targetSessionID: input.targetSessionID,
      })
      return cachedFallback
    })
  }

  export function resolveCancellationOrigin(
    reason: unknown,
    targetSessionID: string,
    fallback: SubagentCancellationFallback,
    fallbackFactory?: () => ExecutionCancellationOrigin,
  ): ExecutionCancellationOrigin {
    if (isExecutionCancellationError(reason)) {
      return { ...reason.origin, targetSessionID }
    }
    if (fallbackFactory) return fallbackFactory()
    return createExecutionCancellationOrigin({
      ...fallback,
      targetSessionID,
    })
  }

  /**
   * Single canonical subscriber for `Session.Event.Error` that unwraps
   * `NamedError` payloads (`error.data.message ?? error.message`) so callers
   * never lose the underlying provider/stream fault message.
   */
  export function subscribeSessionStreamErrors(input: {
    sessionID: string
    agentID?: string
    onError: (error: SubagentStreamError) => void
  }): () => void {
    return Bus.subscribe(Session.Event.Error, (evt) => {
      const props = evt.properties as {
        sessionID: string
        streamRequest?: { agentID: string }
        error: { name?: string; message?: string; data?: { message?: string } }
      }
      if (props.sessionID !== input.sessionID) return
      if (input.agentID && props.streamRequest && props.streamRequest.agentID !== input.agentID) return
      const reason = props.error?.data?.message ?? props.error?.message ?? "unknown session error"
      input.onError({ reason, name: props.error?.name })
    })
  }

  /**
   * Verifies that a settled final assistant message carries its prompt
   * generation receipt when the session still owns an active generation.
   */
  export function verifyPromptGenerationOwner(input: {
    sessionID: string
    finalMessageID: string
    authority: SubagentPromptReceiptAuthority
    label?: string
  }): AbortSignal | undefined {
    const owner = input.authority.messageOwner(input.sessionID, input.finalMessageID)
    if (!owner && input.authority.hasGeneration(input.sessionID)) {
      const subject = input.label ?? `Session ${input.sessionID}`
      throw new Error(`${subject} final message ${input.finalMessageID} has no prompt generation receipt`)
    }
    return owner
  }

  /** Keep the exact text of each nonblank handoff part, including code indentation. */
  export function extractTextHandoff(message: Message.WithParts): string {
    return handoffText(message.parts.flatMap((part) => part.type === "text" ? [part.text] : []))
  }

  /**
   * Cancels either the single target session or (when `cascade` is true) its
   * entire descendant tree bottom-up so children settle before their parent.
   */
  export async function cancel(input: SubagentCancelOptions): Promise<void> {
    const cancelFn = input.cancelSession ?? defaultCancelSession
    const targets = input.cascade && input.projectID
      ? Session.promptTreeInProject({ sessionID: input.session.id, projectID: input.projectID }).promptSessions.reverse()
      : [input.session]
    const failures: unknown[] = []
    for (const session of targets) {
      try {
        await cancelFn({
          session,
          origin: { ...input.origin, targetSessionID: session.id },
          cascaded: input.cascade === true,
        })
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, "Subagent cancellation failed")
  }

  /**
   * Bridges an upstream `AbortSignal` onto a target session with strict
   * transient-vs-cascading cancellation isolation and deterministic cleanup.
   */
  export function bridgeAbortSignal(input: {
    signal?: AbortSignal
    session: SubagentSessionTarget
    projectID?: string
    cascadePolicy?: "never" | "always" | "task-wide-only"
    resolveOrigin: () => ExecutionCancellationOrigin
    cancelSession?: SubagentCancelSessionFn
  }): SubagentAbortBridge {
    const cascadePolicy = input.cascadePolicy ?? "never"
    const signal = input.signal && AbortSignal.any([input.signal])
    let cancellation: Promise<void> | undefined
    const requestCancellation = async () => {
      const shouldCascade =
        cascadePolicy === "always"
          ? true
          : cascadePolicy === "task-wide-only"
            ? isTaskWideCancellationReason(signal?.reason)
            : false
      await cancel({
        session: input.session,
        origin: input.resolveOrigin(),
        cascade: shouldCascade,
        projectID: input.projectID,
        cancelSession: input.cancelSession,
      })
    }
    const trigger = () => cancellation ??= requestCancellation()
    const listener = () => {
      void trigger().catch(error => log.warn("subagent cancellation failed", { sessionID: input.session.id, error }))
    }
    if (signal?.aborted) listener()
    else signal?.addEventListener("abort", listener, { once: true })
    const dispose = () => signal?.removeEventListener("abort", listener)
    return {
      dispose,
      trigger,
      [Symbol.dispose]: dispose,
    }
  }

  async function executeTurnOnSession(
    session: Session.Info,
    messageID: string,
    receipt: TurnReceipt,
    input: SubagentTurnExecutionInput & { signal: AbortSignal },
    cancelOrigin: () => ExecutionCancellationOrigin,
  ): Promise<SubagentTurnOutcome> {
    const SessionPrompt = await sessionExecution.get().prompt()
    const streamErrors: SubagentStreamError[] = []
    const errorUnsub = subscribeSessionStreamErrors({
      sessionID: session.id,
      agentID: input.agent,
      onError: (err) => streamErrors.push(err),
    })
    const { signal } = input
    let promptGenerationOwner: AbortSignal | undefined
    let executionInputID: string | undefined
    let completed: SubagentTurnOutcome | undefined
    try {
      input.onSessionStarted?.(session)
      signal.throwIfAborted()
      const runPrompt = async () => {
        signal.throwIfAborted()
        using _bridge = bridgeAbortSignal({ signal, session, resolveOrigin: cancelOrigin })
        return await SessionPrompt.prompt({
          sessionID: session.id,
          messageID,
          model: input.model,
          agent: input.agent,
          author: input.author ?? input.agent,
          ...(input.tools ? { tools: { ...input.tools } } : {}),
          parts: [{ type: "text", text: input.promptText }],
        }, {
          signal,
          beforeVisibilityEffects(created) {
            // Own the committed input even if the subsequent Part read fails.
            Database.effect(() => {
              receipt.time.created = created
              executionInputID = messageID
            })
          },
        })
      }
      const execute = () => SessionPrompt.withPromptOwnerCapture(session.id, (owner, _started, generation) => {
        promptGenerationOwner = owner
        receipt.promptGeneration = generation
      }, runPrompt)
      const result = input.withExecutionContext ? await input.withExecutionContext(execute) : await execute()
      if (
        result.info.role !== "assistant" || result.info.sessionID !== session.id ||
        !Message.acceptsInputMessage(result.info, messageID)
      ) {
        throw new AgentRunError(session.kind, `${input.agent} returned a Message outside its child assistant reply`)
      }
      // A correction can own the last model step while the handoff still answers the original brief.
      executionInputID = result.info.parentID
      const finalMessageID = result.info.id
      receipt.finalMessageID = finalMessageID
      receipt.time.completed = result.info.time.completed
      promptGenerationOwner = verifyPromptGenerationOwner({
        sessionID: session.id,
        finalMessageID: result.info.id,
        authority: SessionPrompt,
        label: `subagent child ${session.id}`,
      })
      signal.throwIfAborted()
      const hardError = buildHardErrorFromFinalMessage({ kind: session.kind, agentName: input.agent, finalMessage: result })
      if (hardError) throw hardError
      if (result.info.error && Message.AbortedError.isInstance(result.info.error)) {
        throw new Message.AbortedError(result.info.error.data, { cause: result.info.error })
      }
      if (!isCompletedReplyToUserMessage(result, messageID)) {
        throw new AgentRunError(session.kind, `${input.agent} returned an unsettled child reply`)
      }
      const handoff = extractTextHandoff(result)
      if (!handoff) throw emptyHandoffError(session.kind, input.agent)
      completed = { session, finalMessage: result, finalMessageID, inputMessageID: messageID, handoff, streamErrors }
      const status = { type: "terminal", reason: "completed", final_message_id: finalMessageID } as const
      try {
        await SessionStatus.set(session.id, status, { promptGenerationOwner, inputMessageID: executionInputID })
      } catch (error) {
        // The bridge may have committed before a later subscriber rejected.
        const terminal = readSessionTerminalReceipt(session.id, executionInputID)
        if (!terminal || !SessionStatus.sameSessionStatus(terminal.status, status)) throw error
        await SessionStatus.settle(session.id, status, { inputMessageID: executionInputID }, () => terminal.status)
        log.warn("completed subagent publication failed after commit", { sessionID: session.id, error })
      }
      await notifySubagentStop(session.directory, {
        sessionID: session.id,
        ...(session.parentID ? { parentSessionID: session.parentID } : {}),
        agent: input.agent,
        finalMessageID,
      }, handoff)
      return completed
    } catch (error) {
      if (completed) throw error
      // Decide once, before publication. A subscriber can stop the parent
      // after the error is committed but before the handle's rejection runs.
      const cause = signal.aborted ? signal.reason : error
      if (isExecutionCancellationError(cause)) receipt.cancellationReason = cause.message
      else if (signal.aborted || (cause instanceof DOMException && cause.name === "AbortError") ||
        (cause != null && Message.AbortedError.isInstance(cause))) {
        receipt.cancellationReason = cancellationReasonText(cause)
      }
      // Before admission there is no execution to settle on this session.
      if (!executionInputID) throw error
      const status: SessionStatus.Info = {
        type: "terminal",
        reason: receipt.cancellationReason === undefined ? "error" : "aborted",
        error: receipt.cancellationReason ?? (error instanceof Error ? error.message : String(error)),
        ...(receipt.finalMessageID ? { final_message_id: receipt.finalMessageID } : {}),
      }
      await SessionStatus.set(session.id, status, { promptGenerationOwner, inputMessageID: executionInputID })
      if (!receipt.finalMessageID) {
        // Without a final reply the inbox keys this wake by the settlement time.
        // Use the same instant a reopened parent will see, before notifying it.
        const terminal = readSessionTerminalReceipt(session.id, executionInputID)
        if (terminal && SessionStatus.sameSessionStatus(terminal.status, status)) {
          receipt.time.completed = terminal.event.time.emitted
        }
      }
      throw error
    } finally {
      errorUnsub()
      if (promptGenerationOwner?.aborted) {
        await SessionPrompt.waitForOwnedFinish(session.id, session.directory, promptGenerationOwner)
      }
    }
  }

  function createHandle(
    session: Session.Info,
    input: SubagentTurnExecutionInput,
  ): SubagentRunHandle {
    const controller = new AbortController()
    const signal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal
    const cancelOrigin = createCancellationOriginResolver({
      signal,
      targetSessionID: session.id,
      fallback: input.fallbackCancellation,
    })
    const inputMessageID = Identifier.ascending("message")
    // Report launch until the prompt returns its durable input timestamp.
    const receipt: TurnReceipt = { time: { created: Date.now() } }
    const model = { providerID: input.model.providerID, modelID: input.model.modelID }
    const completion = executeTurnOnSession(session, inputMessageID, receipt, { ...input, model, signal }, cancelOrigin)
    return {
      session,
      agent: input.agent,
      model,
      inputMessageID,
      time: receipt.time,
      get finalMessageID() { return receipt.finalMessageID },
      get cancellationReason() { return receipt.cancellationReason },
      get promptGeneration() { return receipt.promptGeneration },
      signal,
      completion,
      cancel: async (override) => {
        if (signal.aborted) return
        const origin = override
          ? createExecutionCancellationOrigin({
              ...input.fallbackCancellation,
              ...override,
              targetSessionID: session.id,
            })
          : cancelOrigin()
        controller.abort(new ExecutionCancellationError({
          source: "session_prompt", sessionID: session.id, message: origin.reason, origin,
        }))
      },
    }
  }

  /** Spawns a fresh child session and starts its bounded subagent turn. */
  export async function spawn(input: SubagentSpawnInput): Promise<SubagentRunHandle> {
    const child = await Session.createNext({
      signal: input.signal,
      kind: input.kind ?? "assistant",
      parentID: input.parentID,
      directory: input.directory,
      title: input.title,
      permission: input.permission,
      metadata: input.metadata,
    })
    return createHandle(child, input)
  }

  /** Resumes an existing child session with an incremental turn. */
  export async function resume(input: SubagentResumeInput): Promise<SubagentRunHandle> {
    input.signal?.throwIfAborted()
    const session = input.permission
      ? await Session.setPermission({ sessionID: input.sessionID, permission: input.permission, delegation: input.delegation })
      : await Session.get(input.sessionID)
    return createHandle(session, input)
  }

  /** Forks a source session at an optional message boundary and runs a turn on the fork. */
  export async function fork(input: SubagentForkInput): Promise<SubagentRunHandle> {
    input.signal?.throwIfAborted()
    const forked = await Session.fork({
      sessionID: input.sourceSessionID,
      signal: input.signal,
      ...(input.messageID !== undefined ? { messageID: input.messageID } : {}),
      ...(input.throughMessageID !== undefined ? { throughMessageID: input.throughMessageID } : {}),
      purpose: input.purpose ?? "subagent",
      ...(input.directory !== undefined ? { directory: input.directory } : {}),
      ...(input.permission !== undefined ? { permission: input.permission } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    })
    return createHandle(forked, input)
  }

  /** Awaits the settled outcome of a spawned, resumed, or forked subagent run. */
  export async function awaitResult(handle: SubagentRunHandle): Promise<SubagentTurnOutcome> {
    return handle.completion
  }

  interface ManagedSubagentStore {
    readonly bySessionID: Map<string, ManagedSubagentEntry>
    readonly byParentID: Map<string, Set<string>>
    unsubscribeDeleted?: () => void
  }

  function toManagedSnapshot(entry: ManagedSubagentEntry, title: string): ManagedSubagentRunSnapshot {
    return {
      sessionID: entry.sessionID,
      parentSessionID: entry.parentSessionID,
      title,
      agent: entry.handle.agent,
      model: entry.handle.model,
      ...delegationFlags(entry.handle.session.metadata?.delegation),
      status: entry.status,
      startedAt: entry.startedAt,
      ...(entry.endedAt !== undefined ? { endedAt: entry.endedAt } : {}),
      ...(entry.finalMessageID !== undefined ? { finalMessageID: entry.finalMessageID } : {}),
      ...(entry.handoff !== undefined ? { handoff: entry.handoff } : {}),
      ...(entry.error !== undefined ? { error: entry.error } : {}),
    }
  }

  type RunOrder = Pick<ObservedRun, "status" | "startedAt" | "sessionID">
  function compareManagedRuns(left: RunOrder, right: RunOrder) {
    return Number(right.status === "running") - Number(left.status === "running") ||
      right.startedAt - left.startedAt || compareCanonicalStrings(right.sessionID, left.sessionID)
  }

  function pruneSettledManagedRuns(store: ManagedSubagentStore, parentSessionID: string): void {
    const inUse = (entry: ManagedSubagentEntry | undefined) =>
      entry && (entry.status === "running" || entry.waiters.size > 0 || entry.onSettled !== undefined)
    const ids = store.byParentID.get(parentSessionID)
    if (ids && ids.size > MAX_MANAGED_RUNS_PER_PARENT) {
      const idle = [...ids]
        .map(id => store.bySessionID.get(id))
        .filter((entry): entry is ManagedSubagentEntry => !!entry && !inUse(entry))
        .sort(compareManagedRuns)
      while (ids.size > MAX_MANAGED_RUNS_PER_PARENT && idle.length) {
        const { sessionID } = idle.pop()!
        ids.delete(sessionID)
        store.bySessionID.delete(sessionID)
      }
    }
    if (store.byParentID.size <= MAX_TRACKED_PARENTS) return
    for (const [parentID, children] of store.byParentID) {
      if (store.byParentID.size <= MAX_TRACKED_PARENTS) break
      if ([...children].some(id => inUse(store.bySessionID.get(id)))) continue
      for (const id of children) store.bySessionID.delete(id)
      store.byParentID.delete(parentID)
    }
  }

  function cancelEntryInBackground(entry: ManagedSubagentEntry, reason: string): void {
    if (entry.status !== "running") return
    void entry.handle.cancel({ reason }).catch(() => undefined)
  }

  const managedSubagentStore = createInstanceState<ManagedSubagentStore>(
    () => {
      const store: ManagedSubagentStore = {
        bySessionID: new Map(),
        byParentID: new Map(),
      }
      store.unsubscribeDeleted = Bus.subscribe(Session.Event.Deleted, (evt) => {
        const deletedID = evt.properties.info.id
        const childIDs = store.byParentID.get(deletedID)
        if (childIDs) {
          for (const childID of [...childIDs]) {
            const entry = store.bySessionID.get(childID)
            if (entry) cancelEntryInBackground(entry, `Parent session ${deletedID} deleted`)
            store.bySessionID.delete(childID)
          }
          store.byParentID.delete(deletedID)
        }
        const direct = store.bySessionID.get(deletedID)
        if (direct) {
          cancelEntryInBackground(direct, `Subagent session ${deletedID} deleted`)
          store.bySessionID.delete(deletedID)
          const parentChildren = store.byParentID.get(direct.parentSessionID)
          if (parentChildren) {
            parentChildren.delete(deletedID)
            if (parentChildren.size === 0) store.byParentID.delete(direct.parentSessionID)
          }
        }
      })
      return store
    },
    async (store) => {
      store.unsubscribeDeleted?.()
      store.unsubscribeDeleted = undefined
      const running = [...store.bySessionID.values()].filter((entry) => entry.status === "running")
      for (const entry of running) {
        cancelEntryInBackground(entry, "Project instance disposed")
      }
      await Promise.allSettled(running.map((entry) => entry.handle.completion))
      store.bySessionID.clear()
      store.byParentID.clear()
    },
    "runtime-managed-subagents",
  )

  // The batch owns its notification through collection. Unlike callbacks on a
  // shared promise, its registration can be removed when the caller leaves.
  function observeSettlements(store: ManagedSubagentStore, active: ManagedSubagentEntry[]) {
    const done = Promise.withResolvers<void>()
    let remaining = active.length
    const waiter = {
      resolve() { if (--remaining === 0) done.resolve() },
      reject: done.reject,
    }
    for (const entry of active) entry.waiters.add(waiter)
    if (!remaining) done.resolve()
    return {
      promise: done.promise,
      [Symbol.dispose]() {
        for (const entry of active) {
          entry.waiters.delete(waiter)
          publishUnclaimedSettlement(store, entry)
        }
      },
    }
  }

  // Waiters observe the first terminal state, even when physical cleanup is late.
  function settleManagedRun(store: ManagedSubagentStore, entry: ManagedSubagentEntry, status: Exclude<ManagedSubagentRunStatus, "running">) {
    entry.status = status
    for (const waiter of entry.waiters) waiter.resolve()
    publishUnclaimedSettlement(store, entry)
  }

  // Keep the original receipt reachable until the last waiter and asynchronous
  // worktree inspection agree on whether this occurrence has been collected.
  function publishUnclaimedSettlement(store: ManagedSubagentStore, entry: ManagedSubagentEntry) {
    if (entry.waiters.size || entry.status === "running") return
    const notify = entry.onSettled
    const release = () => {
      entry.onSettled = undefined
      pruneSettledManagedRuns(store, entry.parentSessionID)
    }
    if (!notify || entry.status === "aborted" || entry.consumedByParent) return release()
    queueMicrotask(async () => {
      try {
        if (entry.consumedByParent) return
        const [snapshot] = snapshotsOf([entry], "omit")
        if (snapshot) await notify(snapshot, () => entry.consumedByParent)
      } catch (error) {
        log.warn("subagent settlement notification failed", { sessionID: entry.sessionID, error })
      } finally {
        release()
      }
    })
  }

  /**
   * Registers an active spawned, forked, or resumed subagent handle under its
   * owning `parentSessionID`, attaching a safe completion observer so background
   * runs settle deterministically without unhandled promise rejections.
   */
  export function registerManagedRun(
    handle: SubagentRunHandle,
    onSettled?: ManagedSubagentEntry["onSettled"],
  ): ManagedSubagentRunSnapshot {
    const { id: sessionID, parentID: parentSessionID } = handle.session
    if (!parentSessionID) throw new Error(`Cannot register subagent session ${sessionID} without a parent`)
    const store = managedSubagentStore()
    if (store.bySessionID.get(sessionID)?.status === "running") {
      throw new Error(`Subagent session ${sessionID} already has an active run in progress`)
    }
    const entry: ManagedSubagentEntry = {
      sessionID,
      parentSessionID,
      status: "running",
      get startedAt() { return this.handle.time.created },
      handle,
      waiters: new Set(),
      consumedByParent: false,
      onSettled,
    }
    void handle.completion.then(
      (outcome) => {
        if (entry.status !== "running") return
        entry.endedAt = entry.handle.time.completed
        entry.finalMessageID = outcome.finalMessageID
        entry.handoff = outcome.handoff
        settleManagedRun(store, entry, "completed")
      },
      (error) => {
        if (entry.status !== "running") return
        const { cancellationReason } = entry.handle
        entry.endedAt = entry.handle.time.completed ?? Date.now()
        entry.finalMessageID = entry.handle.finalMessageID
        entry.error = cancellationReason ?? (error instanceof Error ? error.message : String(error))
        settleManagedRun(store, entry, cancellationReason === undefined ? "error" : "aborted")
      },
    ).catch(error => {
      for (const waiter of entry.waiters) waiter.reject(error)
      log.error("subagent settlement failed", { sessionID, error })
    })
    store.bySessionID.set(sessionID, entry)
    const children = store.byParentID.get(parentSessionID) ?? new Set<string>()
    // Refresh parent recency for bounded LRU eviction of idle parent sessions.
    store.byParentID.delete(parentSessionID)
    store.byParentID.set(parentSessionID, children.add(sessionID))
    pruneSettledManagedRuns(store, parentSessionID)
    return toManagedSnapshot(entry, handle.session.title)
  }

  function selectManagedRuns(
    store: ManagedSubagentStore,
    parentSessionID: string,
    targets: ReadonlySet<string> | undefined,
    includeRunning = false,
  ) {
    const local = new Map<string, ManagedSubagentEntry>()
    const candidates = includeRunning ? store.byParentID.get(parentSessionID) : targets
    for (const id of candidates ?? []) {
      const entry = store.bySessionID.get(id)
      if (entry?.parentSessionID !== parentSessionID) continue
      if (targets && entry.status !== "running" && !targets.has(id)) continue
      local.set(id, entry)
    }
    const check = targets && [...targets].filter(id => local.get(id)?.status !== "running")
    return { local, check }
  }

  function resolveManagedRuns(
    store: ManagedSubagentStore,
    parentSessionID: string,
    targets: ReadonlySet<string> | undefined,
    options: { includeRunning?: boolean; waitInputs?: Map<string, string> } = {},
  ) {
    const { local, check } = selectManagedRuns(store, parentSessionID, targets, options.includeRunning)
    const runs = new Map<string, ManagedSubagentEntry | ManagedSubagentRunSnapshot>(local)
    for (const run of readPersistedManagedRuns(parentSessionID, check, { ...options, local })) runs.set(run.sessionID, run)
    return runs
  }

  // Handles own execution state. Titles belong to the Session and may change
  // even while a caller is waiting for a reply. Read all local titles together.
  function snapshotsOf(
    runs: readonly (ManagedSubagentEntry | ManagedSubagentRunSnapshot)[],
    missing: "omit" | "error" = "error",
  ): ManagedSubagentRunSnapshot[] {
    const ids = runs.flatMap(run => "handle" in run ? [run.sessionID] : [])
    const titles = new Map(ids.length ? Database.use(db => db
      .select({ id: SessionTable.id, title: SessionTable.title })
      .from(SessionTable)
      .where(and(
        inArray(SessionTable.id, ids),
        sql`likely(${eq(SessionTable.project_id, ProjectInstanceContext.use().project.id)})`,
        sessionNotDeletedSql(SessionTable.id),
      ))
      .all().map(row => [row.id, row.title] as const)) : [])
    return runs.flatMap(run => {
      if (!("handle" in run)) return [run]
      const title = titles.get(run.sessionID)
      if (title !== undefined) return [toManagedSnapshot(run, title)]
      if (missing === "omit") return []
      throw new NotFoundError({ message: `Session not found: ${run.sessionID}` })
    })
  }

  export function getManagedRun(parentSessionID: string, sessionID: string): ManagedSubagentRunSnapshot | undefined {
    const run = resolveManagedRuns(managedSubagentStore(), parentSessionID, new Set([sessionID])).get(sessionID)
    return run && snapshotsOf([run], "omit")[0]
  }

  /** Keep every live handle and resolve referenced IDs beyond the recent list. */
  function orderedManagedRuns<T extends RunOrder>(runs: T[], referenced?: ReadonlySet<string>) {
    const ordered = runs.sort(compareManagedRuns)
    if (referenced || ordered.length <= MAX_MANAGED_RUNS_PER_PARENT) return ordered
    return ordered.filter((run, index) => index < MAX_MANAGED_RUNS_PER_PARENT || run.status === "running")
  }

  export function observeManagedRuns(parentSessionID: string, referenced?: ReadonlySet<string>): RunActivity[] {
    const { local, check } = selectManagedRuns(managedSubagentStore(), parentSessionID, referenced, true)
    const restored = readPersistedManagedRuns(parentSessionID, check, { includeRunning: true, local, activityOnly: true })
    for (const run of restored) local.delete(run.sessionID)
    return orderedManagedRuns([...snapshotsOf([...local.values()], "omit"), ...restored], referenced)
      .map(({ sessionID, agent, startedAt, status }) => ({
        sessionID, agent, startedAt, status: status === "running" || status === "aborted" ? status : "settled",
      }))
  }

  export function listManagedRuns(
    parentSessionID: string,
    referenced?: ReadonlySet<string>,
  ): ManagedSubagentRunSnapshot[] {
    const runs = resolveManagedRuns(managedSubagentStore(), parentSessionID, referenced, { includeRunning: true })
    return orderedManagedRuns(snapshotsOf([...runs.values()], "omit"), referenced)
  }

  export async function waitManagedRuns(
    input: {
      readonly parentSessionID: string
      readonly sessionIDs: readonly string[]
      readonly waitMs?: number
      readonly signal?: AbortSignal
    },
    collect?: (snapshots: readonly ManagedSubagentRunSnapshot[], markConsumed: () => void) => Promise<void>,
  ): Promise<{
    readonly snapshots: ManagedSubagentRunSnapshot[]
    readonly allSettled: boolean
    readonly timedOut: boolean
  }> {
    input.signal?.throwIfAborted()
    const uniqueIDs = new Set(input.sessionIDs)
    const waitInputs = new Map<string, string>()
    const store = managedSubagentStore()
    const runs = resolveManagedRuns(store, input.parentSessionID, uniqueIDs, { waitInputs })
    const resolved = Array.from(uniqueIDs, id => {
      const run = runs.get(id)
      if (!run) throw new Error(`Managed subagent '${id}' was not found under parent session ${input.parentSessionID}`)
      return "handle" in run ? { kind: "live" as const, entry: run } : { kind: "persisted" as const, snapshot: run }
    })
    const active = resolved.flatMap(item => item.kind === "live" && item.entry.status === "running" ? [item.entry] : [])
    const remote = resolved.flatMap(item => item.kind === "persisted" && item.snapshot.status === "running" ? [item] : [])
    using local = observeSettlements(store, active)
    const waitMs = Math.max(0, Math.min(input.waitMs ?? DEFAULT_SUBAGENT_WAIT_MS, MAX_SUBAGENT_WAIT_MS))
    if (waitMs && (active.length || remote.length)) {
      const deadline = abortAfterAny(waitMs, ...(input.signal ? [input.signal] : []))
      const observer = remote.length ? SessionWakeHub.createSignalWaiter({
        sessionID: input.parentSessionID,
        sources: ["external_db"],
        fallbackIntervalMs: SessionWakeHub.PEER_LIVENESS_INTERVAL_MS,
      }) : undefined
      const refresh = () => {
        const ids = remote.filter(item => item.snapshot.status === "running").map(item => item.snapshot.sessionID)
        if (!ids.length) return true
        const latest = new Map(readPersistedManagedRuns(input.parentSessionID, ids, { waitInputs }).map(run => [run.sessionID, run]))
        let complete = true
        for (const item of remote) {
          if (item.snapshot.status !== "running") continue
          const run = latest.get(item.snapshot.sessionID)
          if (!run) throw new Error(`Managed subagent '${item.snapshot.sessionID}' was not found under parent session ${input.parentSessionID}`)
          item.snapshot = run
          if (run.status === "running") complete = false
        }
        return complete
      }
      const followPeer = async () => {
        if (!observer) return
        while (!deadline.signal.aborted && !refresh()) await observer.waitNext()
      }
      try {
        await awaitWithAbort(Promise.all([followPeer(), local.promise]), deadline.signal)
      } catch (error) {
        if (!deadline.signal.aborted || error !== deadline.signal.reason) throw error
        input.signal?.throwIfAborted()
        if (observer) refresh()
      } finally {
        observer?.dispose()
        deadline.clearTimeout()
      }
    }
    input.signal?.throwIfAborted()
    const snapshots = snapshotsOf(resolved.map(item => item.kind === "live" ? item.entry : item.snapshot))
    const markConsumed = () => {
      // A running child may finish while a sibling is inspected or delivered.
      for (const [index, item] of resolved.entries()) {
        if (item.kind === "live" && snapshots[index]!.status !== "running") item.entry.consumedByParent = true
      }
    }
    if (collect) await collect(snapshots, markConsumed)
    else markConsumed()
    const allSettled = snapshots.every((item) => item.status !== "running")
    return { snapshots, allSettled, timedOut: !allSettled }
  }

  export function bindManagedRunConsumption(run: ManagedSubagentRunSnapshot) {
    const entry = managedSubagentStore().bySessionID.get(run.sessionID)
    if (!entry || entry.parentSessionID !== run.parentSessionID || entry.status !== run.status) return
    // A worktree operation can finish after this child has started another run.
    if (entry.startedAt === run.startedAt && entry.finalMessageID === run.finalMessageID && entry.endedAt === run.endedAt)
      return () => { entry.consumedByParent = true }
  }

  export async function cancelManagedRun(input: {
    readonly parentSessionID: string
    readonly sessionID: string
    readonly reason?: string
  }): Promise<{ snapshot: ManagedSubagentRunSnapshot; cancelled: boolean }> {
    const store = managedSubagentStore()
    const entry = resolveManagedRuns(store, input.parentSessionID, new Set([input.sessionID])).get(input.sessionID)
    if (!entry) throw new Error(`Managed subagent '${input.sessionID}' was not found under parent session ${input.parentSessionID}`)
    if (!("handle" in entry)) {
      if (entry.status === "running") throw new Session.BusyError(input.sessionID)
      return { snapshot: entry, cancelled: false }
    }
    const requested = entry.status === "running" && !entry.handle.signal.aborted
    if (entry.status === "running") {
      const reason = input.reason ?? `Cancelled by parent session ${input.parentSessionID}`
      if (requested) await entry.handle.cancel({ reason })
      if (entry.status === "running") {
        using local = observeSettlements(store, [entry])
        await local.promise
      }
    }
    const snapshot = snapshotsOf([entry])[0]!
    return { snapshot, cancelled: requested && snapshot.status === "aborted" && entry.handle.cancellationReason !== undefined }
  }
}
