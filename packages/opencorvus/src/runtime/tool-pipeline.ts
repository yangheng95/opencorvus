import type { ModelMessage, StopCondition, Tool, ToolSet } from "ai"
import { copyToolCoordinationBindings, requiresSettledSiblings, toolExecutionModeOf } from "@/tool/execution-mode"
import { assertToolExecutionDeadline, type ToolExecutionDeadline } from "@/tool/execution-deadline"
import { withStreamActivity, type StreamActivityMonitor } from "@/util/stream-activity"

/**
 * Strip local `.execute` callbacks before passing tools to the AI SDK stream.
 *
 * The provider stream still performs full JSON/schema validation, tool-call
 * repair, and `tool-input-*` / `tool-call` framing, while guaranteeing zero
 * local side effects can start before the stream finishes cleanly.
 */
export function projectWireToolsForStream<T extends ToolSet>(tools: T): T {
  const projected: Record<string, Tool> = {}
  for (const [name, definition] of Object.entries(tools)) {
    if (!definition) continue
    const { execute: _execute, ...wireDefinition } = definition as Tool & { execute?: unknown }
    projected[name] = copyToolCoordinationBindings(definition as object, wireDefinition as Tool)
  }
  return projected as T
}

export type CollectedToolCall = {
  toolCallId: string
  toolName: string
  input: unknown
  stepKey?: string
  providerMetadata?: Record<string, unknown>
}

export type CollectedReasoningPart = {
  text: string
  providerMetadata?: Record<string, unknown>
}

export type CollectedTextPart = {
  text: string
  providerMetadata?: Record<string, unknown>
}

export type ToolBatchCallOutcome =
  | {
      status: "completed"
      toolCallId: string
      toolName: string
      input: unknown
      output: unknown
    }
  | {
      status: "error"
      toolCallId: string
      toolName: string
      input: unknown
      error: unknown
    }

export interface ToolExecutionBatchMonitor {
  readonly signal: AbortSignal
  readonly monitor: StreamActivityMonitor
  beginCall(toolCallId: string): () => void
  holdDeadline(toolCallId: string, deadline: ToolExecutionDeadline): Disposable
  observe(): void
  timedOut(): boolean
  dispose(): void
}

export function createToolExecutionBatchMonitor(input: {
  idleMs: number
  signal: AbortSignal
  label?: string
  publishActivityMonitor?: (monitor: StreamActivityMonitor) => () => void
}): ToolExecutionBatchMonitor {
  const activeCalls = new Set<string>()
  const monitor = withStreamActivity({
    idleMs: input.idleMs,
    maxPauseMs: input.idleMs,
    signal: input.signal,
    label: input.label ?? "session-tool",
    describePause: () => [...activeCalls].map((id) => `tool-call:${id}`).join(", "),
  })
  const retract = input.publishActivityMonitor?.(monitor)

  return {
    signal: monitor.signal,
    monitor,
    beginCall(toolCallId: string) {
      activeCalls.add(toolCallId)
      monitor.pause()
      let settled = false
      return () => {
        if (settled) return
        settled = true
        activeCalls.delete(toolCallId)
        monitor.resume()
      }
    },
    holdDeadline(toolCallId: string, deadline: ToolExecutionDeadline): Disposable {
      assertToolExecutionDeadline(deadline)
      if (!activeCalls.has(toolCallId)) {
        throw new Error("Execution deadline requires the exact active SDK Tool call")
      }
      return monitor.holdPauseUntil(deadline.settlementDeadlineAt)
    },
    observe() {
      monitor.observe()
    },
    timedOut() {
      return monitor.timedOut()
    },
    dispose() {
      retract?.()
      monitor.dispose()
      activeCalls.clear()
    },
  }
}

export async function resolveToolExecutionOutput(
  raw: unknown,
  signal: AbortSignal,
  onChunk?: () => void,
): Promise<unknown> {
  if (raw && typeof (raw as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function") {
    let last: unknown = undefined
    for await (const item of raw as AsyncIterable<unknown>) {
      signal.throwIfAborted()
      onChunk?.()
      last = item
    }
    return last
  }
  return await raw
}

export type SpeculativeToolExecution = {
  readonly promise: Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }>
  readonly abort: () => void
}

/**
 * Start a side-effect-free read-only tool call speculatively while the Phase-1
 * LLM stream is still delivering subsequent calls or text. Errors are boxed
 * inside the returned promise so aborting/discarding on stream retry never
 * surfaces an unhandled rejection.
 */
