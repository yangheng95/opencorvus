import { Bus } from "@/bus"
import { CapabilityRules } from "@/capability/rules"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { ProjectInstanceContext } from "@/project/instance-context"
import { createInstanceState } from "@/project/instance-state"
import { Session } from "@/session"
import { isCompletedReplyToUserMessage } from "@/session/completed-reply"
import { Message } from "@/session/message"
import {
  createExecutionCancellationOrigin,
  isExecutionCancellationError,
  isTaskWideCancellationReason,
  type ExecutionCancellationOrigin,
} from "@/session/prompt/cancellation"
import { MessageTable, PartTable, SessionTable, type SessionKind } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
import { Database, and, asc, desc, eq, inArray, sql } from "@/storage/db"
import { Log } from "@/util/log"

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
   * traverses `Session.treeInProject` in bottom-up order so descendants cancel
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

export interface SubagentRunHandle {
  readonly session: Session.Info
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
  readonly parentSessionID?: string
  readonly projectDirectory?: string
  readonly fallbackCancellation: SubagentCancellationFallback
  readonly requireTextHandoff?: boolean
  readonly dispatchStopHook?: boolean
  readonly onSessionStarted?: (session: Session.Info) => void
  readonly withExecutionContext?: <T>(fn: () => Promise<T>) => Promise<T>
  readonly classifyFinalMessageError?: (input: {
    session: Session.Info
    agent: string
    finalMessage: Message.WithParts
  }) => Error | null | undefined
  readonly createRunError?: (kind: SessionKind, message: string) => Error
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

export interface RegisterManagedSubagentRunInput {
  readonly parentSessionID: string
  readonly handle: SubagentRunHandle
  readonly agent: string
  readonly model: { readonly providerID: string; readonly modelID: string }
  readonly readOnly?: boolean
  readonly forked?: boolean
  readonly controller?: AbortController
  readonly onSettled?: (
    snapshot: ManagedSubagentRunSnapshot,
    context: { readonly consumedByParent: boolean; readonly activeWaiters: number },
  ) => void
}

interface ManagedSubagentEntry {
  readonly sessionID: string
  readonly parentSessionID: string
  title: string
  agent: string
  model: { readonly providerID: string; readonly modelID: string }
  readOnly: boolean
  forked: boolean
  status: ManagedSubagentRunStatus
  readonly startedAt: number
  endedAt?: number
  finalMessageID?: string
  handoff?: string
  error?: string
  handle: SubagentRunHandle
  controller?: AbortController
  activeWaiters: number
  consumedByParent: boolean
  settledPromise: Promise<void>
}

const MAX_MANAGED_RUNS_PER_PARENT = 32
const MAX_TRACKED_PARENTS = 256

function defaultAbortError(signal: AbortSignal, fallbackMessage = "subagent aborted"): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException(fallbackMessage, "AbortError")
}

async function defaultCancelSession(input: {
  session: SubagentSessionTarget
  origin: ExecutionCancellationOrigin
}): Promise<void> {
  const { SessionPrompt } = await import("@/session/prompt")
  SessionPrompt.cancel(input.session.id, input.session.directory, input.origin)
}

