import { Bus } from "@/bus"
import { CapabilityRules } from "@/capability/rules"
import { dispatchRuntimeDeclarativeHook } from "@/hooks/runtime"
import { Session } from "@/session"
import { isCompletedReplyToUserMessage } from "@/session/completed-reply"
import { Message } from "@/session/message"
import {
  createExecutionCancellationOrigin,
  isExecutionCancellationError,
  isTaskWideCancellationReason,
  type ExecutionCancellationOrigin,
} from "@/session/prompt/cancellation"
import type { SessionKind } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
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
}

export interface SubagentForkInput extends SubagentTurnExecutionInput {
  readonly sourceSessionID: string
  readonly messageID?: string
  readonly purpose?: "fork" | "side-chat"
}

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
      const result = await SessionPrompt.prompt(
        {
          sessionID: session.id,
          model: { providerID: input.model.providerID, modelID: input.model.modelID },
          agent: input.agent,
          author: input.author ?? input.agent,
          ...(input.tools ? { tools: { ...input.tools } } : {}),
          parts: [{ type: "text", text: input.promptText }],
        },
        input.permission
          ? {
              beforeLoop: async () => {
                await Session.setPermission({ sessionID: session.id, permission: input.permission! })
              },
            }
          : undefined,
      )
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
        await dispatchRuntimeDeclarativeHook({
          name: "subagent.stop",
          projectDir: input.projectDirectory ?? session.directory,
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
    const existing = await Session.get(input.sessionID)
    if (input.permission) {
      await Session.setPermission({ sessionID: existing.id, permission: input.permission })
    }
    return createHandle(existing, input)
  }

  /** Forks a source session at an optional message boundary and runs a turn on the fork. */
  export async function fork(input: SubagentForkInput): Promise<SubagentRunHandle> {
    if (input.signal?.aborted) {
      throw defaultAbortError(input.signal)
    }
    const forked = await Session.fork({
      sessionID: input.sourceSessionID,
      messageID: input.messageID,
      purpose: input.purpose,
    })
    if (input.permission) {
      await Session.setPermission({ sessionID: forked.id, permission: input.permission })
    }
    return createHandle(forked, input)
  }

  /** Awaits the settled outcome of a spawned, resumed, or forked subagent run. */
  export async function awaitResult(handle: SubagentRunHandle): Promise<SubagentTurnOutcome> {
    return handle.completion
  }
}
