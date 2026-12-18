import { alias } from "drizzle-orm/sqlite-core"
import { Bus } from "@/bus"
import { CapabilityRules } from "@/capability/rules"
import { notifySubagentStop } from "@/hooks/runtime"
import { Identifier } from "@/id/id"
import { ProjectInstanceContext } from "@/project/instance-context"
import { DEFAULT_SUBAGENT_WAIT_MS, MAX_SUBAGENT_WAIT_MS } from "./harness-protocol"
import { createInstanceState } from "@/project/instance-state"
import { Session } from "@/session"
import { assistantAcceptsInputSql, completedReplyPredicateSql, isCompletedReplyToUserMessage } from "@/session/completed-reply"
import { Message } from "@/session/message"
import { SessionPromptOwner } from "@/session/prompt/owner"
import {
  cancellationReasonText,
  createExecutionCancellationOrigin,
  ExecutionCancellationError,
  isExecutionCancellationError,
  isTaskWideCancellationReason,
  type ExecutionCancellationOrigin,
} from "@/session/prompt/cancellation"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { MessageTable, PartTable, SessionTable, type SessionKind } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
import { readSessionFailures, readSessionTerminalReceipt } from "@/session/terminal-receipt"
import { SessionWakeHub } from "@/session/wake-hub"
import { Database, NotFoundError, and, asc, desc, eq, inArray, or, sql } from "@/storage/db"
import { abortAfterAny, awaitWithAbort } from "@/util/abort"
import { AwaitTimeoutError, withTimeout } from "@/util/await-with-timeout"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { Log } from "@/util/log"
import { AgentRunError, buildHardErrorFromFinalMessage } from "./run-error"

const log = Log.create({ service: "runtime.subagent" })

export interface SubagentStreamError {
  readonly reason: string
  readonly name?: string
}

export interface SubagentSessionTarget {
  readonly id: string
  readonly directory: string
}

export interface SubagentCancellationFallback {
  readonly actor: ExecutionCancellationOrigin["actor"]
  readonly source: ExecutionCancellationOrigin["source"]
  readonly surface: string
  readonly reason: string
  readonly requestID?: string
  readonly taskID?: string
  readonly missionID?: string
  readonly messageID?: string
  readonly toolCallID?: string
  readonly toolPartID?: string
  readonly wakeID?: string
  readonly causationEventID?: string
}

export type SubagentCancelSessionFn = (input: {
  session: SubagentSessionTarget
  origin: ExecutionCancellationOrigin
  cascaded: boolean
}) => void | Promise<void>

export interface SubagentCancelOptions {
  readonly session: SubagentSessionTarget
  readonly origin: ExecutionCancellationOrigin
  /**
   * When true (or when `signalReason` satisfies `isTaskWideCancellationReason`),
   * traverses `Session.promptTreeInProject` in bottom-up order so descendants cancel
   * before their parent. Transient wake aborts must keep `cascade: false` so
   * detached workers stay isolated.
   */
  readonly cascade?: boolean
  readonly projectID?: string
  readonly cancelSession?: SubagentCancelSessionFn
}

export interface SubagentAbortBridge {
  readonly [Symbol.dispose]: () => void
  dispose(): void
  trigger(): Promise<void>
}

export interface SubagentPromptReceiptAuthority {
  messageOwner(sessionID: string, messageID: string): AbortSignal | undefined
  hasGeneration(sessionID: string): boolean
}

export interface SubagentTurnOutcome {
  readonly session: Session.Info
  readonly finalMessage: Message.WithParts
  readonly finalMessageID: string
  readonly inputMessageID: string
  readonly handoff: string
  readonly streamErrors: readonly SubagentStreamError[]
}

interface TurnReceipt {
  time: Message.Assistant["time"]
  finalMessageID?: string
  cancellationReason?: string
  promptGeneration?: string
}