export function startSpeculativeToolExecution(input: {
  call: CollectedToolCall
  execute: NonNullable<Tool["execute"]>
  messages: ModelMessage[]
  externalAbort: AbortSignal
}): SpeculativeToolExecution {
  const controller = new AbortController()
  const onExternalAbort = () => controller.abort(input.externalAbort.reason)
  if (input.externalAbort.aborted) {
    controller.abort(input.externalAbort.reason)
  } else {
    input.externalAbort.addEventListener("abort", onExternalAbort, { once: true })
  }
  const promise: SpeculativeToolExecution["promise"] = (async () => {
    try {
      controller.signal.throwIfAborted()
      const raw = input.execute(input.call.input, {
        toolCallId: input.call.toolCallId,
        messages: input.messages,
        abortSignal: controller.signal,
        context: undefined,
      })
      const value = await resolveToolExecutionOutput(raw, controller.signal)
      return { ok: true as const, value }
    } catch (error) {
      return { ok: false as const, error }
    } finally {
      input.externalAbort.removeEventListener("abort", onExternalAbort)
    }
  })()
  return {
    promise,
    abort() {
      if (!controller.signal.aborted) {
        controller.abort(new Error("Speculative read-only tool execution cancelled"))
      }
    },
  }
}

export async function executeCollectedToolCalls(input: {
  calls: readonly CollectedToolCall[]
  tools: ToolSet
  messages: ModelMessage[]
  monitor: ToolExecutionBatchMonitor
  externalAbort: AbortSignal
  /** Optional Phase-1 speculative read-only executions keyed by `toolCallId`. */
  speculativeExecutions?: Map<string, SpeculativeToolExecution>
  beforeExecute?: (
    call: CollectedToolCall,
    tool: Tool,
  ) => Promise<{ fatal?: boolean; error?: unknown } | void> | { fatal?: boolean; error?: unknown } | void
  /** Persists the result; a returned value replaces the raw output in the batch outcome. */
  onCompleted: (call: CollectedToolCall, output: unknown) => Promise<unknown> | unknown
  /** Persists the failure; a returned `error` replaces the raw error in the batch outcome. */
  onError: (
    call: CollectedToolCall,
    error: unknown,
  ) => Promise<{ fatal?: boolean; error?: unknown } | void> | { fatal?: boolean; error?: unknown } | void
}): Promise<{
  outcomes: ToolBatchCallOutcome[]
  fatalError?: unknown
}> {
  // Preflight can settle later calls before any earlier execution starts.
  // Record each receipt at its original position, independent of settlement order.
  const outcomes: Array<ToolBatchCallOutcome | undefined> = []
  let fatalError: unknown

  type AdmittedCall = {
    index: number
    call: CollectedToolCall
    execute: NonNullable<Tool["execute"]>
    mode: ReturnType<typeof toolExecutionModeOf>
  }
  const admitted: AdmittedCall[] = []
  const afterSiblings: AdmittedCall[] = []

  async function recordFailure(index: number, call: CollectedToolCall, error: unknown, fatal = false) {
    const verdict = await input.onError(call, error)
    outcomes[index] = {
      status: "error",
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: call.input,
      error: verdict?.error ?? error,
    }
    if (fatal || verdict?.fatal) fatalError ??= error
  }

  const discardSpeculative = (toolCallId: string) => {
    const spec = input.speculativeExecutions?.get(toolCallId)
    if (!spec) return
    input.speculativeExecutions!.delete(toolCallId)
    spec.abort()
  }

  try {
    // Run deterministic pre-execution checks (doom-loop classification, lazy pre-mutation snapshot)
    // in exact provider emission order before launching the coordinated concurrent batch.
    for (const [index, call] of input.calls.entries()) {
      if (fatalError !== undefined) break
      if (input.monitor.timedOut() || input.externalAbort.aborted) {
        fatalError = input.monitor.signal.reason ?? input.externalAbort.reason
        break
      }
      const definition = Object.prototype.hasOwnProperty.call(input.tools, call.toolName)
        ? input.tools[call.toolName]
        : undefined
      const execute = definition?.execute
      if (!definition || !execute) {
        discardSpeculative(call.toolCallId)
        await recordFailure(
          index,
          call,
          new Error(`Tool "${call.toolName}" is not available in the current execution surface.`),
        )
        continue
      }

      if (input.beforeExecute) {
        let verdict: Awaited<ReturnType<typeof input.beforeExecute>>
        try {
          verdict = await input.beforeExecute(call, definition)
        } catch (error) {
          discardSpeculative(call.toolCallId)
          if (input.monitor.timedOut() || input.externalAbort.aborted) {
            fatalError = input.monitor.signal.reason ?? input.externalAbort.reason ?? error
            break
          }
          await recordFailure(index, call, error)
          continue
        }
        // A receipt write failure belongs to the batch, not to preflight.
        if (verdict?.error !== undefined) {
          discardSpeculative(call.toolCallId)
          await recordFailure(index, call, verdict.error, verdict.fatal)
          continue
        }
      }
      const group = requiresSettledSiblings(definition) ? afterSiblings : admitted
      group.push({ index, call, execute, mode: toolExecutionModeOf(definition as object, call.input) })
    }

    async function settle(group: AdmittedCall[]) {
      if (group.length === 0 || fatalError !== undefined || input.externalAbort.aborted || input.monitor.timedOut()) return
      const settled = await Promise.allSettled(
        group.map(async ({ index, call, execute }) => {
          const finishCall = input.monitor.beginCall(call.toolCallId)
          const speculative = input.speculativeExecutions?.get(call.toolCallId)
          if (speculative) input.speculativeExecutions!.delete(call.toolCallId)
          const onMonitorAbort = speculative ? () => speculative.abort() : undefined
          if (onMonitorAbort) {
            if (input.monitor.signal.aborted) onMonitorAbort()
            else input.monitor.signal.addEventListener("abort", onMonitorAbort, { once: true })
          }
          try {
            input.monitor.signal.throwIfAborted()
            let output: unknown
            if (speculative) {
              const boxed = await speculative.promise
              if (!boxed.ok) throw boxed.error
              output = boxed.value
            } else {
              const raw = execute(call.input, {
                toolCallId: call.toolCallId,
                messages: input.messages,
                abortSignal: input.monitor.signal,
                context: undefined,
              })
              output = await resolveToolExecutionOutput(raw, input.monitor.signal, () => input.monitor.observe())
            }
            // A dispatched tool can return an actual receipt while stopping
            // (including the prefix of a partially executed action batch).
            // Persist that result. Cancellation still stops subsequent waves
            // and terminates the turn after the running calls have settled.
            const persisted = await input.onCompleted(call, output)
            outcomes[index] = {
              status: "completed",
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              input: call.input,
              output: persisted === undefined ? output : persisted,
            }
          } catch (error) {
            if (input.monitor.timedOut() || input.externalAbort.aborted) {
              fatalError ??= input.monitor.signal.reason ?? input.externalAbort.reason ?? error
              return undefined
            }
            await recordFailure(index, call, error)
          } finally {
            if (onMonitorAbort) input.monitor.signal.removeEventListener("abort", onMonitorAbort)
            finishCall()
          }
        }),
      )
      // The caller disposes the shared monitor and converges open parts on exit.
      // Keep it alive until every launched call releases its own activity hold.
      const failures = settled.flatMap((result) => result.status === "rejected" ? [result.reason] : [])
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, "Failed to settle tool calls")
    }

    // Partition admitted calls into explicit ordered execution waves directly
    // from tool execution mode: contiguous `ordinary` calls execute in parallel
    // while `serialized` and `turn_control_exclusive` calls execute strictly
    // one-by-one without relying solely on upstream WeakMap lock wrappers.
    const waves: AdmittedCall[][] = []
    for (const entry of admitted) {
      if (entry.mode === "ordinary") {
        const currentWave = waves.at(-1)
        if (currentWave && currentWave[0]!.mode === "ordinary") {
          currentWave.push(entry)
        } else {
          waves.push([entry])
        }
      } else {
        waves.push([entry])
      }
    }

    // Coordinator slots are released before onCompleted/onError writes the
    // receipt. A later revision must observe the commit, not just that release.
    for (const wave of waves) {
      await settle(wave)
    }
    for (const call of afterSiblings) await settle([call])

    if (fatalError === undefined && (input.monitor.timedOut() || input.externalAbort.aborted)) {
      fatalError = input.monitor.signal.reason ?? input.externalAbort.reason
    }

    return { outcomes: outcomes.filter((outcome) => outcome !== undefined), fatalError }
  } finally {
    if (input.speculativeExecutions && input.speculativeExecutions.size > 0) {
      const pendingSpecs = [...input.speculativeExecutions.values()]
      input.speculativeExecutions.clear()
      for (const spec of pendingSpecs) spec.abort()
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          Promise.allSettled(pendingSpecs.map((spec) => spec.promise)),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 250)
          }),
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
  }
}

