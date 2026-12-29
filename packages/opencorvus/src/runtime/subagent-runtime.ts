import { sessionExecution } from "@/application/execution"
import { Bus } from "@/bus"
import { notifySubagentStop } from "@/hooks/runtime"
import { Identifier } from "@/id/id"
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
import { SessionStatus } from "@/session/status"
import { readSessionTerminalReceipt } from "@/session/terminal-receipt"
import { Database } from "@/storage/db"
import * as managed from "./managed-subagents"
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
  handoffText,
  emptyHandoffError,
} from "./subagent-history"
export {
  type SubagentAbortBridge,
  type SubagentRunHandle,
  type SubagentTurnExecutionInput,
  type ManagedSubagentRunStatus,
  type ManagedSubagentRunSnapshot,
} from "./subagent-history"

const log = Log.create({ service: "runtime.subagent" })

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
    const { signal } = input
    let promptGenerationOwner: AbortSignal | undefined
    let executionInputID: string | undefined
    let completed: SubagentTurnOutcome | undefined
    input.onSessionStarted?.(session)
    const runBody = async (): Promise<SubagentTurnOutcome> => {
      const errorUnsub = subscribeSessionStreamErrors({
        sessionID: session.id,
        agentID: input.agent,
        onError: (err) => streamErrors.push(err),
      })
      try {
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
        const result = await SessionPrompt.withPromptOwnerCapture(session.id, (owner, _started, generation) => {
          promptGenerationOwner = owner
          receipt.promptGeneration = generation
        }, runPrompt)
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
        const hookFeedback = await notifySubagentStop(session.directory, {
          sessionID: session.id,
          ...(session.parentID ? { parentSessionID: session.parentID } : {}),
          agent: input.agent,
          finalMessageID,
        }, handoff)
        return hookFeedback.length > 0 ? { ...completed, hookFeedback } : completed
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
    return input.withExecutionContext ? await input.withExecutionContext(runBody) : await runBody()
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

  export const registerManagedRun = managed.registerManagedRun
  export const getManagedRun = managed.getManagedRun
  export const isManagedRunConsumed = managed.isManagedRunConsumed
  export const observeManagedRuns = managed.observeManagedRuns
  export const listManagedRuns = managed.listManagedRuns
  export const listManagedRunPage = managed.listManagedRunPage
  export const waitManagedRuns = managed.waitManagedRuns
  export const bindManagedRunConsumption = managed.bindManagedRunConsumption
  export const cancelManagedRun = managed.cancelManagedRun

  /**
   * Cancels all running managed child subagent sessions owned by `parentSessionID`
   * recursively (descendants first) so explicit `stopBackground: true` aborts
   * terminate detached background subagents alongside background commands and shells.
   */
  export async function cancelRunningManagedRunsForParent(input: {
    readonly parentSessionID: string
    readonly reason: string
    readonly cancellation?: Partial<ExecutionCancellationOrigin>
  }): Promise<void> {
    const children = managed.listRunningManagedRunsForParent(input.parentSessionID)
    if (children.length === 0) return
    await Promise.allSettled(
      children.map(async (child) => {
        await cancelRunningManagedRunsForParent({
          parentSessionID: child.sessionID,
          reason: input.reason,
          cancellation: input.cancellation,
        })
        if (child.local) {
          await managed.cancelManagedRun({
            parentSessionID: input.parentSessionID,
            sessionID: child.sessionID,
            reason: input.reason,
            cancellation: input.cancellation,
          })
          return
        }
        const session = await Session.get(child.sessionID).catch(() => undefined)
        if (!session) return
        const origin = createExecutionCancellationOrigin({
          actor: input.cancellation?.actor ?? "user",
          source: input.cancellation?.source ?? "session.abort",
          surface: input.cancellation?.surface ?? "api",
          reason: input.reason,
          targetSessionID: session.id,
          ...(input.cancellation?.requestID ? { requestID: input.cancellation.requestID } : {}),
        })
        await defaultCancelSession({ session, origin })
      }),
    )
  }
}