export interface SubagentRunHandle extends Pick<SubagentTurnExecutionInput, "agent" | "model"> {
  readonly session: Session.Info
  readonly inputMessageID: string
  readonly finalMessageID?: string
  readonly cancellationReason?: string
  readonly promptGeneration?: string
  readonly time: Readonly<Message.Assistant["time"]>
  readonly signal: AbortSignal
  readonly completion: Promise<SubagentTurnOutcome>
  cancel(fallback?: Partial<SubagentCancellationFallback>): Promise<void>
}

export interface SubagentTurnExecutionInput {
  readonly agent: string
  readonly author?: string
  readonly model: { readonly providerID: string; readonly modelID: string }
  readonly promptText: string
  readonly tools?: Readonly<Record<string, boolean>>
  readonly permission?: CapabilityRules.Ruleset
  readonly signal?: AbortSignal
  readonly fallbackCancellation: SubagentCancellationFallback
  readonly onSessionStarted?: (session: Session.Info) => void
  readonly withExecutionContext?: <T>(fn: () => Promise<T>) => Promise<T>
}

export interface SubagentSpawnInput extends SubagentTurnExecutionInput {
  readonly kind?: SessionKind
  readonly parentID?: string
  readonly directory: string
  readonly title: string
  readonly metadata?: Record<string, unknown>
}

export interface SubagentResumeInput extends SubagentTurnExecutionInput {
  readonly sessionID: string
  readonly delegation?: Parameters<typeof Session.setPermission>[0]["delegation"]
}

export interface SubagentForkInput extends SubagentTurnExecutionInput {
  readonly sourceSessionID: string
  readonly directory?: string
  readonly messageID?: string
  readonly throughMessageID?: string
  readonly purpose?: "fork" | "side-chat" | "subagent"
  readonly title?: string
  readonly metadata?: Record<string, unknown>
}

export type ManagedSubagentRunStatus = "running" | "completed" | "error" | "aborted"

export interface ManagedSubagentRunSnapshot {
  readonly sessionID: string
  readonly parentSessionID: string
  readonly title: string
  readonly agent: string
  readonly model: { readonly providerID: string; readonly modelID: string }
  readonly readOnly: boolean
  readonly forked: boolean
  readonly status: ManagedSubagentRunStatus
  readonly startedAt: number
  readonly endedAt?: number
  readonly finalMessageID?: string
  readonly handoff?: string
  readonly error?: string
}

interface ManagedSubagentEntry {
  readonly sessionID: string
  readonly parentSessionID: string
  status: ManagedSubagentRunStatus
  readonly startedAt: number
  endedAt?: number
  finalMessageID?: string
  handoff?: string
  error?: string
  readonly handle: SubagentRunHandle
  readonly waiters: Set<Pick<PromiseWithResolvers<void>, "resolve" | "reject">>
  consumedByParent: boolean
  onSettled?: (snapshot: ManagedSubagentRunSnapshot, isConsumed: () => boolean) => void | Promise<void>
}

const MAX_MANAGED_RUNS_PER_PARENT = 32
const MAX_TRACKED_PARENTS = 256

async function defaultCancelSession(input: {
  session: SubagentSessionTarget
  origin: ExecutionCancellationOrigin
}): Promise<void> {
  const { SessionPrompt } = await import("@/session/prompt")
  SessionPrompt.cancel(input.session.id, input.session.directory, input.origin)
}

function handoffText(chunks: readonly string[]) {
  return chunks.filter(chunk => chunk.trim().length > 0).join("\n\n")
}