export async function isStopConditionMet(
  stopWhen: StopCondition<ToolSet> | Array<StopCondition<ToolSet>> | undefined,
  completedStepCount: number,
): Promise<boolean> {
  if (!stopWhen) return true
  const conditions = Array.isArray(stopWhen) ? stopWhen : [stopWhen]
  if (conditions.length === 0) return true
  const steps = Array.from({ length: completedStepCount }, () => ({}) as never)
  for (const condition of conditions) {
    if (await condition({ steps })) return true
  }
  return false
}

export async function buildFollowUpToolStepMessages(input: {
  reasoning?: readonly CollectedReasoningPart[]
  text?: string
  textParts?: readonly CollectedTextPart[]
  calls: readonly CollectedToolCall[]
  outcomes: readonly ToolBatchCallOutcome[]
  tools: ToolSet
}): Promise<ModelMessage[]> {
  const assistantContent: Array<
    | { type: "reasoning"; text: string; providerOptions?: Record<string, unknown> }
    | { type: "text"; text: string; providerOptions?: Record<string, unknown> }
    | {
        type: "tool-call"
        toolCallId: string
        toolName: string
        input: unknown
        providerOptions?: Record<string, unknown>
      }
  > = []
  if (input.reasoning) {
    for (const item of input.reasoning) {
      if (!item.text && !item.providerMetadata) continue
      assistantContent.push({
        type: "reasoning",
        text: item.text,
        ...(item.providerMetadata ? { providerOptions: item.providerMetadata } : {}),
      })
    }
  }
  if (input.textParts && input.textParts.length > 0) {
    for (const part of input.textParts) {
      if (!part.text && !part.providerMetadata) continue
      assistantContent.push({
        type: "text",
        text: part.text,
        ...(part.providerMetadata ? { providerOptions: part.providerMetadata } : {}),
      })
    }
  } else if (input.text) {
    assistantContent.push({ type: "text", text: input.text })
  }
  const callMetadataByID = new Map<string, Record<string, unknown>>()
  for (const call of input.calls) {
    if (call.providerMetadata) {
      callMetadataByID.set(call.toolCallId, call.providerMetadata)
    }
    assistantContent.push({
      type: "tool-call",
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: call.input,
      ...(call.providerMetadata ? { providerOptions: call.providerMetadata } : {}),
    })
  }

  const toolContent: Array<{
    type: "tool-result"
    toolCallId: string
    toolName: string
    output:
      | { type: "text"; value: string }
      | { type: "json"; value: unknown }
      | { type: "error-text"; value: string }
      | Record<string, unknown>
    providerOptions?: Record<string, unknown>
  }> = []

  for (const outcome of input.outcomes) {
    const callProviderOptions = callMetadataByID.get(outcome.toolCallId)
    if (outcome.status === "completed") {
      const def = input.tools[outcome.toolName] as Tool | undefined
      let modelOutput: Record<string, unknown>
      if (typeof def?.toModelOutput === "function") {
        modelOutput = (await def.toModelOutput({
          toolCallId: outcome.toolCallId,
          input: outcome.input,
          output: outcome.output,
        } as never)) as unknown as Record<string, unknown>
      } else if (
        outcome.output &&
        typeof outcome.output === "object" &&
        typeof (outcome.output as { output?: unknown }).output === "string"
      ) {
        modelOutput = { type: "text", value: (outcome.output as { output: string }).output }
      } else if (typeof outcome.output === "string") {
        modelOutput = { type: "text", value: outcome.output }
      } else {
        modelOutput = { type: "json", value: outcome.output ?? null }
      }
      toolContent.push({
        type: "tool-result",
        toolCallId: outcome.toolCallId,
        toolName: outcome.toolName,
        output: modelOutput,
        ...(callProviderOptions ? { providerOptions: callProviderOptions } : {}),
      })
    } else {
      const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
      toolContent.push({
        type: "tool-result",
        toolCallId: outcome.toolCallId,
        toolName: outcome.toolName,
        output: { type: "error-text", value: message },
        ...(callProviderOptions ? { providerOptions: callProviderOptions } : {}),
      })
    }
  }

  return [
    { role: "assistant", content: assistantContent as never },
    { role: "tool", content: toolContent as never },
  ]
}