function defaultRunError(_kind: SessionKind, message: string): Error {
  return new Error(message)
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

  /** Extracts visible trimmed text handoff parts from an assistant reply. */
  export function extractTextHandoff(message: Message.WithParts): string {
    return message.parts
      .filter((part): part is Extract<(typeof message.parts)[number], { type: "text" }> => part.type === "text")
      .map((part) => part.text.trim())
      .filter(Boolean)
      .join("\n\n")
  }

  /**
   * Cancels either the single target session or (when `cascade` is true) its
   * entire descendant tree bottom-up so children settle before their parent.
   */
  export async function cancel(input: SubagentCancelOptions): Promise<void> {
    const cancelFn = input.cancelSession ?? defaultCancelSession
    if (!input.cascade) {
      await cancelFn({
        session: input.session,
        origin: { ...input.origin, targetSessionID: input.session.id },
        cascaded: false,
      })
      return
    }
    if (!input.projectID) {
      await cancelFn({
        session: input.session,
        origin: { ...input.origin, targetSessionID: input.session.id },
        cascaded: true,
      })
      return
    }
    try {
      const ids = await Session.treeInProject({
        sessionID: input.session.id,
        projectID: input.projectID,
      })
      for (const descendantID of ids.slice().reverse()) {
        const descendant = descendantID === input.session.id ? input.session : await Session.get(descendantID)
        await cancelFn({
          session: { id: descendant.id, directory: descendant.directory },
          origin: { ...input.origin, targetSessionID: descendant.id },
          cascaded: true,
        })
      }
    } catch (err) {
      log.warn("subagent cascade cancellation failed; falling back to target session cancel", {
        sessionID: input.session.id,
        error: err instanceof Error ? err.message : String(err),
      })
      await cancelFn({
        session: input.session,
        origin: { ...input.origin, targetSessionID: input.session.id },
        cascaded: true,
      })
      throw err
    }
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
    let installed = false
    const trigger = async () => {
      const shouldCascade =
        cascadePolicy === "always"
          ? true
          : cascadePolicy === "task-wide-only"
            ? isTaskWideCancellationReason(input.signal?.reason)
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
      void trigger()
    }
    if (input.signal) {
      input.signal.addEventListener("abort", listener, { once: true })
      installed = true
    }
    const dispose = () => {
      if (!installed) return
      input.signal?.removeEventListener("abort", listener)
      installed = false
    }
    return {
      dispose,
      trigger,
      [Symbol.dispose]: dispose,
    }
  }

  async function executeTurnOnSession(
    session: Session.Info,
    input: SubagentTurnExecutionInput,
    cancelOrigin: () => ExecutionCancellationOrigin,
  ): Promise<SubagentTurnOutcome> {
    const createError = input.createRunError ?? defaultRunError
    const { SessionPrompt } = await import("@/session/prompt")
    const streamErrors: SubagentStreamError[] = []
    const errorUnsub = subscribeSessionStreamErrors({
      sessionID: session.id,
      agentID: input.agent,
      onError: (err) => streamErrors.push(err),
    })
    const abortBridge = bridgeAbortSignal({
      signal: input.signal,
      session,
      cascadePolicy: "never",
      resolveOrigin: cancelOrigin,
    })
    let promptGenerationOwner: AbortSignal | undefined
    let inputMessageID: string | undefined
    let finalMessageID: string | undefined
    try {
      input.onSessionStarted?.(session)
      if (input.signal?.aborted) {
        await abortBridge.trigger()
        throw defaultAbortError(input.signal)
      }
      const runPrompt = () =>
        SessionPrompt.prompt({
          sessionID: session.id,
          model: { providerID: input.model.providerID, modelID: input.model.modelID },
          agent: input.agent,
          author: input.author ?? input.agent,
          ...(input.tools ? { tools: { ...input.tools } } : {}),
          parts: [{ type: "text", text: input.promptText }],
        })
      const result = input.withExecutionContext ? await input.withExecutionContext(runPrompt) : await runPrompt()
      if (result.info.role !== "assistant" || result.info.sessionID !== session.id) {
        throw createError(session.kind, `${input.agent} returned a Message outside its child assistant reply`)
      }
      inputMessageID = result.info.parentID
      finalMessageID = result.info.id
      promptGenerationOwner = verifyPromptGenerationOwner({
        sessionID: session.id,
        finalMessageID: result.info.id,
        authority: SessionPrompt,
        label: `subagent child ${session.id}`,
      })
      if (input.signal?.aborted) {
        throw defaultAbortError(input.signal)
      }
      const hardError = input.classifyFinalMessageError?.({ session, agent: input.agent, finalMessage: result })
      if (hardError) throw hardError
      if (result.info.error && Message.AbortedError.isInstance(result.info.error)) {
        throw new Message.AbortedError(result.info.error.data, { cause: result.info.error })
      }
      if (!isCompletedReplyToUserMessage(result, inputMessageID)) {
        throw createError(session.kind, `${input.agent} returned an unsettled child reply`)
      }
      const handoff = extractTextHandoff(result)
      if (input.requireTextHandoff !== false && !handoff) {
        throw createError(session.kind, `${input.agent} returned an empty text handoff`)
      }
      await SessionStatus.set(
        session.id,
        { type: "terminal", reason: "completed", final_message_id: finalMessageID },
        { promptGenerationOwner, inputMessageID },
      )
      if (input.dispatchStopHook !== false) {
        await dispatchLifecycleHook({
          name: "subagent.stop",
          projectDir: session.directory,
          input: {
            sessionID: session.id,
            ...(input.parentSessionID ? { parentSessionID: input.parentSessionID } : {}),
            agent: input.agent,
            finalMessageID,
          },
          output: { text: handoff },
        })
      }
      return {
        session,
        finalMessage: result,
        finalMessageID,
        inputMessageID,
        handoff,
        streamErrors,
      }
    } catch (error) {
      if (
        input.signal?.aborted ||
        isExecutionCancellationError(error) ||
        (error != null && Message.AbortedError.isInstance(error))
      ) {
        if (input.signal?.aborted) {
          await cancel({ session, origin: cancelOrigin(), cascade: false })
        }
        await SessionStatus.set(
          session.id,
          {
            type: "terminal",
            reason: "aborted",
            error: input.signal?.aborted ? defaultAbortError(input.signal).message : (error as Error).message,
            ...(finalMessageID ? { final_message_id: finalMessageID } : {}),
          },
          { promptGenerationOwner, inputMessageID },
        )
      } else {
        await SessionStatus.set(
          session.id,
          {
            type: "terminal",
            reason: "error",
            error: error instanceof Error ? error.message : String(error),
            ...(finalMessageID ? { final_message_id: finalMessageID } : {}),
          },
          { promptGenerationOwner, inputMessageID },
        )
      }
      throw error
    } finally {
      errorUnsub()
      abortBridge.dispose()
    }
  }

  function createHandle(
    session: Session.Info,
    input: SubagentTurnExecutionInput,
  ): SubagentRunHandle {
    const cancelOrigin = createCancellationOriginResolver({
      signal: input.signal,
      targetSessionID: session.id,
      fallback: input.fallbackCancellation,
    })
    const completion = executeTurnOnSession(session, input, cancelOrigin)
    return {
      session,
      completion,
      cancel: async (override) => {
        const origin = override
          ? createExecutionCancellationOrigin({
              ...input.fallbackCancellation,
              ...override,
              targetSessionID: session.id,
            })
          : cancelOrigin()
        await cancel({ session, origin, cascade: false })
      },
    }
  }

  /** Spawns a fresh child session and starts its bounded subagent turn. */
  export async function spawn(input: SubagentSpawnInput): Promise<SubagentRunHandle> {
    if (input.signal?.aborted) {
      throw defaultAbortError(input.signal)
    }
    const child = await Session.createNext({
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
    if (input.signal?.aborted) {
      throw defaultAbortError(input.signal)
    }
    const session = input.permission
      ? await Session.setPermission({ sessionID: input.sessionID, permission: input.permission, delegation: input.delegation })
      : await Session.get(input.sessionID)
    return createHandle(session, input)
  }

  /** Forks a source session at an optional message boundary and runs a turn on the fork. */
  export async function fork(input: SubagentForkInput): Promise<SubagentRunHandle> {
    if (input.signal?.aborted) {
      throw defaultAbortError(input.signal)
    }
    const forked = await Session.fork({
      sessionID: input.sourceSessionID,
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

  function toManagedSnapshot(entry: ManagedSubagentEntry): ManagedSubagentRunSnapshot {
    return {
      sessionID: entry.sessionID,
      parentSessionID: entry.parentSessionID,
      title: entry.title,
      agent: entry.agent,
      model: entry.model,
      readOnly: entry.readOnly,
      forked: entry.forked,
      status: entry.status,
      startedAt: entry.startedAt,
      ...(entry.endedAt !== undefined ? { endedAt: entry.endedAt } : {}),
      ...(entry.finalMessageID !== undefined ? { finalMessageID: entry.finalMessageID } : {}),
      ...(entry.handoff !== undefined ? { handoff: entry.handoff } : {}),
      ...(entry.error !== undefined ? { error: entry.error } : {}),
    }
  }

  function pruneSettledManagedRuns(store: ManagedSubagentStore, parentSessionID: string): void {
    const ids = store.byParentID.get(parentSessionID)
    if (!ids || ids.size <= MAX_MANAGED_RUNS_PER_PARENT) return
    const entries = [...ids]
      .map((id) => store.bySessionID.get(id))
      .filter((item): item is ManagedSubagentEntry => Boolean(item))
      .sort((left, right) => {
        const leftActive = left.status === "running" ? 1 : 0
        const rightActive = right.status === "running" ? 1 : 0
        return leftActive - rightActive || left.startedAt - right.startedAt
      })
    while (ids.size > MAX_MANAGED_RUNS_PER_PARENT && entries.length > 0) {
      const candidate = entries.shift()!
      if (candidate.status === "running") break
      ids.delete(candidate.sessionID)
      store.bySessionID.delete(candidate.sessionID)
    }
  }

  function cancelEntryInBackground(entry: ManagedSubagentEntry, reason: string): void {
    if (entry.status !== "running") return
    entry.controller?.abort(new Error(reason))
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
      await Promise.allSettled(running.map((entry) => entry.settledPromise))
      store.bySessionID.clear()
      store.byParentID.clear()
    },
    "runtime-managed-subagents",
  )

  /**
   * Registers an active spawned, forked, or resumed subagent handle under its
   * owning `parentSessionID`, attaching a safe completion observer so background
   * runs settle deterministically without unhandled promise rejections.
   */
  export function registerManagedRun(input: RegisterManagedSubagentRunInput): ManagedSubagentRunSnapshot {
    const store = managedSubagentStore()
    const sessionID = input.handle.session.id
    const existing = store.bySessionID.get(sessionID)
    if (existing && existing.status === "running") {
      throw new Error(`Subagent session ${sessionID} already has an active run in progress`)
    }
    const entry: ManagedSubagentEntry = {
      sessionID,
      parentSessionID: input.parentSessionID,
      title: input.handle.session.title,
      agent: input.agent,
      model: input.model,
      readOnly: input.readOnly === true,
      forked: input.forked === true || existing?.forked === true,
      status: "running",
      startedAt: Date.now(),
      handle: input.handle,
      controller: input.controller,
      activeWaiters: 0,
      consumedByParent: false,
      settledPromise: Promise.resolve(),
    }
    const emitSettled = () => {
      if (!input.onSettled) return
      if (entry.status !== "completed" && entry.status !== "error") return
      queueMicrotask(() => {
        try {
          input.onSettled?.(toManagedSnapshot(entry), {
            consumedByParent: entry.consumedByParent,
            activeWaiters: entry.activeWaiters,
          })
        } catch {
          // Never allow observer errors to destabilize managed run tracking.
        }
      })
    }
    entry.settledPromise = input.handle.completion.then(
      (outcome) => {
        // Monotonic terminal guard: if cancelManagedRun already forced a terminal
        // aborted state after its wait budget expired, never regress back to completed.
        if (entry.status !== "running") return
        entry.title = outcome.session.title
        entry.status = "completed"
        entry.endedAt = Date.now()
        entry.finalMessageID = outcome.finalMessageID
        entry.handoff = outcome.handoff
        entry.error = undefined
        emitSettled()
      },
      (error) => {
        if (entry.status !== "running") return
        const isAbort =
          Boolean(input.controller?.signal.aborted) ||
          isExecutionCancellationError(error) ||
          (error != null && Message.AbortedError.isInstance(error)) ||
          (error instanceof DOMException && error.name === "AbortError")
        entry.status = isAbort ? "aborted" : "error"
        entry.endedAt = Date.now()
        entry.error = error instanceof Error ? error.message : String(error)
        emitSettled()
      },
    )
    store.bySessionID.set(sessionID, entry)
    let children = store.byParentID.get(input.parentSessionID)
    if (children) {
      // Refresh parent recency for bounded LRU eviction of idle parent sessions.
      store.byParentID.delete(input.parentSessionID)
    } else {
      children = new Set()
    }
    store.byParentID.set(input.parentSessionID, children)
    children.add(sessionID)
    pruneSettledManagedRuns(store, input.parentSessionID)
    if (store.byParentID.size > MAX_TRACKED_PARENTS) {
      for (const [candidateParentID, candidateChildren] of store.byParentID) {
        if (store.byParentID.size <= MAX_TRACKED_PARENTS) break
        if (candidateParentID === input.parentSessionID) continue
        let hasRunning = false
        for (const childID of candidateChildren) {
          if (store.bySessionID.get(childID)?.status === "running") {
            hasRunning = true
            break
          }
        }
        if (hasRunning) continue
        for (const childID of candidateChildren) {
          store.bySessionID.delete(childID)
        }
        store.byParentID.delete(candidateParentID)
      }
    }
    return toManagedSnapshot(entry)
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

  function extractErrorText(error: unknown): string {
    if (!error || typeof error !== "object") return "Subagent turn failed"
    const record = error as { name?: unknown; message?: unknown; data?: { message?: unknown } }
    if (typeof record.data?.message === "string" && record.data.message.trim()) return record.data.message
    if (typeof record.message === "string" && record.message.trim()) return record.message
    if (typeof record.name === "string" && record.name.trim()) return record.name
    return "Subagent turn failed"
  }

  /**
   * Projects durable session-local delegated child sessions directly from
   * SQLite (`session` + `message` + `part`) so `list`/`get`/`wait`/`cancel`
   * survive host restarts and `Instance` disposal with zero schema migration.
   */
  function readPersistedManagedRuns(
    parentSessionID: string,
    targetSessionID?: string,
  ): ManagedSubagentRunSnapshot[] {
    const activeProjectID = ProjectInstanceContext.tryUse()?.project.id
    try {
      return Database.use((db) => {
        const conditions = [
          eq(SessionTable.parent_id, parentSessionID),
          sql`json_extract(${SessionTable.metadata}, '$.delegation.kind') = 'session-local'`,
          sql`NOT EXISTS (
            SELECT 1 FROM protocol_event
            WHERE aggregate_type = 'session'
              AND aggregate_id = ${SessionTable.id}
              AND type = 'session.deleted'
          )`,
        ]
        if (targetSessionID) {
          conditions.push(eq(SessionTable.id, targetSessionID))
        }
        if (activeProjectID) {
          conditions.push(eq(SessionTable.project_id, activeProjectID))
        }
        const rows = db
          .select({
            id: SessionTable.id,
            parent_id: SessionTable.parent_id,
            title: SessionTable.title,
            metadata: SessionTable.metadata,
            time_created: SessionTable.time_created,
            time_updated: SessionTable.time_updated,
          })
          .from(SessionTable)
          .where(and(...conditions))
          .orderBy(desc(SessionTable.time_created), desc(SessionTable.id))
          .limit(targetSessionID ? 1 : MAX_MANAGED_RUNS_PER_PARENT)
          .all()

        if (rows.length === 0) return []

        // Fetch ONLY the latest user and latest assistant message per child session
        // via SQLite window functions instead of pulling full message histories into JS RAM.
        const sessionIDs = rows.map((row) => row.id)
        const latestMessageRows = db.all<{
          id: string
          session_id: string
          time_created: number
          data: string | Omit<Message.Info, "id" | "sessionID">
        }>(sql`
          WITH ranked AS (
            SELECT
              id,
              session_id,
              time_created,
              data,
              ROW_NUMBER() OVER (
                PARTITION BY session_id, json_extract(data, '$.role')
                ORDER BY time_created DESC, id DESC
              ) AS rn
            FROM message
            WHERE session_id IN (SELECT value FROM json_each(${JSON.stringify(sessionIDs)}))
              AND json_extract(data, '$.role') IN ('user', 'assistant')
          )
          SELECT id, session_id, time_created, data
          FROM ranked
          WHERE rn = 1
        `)

        const latestUserBySession = new Map<
          string,
          { id: string; session_id: string; time_created: number; data: Omit<Message.Info, "id" | "sessionID"> }
        >()
        const latestAssistantBySession = new Map<
          string,
          { id: string; session_id: string; time_created: number; data: Omit<Message.Info, "id" | "sessionID"> }
        >()
        for (const rawRow of latestMessageRows) {
          const parsedData = (
            typeof rawRow.data === "string" ? JSON.parse(rawRow.data) : rawRow.data
          ) as Omit<Message.Info, "id" | "sessionID">
          const msgRow = {
            id: rawRow.id,
            session_id: rawRow.session_id,
            time_created: rawRow.time_created,
            data: parsedData,
          }
          if (parsedData.role === "user" && !latestUserBySession.has(msgRow.session_id)) {
            latestUserBySession.set(msgRow.session_id, msgRow)
          } else if (parsedData.role === "assistant" && !latestAssistantBySession.has(msgRow.session_id)) {
            latestAssistantBySession.set(msgRow.session_id, msgRow)
          }
        }

        // Batch-load parts for all completed latest assistant replies in one query instead of N.
        const completedAssistantIDs: string[] = []
        for (const row of rows) {
          const latestUser = latestUserBySession.get(row.id)
          const latestAssistant = latestAssistantBySession.get(row.id)
          const assistantInfo =
            latestAssistant && latestAssistant.data.role === "assistant"
              ? (latestAssistant.data as Omit<Message.Assistant, "id" | "sessionID">)
              : undefined
          if (
            latestAssistant &&
            assistantInfo &&
            (!latestUser || assistantInfo.parentID === latestUser.id) &&
            !assistantInfo.error &&
            assistantInfo.time.completed !== undefined
          ) {
            completedAssistantIDs.push(latestAssistant.id)
          }
        }

        const handoffByMessageID = new Map<string, string>()
        if (completedAssistantIDs.length > 0) {
          const partRows = db
            .select({
              message_id: PartTable.message_id,
              data: PartTable.data,
            })
            .from(PartTable)
            .where(inArray(PartTable.message_id, completedAssistantIDs))
            .orderBy(asc(PartTable.time_created), asc(PartTable.id))
            .all()
          const textsByMessage = new Map<string, string[]>()
          for (const part of partRows) {
            if (part.data.type !== "text") continue
            const text = (part.data as { text?: string }).text?.trim()
            if (!text) continue
            const bucket = textsByMessage.get(part.message_id)
            if (bucket) bucket.push(text)
            else textsByMessage.set(part.message_id, [text])
          }
          for (const [messageID, chunks] of textsByMessage) {
            handoffByMessageID.set(messageID, chunks.join("\n\n"))
          }
        }

        return rows.map((row) => {
          const delegation =
            row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
              ? ((row.metadata as { delegation?: Record<string, unknown> }).delegation ?? {})
              : {}
          const latestUser = latestUserBySession.get(row.id)
          const latestAssistant = latestAssistantBySession.get(row.id)
          const latestUserInfo =
            latestUser && latestUser.data.role === "user"
              ? (latestUser.data as Omit<Message.User, "id" | "sessionID">)
              : undefined
          const latestAssistantInfo =
            latestAssistant && latestAssistant.data.role === "assistant"
              ? (latestAssistant.data as Omit<Message.Assistant, "id" | "sessionID">)
              : undefined

          const agent =
            latestAssistantInfo?.agent ??
            latestUserInfo?.agent ??
            (typeof delegation.parentAgent === "string" && delegation.parentAgent.trim()
              ? delegation.parentAgent
              : "coding")
          const model =
            latestAssistantInfo?.providerID && latestAssistantInfo?.modelID
              ? { providerID: latestAssistantInfo.providerID, modelID: latestAssistantInfo.modelID }
              : latestUserInfo?.model
                ? { providerID: latestUserInfo.model.providerID, modelID: latestUserInfo.model.modelID }
                : (parseDelegationModel(delegation.model) ?? { providerID: "unknown", modelID: "unknown" })

          let status: ManagedSubagentRunStatus = "aborted"
          let endedAt: number | undefined = row.time_updated
          let finalMessageID: string | undefined
          let handoff: string | undefined
          let error: string | undefined

          const assistantMatchesLatestUser =
            Boolean(latestAssistant && latestAssistantInfo) &&
            (!latestUser || latestAssistantInfo!.parentID === latestUser.id)

          if (assistantMatchesLatestUser && latestAssistant && latestAssistantInfo) {
            finalMessageID = latestAssistant.id
            if (latestAssistantInfo.error) {
              const isAbort =
                Message.AbortedError.isInstance(latestAssistantInfo.error) ||
                (latestAssistantInfo.error as { name?: unknown }).name === "ProcessExecutionInterruptedError"
              status = isAbort ? "aborted" : "error"
              endedAt = latestAssistantInfo.time.completed ?? row.time_updated
              error = extractErrorText(latestAssistantInfo.error)
            } else if (latestAssistantInfo.time.completed !== undefined) {
              status = "completed"
              endedAt = latestAssistantInfo.time.completed
              handoff = handoffByMessageID.get(latestAssistant.id)
            } else {
              status = "aborted"
              endedAt = row.time_updated
              error = "Subagent run interrupted before completion"
            }
          } else {
            status = "aborted"
            endedAt = row.time_updated
            error = "Subagent run interrupted before completion"
          }

          return {
            sessionID: row.id,
            parentSessionID: row.parent_id ?? parentSessionID,
            title: row.title,
            agent,
            model,
            readOnly: delegation.readOnly === true,
            forked: delegation.forked === true,
            status,
            startedAt: row.time_created,
            ...(endedAt !== undefined ? { endedAt } : {}),
            ...(finalMessageID !== undefined ? { finalMessageID } : {}),
            ...(handoff !== undefined ? { handoff } : {}),
            ...(error !== undefined ? { error } : {}),
          } satisfies ManagedSubagentRunSnapshot
        })
      })
    } catch (error) {
      log.warn("failed to read persisted managed subagent runs", {
        parentSessionID,
        ...(targetSessionID ? { targetSessionID } : {}),
        error: error instanceof Error ? error.message : String(error),
      })
      return []
    }
  }

  export function getManagedRun(parentSessionID: string, sessionID: string): ManagedSubagentRunSnapshot | undefined {
    const entry = managedSubagentStore().bySessionID.get(sessionID)
    if (entry && entry.parentSessionID === parentSessionID) {
      return toManagedSnapshot(entry)
    }
    return readPersistedManagedRuns(parentSessionID, sessionID)[0]
  }

  export function listManagedRuns(parentSessionID: string): ManagedSubagentRunSnapshot[] {
    const store = managedSubagentStore()
    const merged = new Map<string, ManagedSubagentRunSnapshot>()
    const ids = store.byParentID.get(parentSessionID)
    if (ids) {
      for (const id of ids) {
        const entry = store.bySessionID.get(id)
        if (entry && entry.parentSessionID === parentSessionID) {
          merged.set(entry.sessionID, toManagedSnapshot(entry))
        }
      }
    }
    for (const persisted of readPersistedManagedRuns(parentSessionID)) {
      if (!merged.has(persisted.sessionID)) {
        merged.set(persisted.sessionID, persisted)
      }
    }
    return [...merged.values()]
      .sort((left, right) => right.startedAt - left.startedAt)
      .slice(0, MAX_MANAGED_RUNS_PER_PARENT)
  }

  export async function waitManagedRuns(input: {
    readonly parentSessionID: string
    readonly sessionIDs: readonly string[]
    readonly waitMs?: number
    readonly signal?: AbortSignal
  }): Promise<{
    readonly snapshots: ManagedSubagentRunSnapshot[]
    readonly allSettled: boolean
    readonly timedOut: boolean
  }> {
    const store = managedSubagentStore()
    const uniqueIDs = [...new Set(input.sessionIDs)]
    const resolved = uniqueIDs.map((id) => {
      const entry = store.bySessionID.get(id)
      if (entry && entry.parentSessionID === input.parentSessionID) {
        return { kind: "live" as const, entry }
      }
      const persisted = readPersistedManagedRuns(input.parentSessionID, id)[0]
      if (persisted) {
        return { kind: "persisted" as const, snapshot: persisted }
      }
      throw new Error(`Managed subagent '${id}' was not found under parent session ${input.parentSessionID}`)
    })
    const active = resolved
      .filter((item): item is { kind: "live"; entry: ManagedSubagentEntry } => item.kind === "live")
      .map((item) => item.entry)
      .filter((entry) => entry.status === "running")
    let timedOut = false
    if (active.length > 0) {
      input.signal?.throwIfAborted()
      const waitMs = Math.max(0, Math.min(input.waitMs ?? 30_000, 120_000))
      if (waitMs === 0) {
        timedOut = active.some((entry) => entry.status === "running")
      } else {
        const allDone = Promise.allSettled(active.map((entry) => entry.settledPromise)).then(() => "settled" as const)
        let timer: ReturnType<typeof setTimeout> | undefined
        let onAbort: (() => void) | undefined
        for (const entry of active) entry.activeWaiters += 1
        try {
          const outcome = await Promise.race([
            allDone,
            new Promise<"timeout">((resolve) => {
              timer = setTimeout(() => resolve("timeout"), waitMs)
              timer.unref?.()
            }),
            ...(input.signal
              ? [
                  new Promise<never>((_, reject) => {
                    onAbort = () => reject(defaultAbortError(input.signal!, "Subagent wait aborted"))
                    if (input.signal!.aborted) {
                      onAbort()
                      return
                    }
                    input.signal!.addEventListener("abort", onAbort, { once: true })
                  }),
                ]
              : []),
          ])
          timedOut = outcome === "timeout" && active.some((entry) => entry.status === "running")
        } finally {
          for (const entry of active) entry.activeWaiters = Math.max(0, entry.activeWaiters - 1)
          if (timer !== undefined) clearTimeout(timer)
          if (onAbort && input.signal) input.signal.removeEventListener("abort", onAbort)
        }
      }
    }
    for (const item of resolved) {
      if (item.kind === "live" && item.entry.status !== "running") {
        item.entry.consumedByParent = true
      }
    }
    const snapshots = resolved.map((item) => (item.kind === "live" ? toManagedSnapshot(item.entry) : item.snapshot))
    const allSettled = snapshots.every((item) => item.status !== "running")
    return { snapshots, allSettled, timedOut }
  }

  export function markManagedRunConsumed(parentSessionID: string, sessionID: string): void {
    const store = managedSubagentStore()
    const entry = store.bySessionID.get(sessionID)
    if (entry && entry.parentSessionID === parentSessionID) {
      entry.consumedByParent = true
    }
  }

  export async function cancelManagedRun(input: {
    readonly parentSessionID: string
    readonly sessionID: string
    readonly reason?: string
  }): Promise<ManagedSubagentRunSnapshot> {
    const store = managedSubagentStore()
    const entry = store.bySessionID.get(input.sessionID)
    if (!entry || entry.parentSessionID !== input.parentSessionID) {
      const persisted = readPersistedManagedRuns(input.parentSessionID, input.sessionID)[0]
      if (persisted) return persisted
      throw new Error(`Managed subagent '${input.sessionID}' was not found under parent session ${input.parentSessionID}`)
    }
    if (entry.status === "running") {
      const reason = input.reason ?? `Cancelled by parent session ${input.parentSessionID}`
      entry.controller?.abort(new Error(reason))
      await entry.handle.cancel({ reason })
      await Promise.race([
        entry.settledPromise,
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 2_000)
          t.unref?.()
        }),
      ])
      if (entry.status === "running") {
        entry.status = "aborted"
        entry.endedAt = Date.now()
        entry.error = reason
      }
    }
    return toManagedSnapshot(entry)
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