function emptyHandoffError(kind: SessionKind, agent: string) {
  return new AgentRunError(kind, `${agent} returned an empty text handoff`)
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
    const trigger = async () => {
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
    const listener = () => {
      void trigger().catch(error => log.warn("subagent cancellation failed", { sessionID: input.session.id, error }))
    }
    signal?.addEventListener("abort", listener, { once: true })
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
    const { SessionPrompt } = await import("@/session/prompt")
    const streamErrors: SubagentStreamError[] = []
    const errorUnsub = subscribeSessionStreamErrors({
      sessionID: session.id,
      agentID: input.agent,
      onError: (err) => streamErrors.push(err),
    })
    const { signal } = input
    let promptGenerationOwner: AbortSignal | undefined
    let executionInputID: string | undefined
    try {
      input.onSessionStarted?.(session)
      signal.throwIfAborted()
      const runPrompt = async () => {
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
      const execute = () => SessionPrompt.withPromptOwnerCapture(session.id, (_owner, _started, generation) => {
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
      await SessionStatus.set(
        session.id,
        { type: "terminal", reason: "completed", final_message_id: finalMessageID },
        { promptGenerationOwner, inputMessageID: executionInputID },
      )
      await notifySubagentStop(session.directory, {
        sessionID: session.id,
        ...(session.parentID ? { parentSessionID: session.parentID } : {}),
        agent: input.agent,
        finalMessageID,
      }, handoff)
      return {
        session,
        finalMessage: result,
        finalMessageID,
        inputMessageID: messageID,
        handoff,
        streamErrors,
      }
    } catch (error) {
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

  function delegationFlags(delegation?: Record<string, unknown>) {
    return { readOnly: delegation?.readOnly === true, forked: delegation?.forked === true }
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

  type RunActivity = Pick<ManagedSubagentRunSnapshot, "sessionID" | "agent" | "startedAt"> & {
    status: "running" | "aborted" | "settled"
  }
  type ObservedRun = ManagedSubagentRunSnapshot | RunActivity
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

  function parseDelegationModel(raw: unknown): { providerID: string; modelID: string } | undefined {
    if (typeof raw !== "string") return undefined
    const trimmed = raw.trim()
    const slash = trimmed.indexOf("/")
    if (slash <= 0 || slash === trimmed.length - 1) return undefined
    return {
      providerID: trimmed.slice(0, slash),
      modelID: trimmed.slice(slash + 1),
    }
  }

  const delegatedInput = alias(MessageTable, "delegated_input")
  const delegatedReply = alias(MessageTable, "delegated_reply")

  type RunQuery = {
    includeRunning?: boolean
    waitInputs?: Map<string, string>
    local?: ReadonlyMap<string, ManagedSubagentEntry>
  }

  /** Recover one turn per child and, for full snapshots, its text in the same transaction. */
  function readPersistedManagedRuns(
    parentSessionID: string,
    targetSessionIDs: readonly string[] | undefined,
    options: RunQuery & { activityOnly: true },
  ): ObservedRun[]
  function readPersistedManagedRuns(
    parentSessionID: string,
    targetSessionIDs?: readonly string[],
    options?: RunQuery,
  ): ManagedSubagentRunSnapshot[]
  function readPersistedManagedRuns(
    parentSessionID: string,
    targetSessionIDs?: readonly string[],
    options: RunQuery & { activityOnly?: boolean } = {},
  ): ObservedRun[] {
    if (!options.includeRunning && targetSessionIDs?.length === 0) return []
    const activeProjectID = ProjectInstanceContext.use().project.id
    const scope = and(
      eq(SessionTable.parent_id, parentSessionID),
      // Siblings normally share a project. Prefer the selective parent or child key.
      sql`likely(${eq(SessionTable.project_id, activeProjectID)})`,
      sql`json_extract(${SessionTable.metadata}, '$.delegation.kind') = 'session-local'`,
      sessionNotDeletedSql(SessionTable.id),
    )
    // Check physical ownership outside the read transaction. A standby lease
    // alone is not an active execution, and an unfinished step can outlive its process.
    const candidates = Database.use(db => db.select({ id: SessionTable.id }).from(SessionTable)
      .where(and(
        scope,
        !options.includeRunning && targetSessionIDs ? inArray(SessionTable.id, [...targetSessionIDs]) : undefined,
        SessionPromptOwner.executionCandidate(db, sql`${SessionTable.id}`),
      )).all())
    const active = new Set<string>()
    const liveReplies = new Map<string, string | undefined>()
    const preparing: string[] = []
    // The latest user row may be queued for a later turn. A wait keeps the
    // input it first observed even after that owner becomes idle or advances.
    const inputs = options.waitInputs ?? new Map<string, string>()
    for (const { id } of candidates) {
      if (options.local?.get(id)?.status === "running") continue
      const execution = SessionPromptOwner.activeExecution(id)
      if (!execution) continue
      const inputID = execution.inputMessageID
      if (execution.assistantMessageID) {
        const owner = execution.authority
        liveReplies.set(execution.assistantMessageID, owner.inbox_closing ? owner.generation : undefined)
      }
      if (inputID && !inputs.has(id)) inputs.set(id, inputID)
      if (!inputs.has(id) || inputs.get(id) === inputID) active.add(id)
      else if (inputID && !execution.assistantMessageID) preparing.push(inputID)
    }
    const selected = targetSessionIDs && [...new Set([...targetSessionIDs, ...active])]
    if (selected?.length === 0) return []
    const running = active.size ? inArray(SessionTable.id, [...active]) : undefined
    // A queued follow-up is not a new run. An owner or waiter can already
    // identify its exact input before the assistant commits acceptance.
    const delivered = sql`json_extract(m.data, '$.pendingDelivery') IS NOT 1`
    const matchInput = inputs.size
      ? sql`CASE WHEN ${inArray(SessionTable.id, [...inputs.keys()])}
          THEN ${inArray(sql`m.id`, [...inputs.values()])} ELSE ${delivered} END`
      : delivered
    return Database.transaction((db) => {
      // Steering can own the final step. Order the run by the last independent
      // input in that reply's accepted batch, before applying the history limit.
      const startedAt = sql<number>`coalesce(
        CASE WHEN json_extract(${delegatedInput.data}, '$.deliveryLane') = 'next_step' THEN (
          SELECT origin.time_created
          FROM json_each(${delegatedReply.data}, '$.acceptedInputMessageIDs') AS accepted
          CROSS JOIN message AS origin ON origin.id = accepted.value
          WHERE origin.session_id = ${SessionTable.id} AND json_extract(origin.data, '$.role') = 'user'
            AND json_type(origin.data, '$.copySources') IS NULL
            AND json_extract(origin.data, '$.deliveryLane') IS NOT 'next_step'
          ORDER BY accepted.key DESC LIMIT 1
        ) END, ${delegatedInput.time_created}, ${SessionTable.time_created}
      )`
      // Only a physically observed live step can extend the wait for an earlier
      // input. A later independent reply still has to match its own batch.
      const target = { data: sql`m.data`, userMessageID: sql`${delegatedInput.id}` }
      const reply = or(
        liveReplies.size ? and(inArray(sql`m.id`, [...liveReplies.keys()]), assistantAcceptsInputSql(target)) : undefined,
        completedReplyPredicateSql({ ...target, messageID: sql`m.id`, includeFailedReply: true }),
      )
      const observed = db
        .select({
          id: SessionTable.id,
          title: SessionTable.title,
          kind: SessionTable.kind,
          // Keep per-file worktree baselines out of the run list and wait polls.
          delegation: sql`json_extract(${SessionTable.metadata},
            '$.delegation.parentAgent', '$.delegation.model', '$.delegation.readOnly', '$.delegation.forked'
          )`.mapWith((raw: string) => {
            const [parentAgent, model, readOnly, forked]: unknown[] = JSON.parse(raw)
            return { parentAgent, model, readOnly, forked }
          }),
          updatedAt: SessionTable.time_updated,
          startedAt,
          inputID: delegatedInput.id,
          // A reply owns the model and agent once present. Neither the input's
          // extra fields nor the assistant's structured output describe the run.
          input: sql`CASE WHEN ${delegatedReply.id} IS NULL
            THEN json_extract(${delegatedInput.data}, '$.agent', '$.model') END`
            .mapWith((raw: string): Pick<Message.User, "agent" | "model"> | null => {
              const [agent, model] = JSON.parse(raw)
              return { agent, model }
            }),
          replyID: delegatedReply.id,
          reply: sql`json_extract(${delegatedReply.data},
            '$.role', '$.agent', '$.providerID', '$.modelID', '$.parentID',
            '$.acceptedInputMessageIDs', '$.time', '$.error', '$.finish'
          )`.mapWith((raw: string): Pick<Message.Assistant,
            "role" | "agent" | "providerID" | "modelID" | "parentID" | "acceptedInputMessageIDs" | "time" | "error" | "finish"
          > | null => {
            const [role, agent, providerID, modelID, parentID, acceptedInputMessageIDs, time, error, finish] = JSON.parse(raw)
            return { role, agent, providerID, modelID, parentID, acceptedInputMessageIDs, time, error, finish }
          }),
        })
        .from(SessionTable)
        // A fork can be committed before the delegate writes its first local input.
        .leftJoin(delegatedInput, eq(delegatedInput.id, sql`(
          SELECT m.id FROM message AS m
          WHERE m.session_id = ${SessionTable.id} AND json_extract(m.data, '$.role') = 'user'
            AND json_type(m.data, '$.copySources') IS NULL
            AND ${matchInput}
          ORDER BY m.time_created DESC, m.id DESC LIMIT 1
        )`))
        .leftJoin(delegatedReply, eq(delegatedReply.id, sql`(
          SELECT m.id FROM message AS m
          WHERE m.session_id = ${SessionTable.id}
            AND (m.time_created, m.id) > (${delegatedInput.time_created}, ${delegatedInput.id})
            AND ${reply}
          ORDER BY m.time_created DESC, m.id DESC LIMIT 1
        )`))
        .where(and(scope, selected ? inArray(SessionTable.id, selected) : undefined))
        .orderBy(...(running ? [desc(running)] : []), desc(startedAt), desc(SessionTable.id))
        .limit(selected?.length ?? MAX_MANAGED_RUNS_PER_PARENT + active.size)
        .all()
      // Between admitting a correction and opening its assistant step, keep
      // the original waiter only if its input still lacks a settled reply.
      const steering = preparing.length
        ? new Set(db.select({ sessionID: MessageTable.session_id }).from(MessageTable)
            .where(and(inArray(MessageTable.id, preparing), sql`json_extract(${MessageTable.data}, '$.deliveryLane') = 'next_step'`))
            .all().map(row => row.sessionID))
        : undefined
      for (const row of observed) {
        if (row.replyID ? liveReplies.has(row.replyID) : steering?.has(row.id)) active.add(row.id)
      }
      const rows = observed.filter(row => {
        const local = options.local?.get(row.id)
        if (!local) return true
        if (active.has(row.id)) {
          // The cancelled generation still owns cleanup. A retry of the same
          // input under a successor must remain visible as a new live run.
          const closing = row.replyID && liveReplies.get(row.replyID)
          if (!closing || local.status !== "aborted" || closing !== local.handle.promptGeneration) return true
          return !row.reply || !Message.acceptedInputMessageIDs(row.reply).includes(local.handle.inputMessageID)
        }
        if (local.status === "running" || !row.inputID) return false
        // A correction can change the parent input without creating another
        // handoff. Keep its local notification attached to the same reply.
        if (row.replyID && local.finalMessageID) return row.replyID !== local.finalMessageID
        // An aborted handle without a reply still owns its late completion.
        return row.inputID !== local.handle.inputMessageID
      })

      // The step accepting the handoff can belong to a steering input. A late
      // cancellation settles that exact reply even when its text is complete.
      const executions = new Map<string, string>()
      for (const row of rows) {
        if (active.has(row.id) || !row.inputID) continue
        executions.set(row.id, row.reply?.parentID ?? row.inputID)
      }
      const failures = readSessionFailures(db, executions)
      const replyIDs: string[] = []
      const chunks = new Map<string, string[]>()
      const runs = rows.map((row): ObservedRun | (() => ObservedRun) => {
        const { delegation, input: user, reply } = row
        const agent = reply?.agent ?? user?.agent ??
          (typeof delegation.parentAgent === "string" && delegation.parentAgent.trim() ? delegation.parentAgent : "coding")
        const model = reply
          ? { providerID: reply.providerID, modelID: reply.modelID }
          : user?.model ?? parseDelegationModel(delegation.model) ?? { providerID: "unknown", modelID: "unknown" }
        const identity = {
          sessionID: row.id,
          parentSessionID,
          title: row.title,
          agent,
          model,
          ...delegationFlags(delegation),
          startedAt: row.startedAt,
        }
        // A retry keeps the user input and can still have a prior failed reply.
        if (active.has(row.id)) return { ...identity, status: "running" }
        const run = {
          ...identity,
          ...(row.replyID && { finalMessageID: row.replyID }),
          endedAt: reply?.time.completed ?? Math.max(row.startedAt, row.updatedAt),
        }
        const terminal = failures.get(row.id)
        if (terminal && terminal.finalMessageID === (row.replyID ?? undefined)) {
          return { ...run, status: terminal.reason, error: terminal.error, endedAt: reply?.time.completed ?? terminal.emittedAt }
        }
        if (!reply || !row.replyID) {
          return { ...run, status: "aborted", error: "Subagent run interrupted before completion" }
        }
        if (Message.AbortedError.isInstance(reply.error) || Message.ProcessExecutionInterruptedError.isInstance(reply.error)) {
          return { ...run, status: "aborted", error: reply.error.data.message }
        }
        // Reconciliation needs interruptions, but only a full read can tell
        // a successful handoff from an empty one.
        if (options.activityOnly) return { sessionID: row.id, agent, startedAt: row.startedAt, status: "settled" }
        const failure = buildHardErrorFromFinalMessage({ kind: row.kind, agentName: agent, finalMessage: { info: reply } })
        if (failure) return { ...run, status: "error", error: failure.message }
        // Only an otherwise successful reply needs its text to determine the handoff.
        const replyID = row.replyID
        replyIDs.push(replyID)
        return () => {
          const handoff = handoffText(chunks.get(replyID) ?? [])
          if (!handoff) return { ...run, status: "error", error: emptyHandoffError(row.kind, agent).message }
          return { ...run, status: "completed", handoff }
        }
      })
      if (replyIDs.length) {
        // Drive the lookup by reply ID, not the global Part type index.
        const parts = db.select({
          id: PartTable.message_id,
          text: sql<string>`json_extract(${PartTable.data}, '$.text')`,
        }).from(sql`json_each(${JSON.stringify(replyIDs)}) AS replies`)
          .crossJoin(PartTable)
          .where(and(
            eq(PartTable.message_id, sql`replies.value`),
            sql`json_extract(${PartTable.data}, '$.type') = 'text'`,
            sql`json_type(${PartTable.data}, '$.text') = 'text'`,
          ))
          .orderBy(asc(PartTable.message_id), asc(PartTable.time_created), asc(PartTable.id))
          .all()
        for (const { id, text } of parts) {
          const bucket = chunks.get(id)
          if (bucket) bucket.push(text)
          else chunks.set(id, [text])
        }
      }
      return runs.map(run => typeof run === "function" ? run() : run)
    })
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
    const cancelled = entry.status === "running"
    if (cancelled) {
      const reason = input.reason ?? `Cancelled by parent session ${input.parentSessionID}`
      await entry.handle.cancel({ reason })
      try {
        if (entry.status === "running") {
          using local = observeSettlements(store, [entry])
          await withTimeout(local.promise, 2_000, "subagent cancellation")
        }
      } catch (error) {
        if (!(error instanceof AwaitTimeoutError)) throw error
        if (entry.status === "running") {
          entry.endedAt = Date.now()
          entry.error = reason
          settleManagedRun(store, entry, "aborted")
        }
      }
    }
    return { snapshot: snapshotsOf([entry])[0]!, cancelled }
  }

  export async function cancelManagedRunsForParent(parentSessionID: string, reason?: string): Promise<number> {
    const store = managedSubagentStore()
    const ids = store.byParentID.get(parentSessionID)
    if (!ids || ids.size === 0) return 0
    const running = [...ids]
      .map((id) => store.bySessionID.get(id))
      .filter((entry): entry is ManagedSubagentEntry => Boolean(entry && entry.status === "running"))
    await Promise.allSettled(
      running.map((entry) =>
        cancelManagedRun({
          parentSessionID,
          sessionID: entry.sessionID,
          reason,
        }),
      ),
    )
    return running.length
  }
}
