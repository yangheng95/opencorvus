import type { ModelMessage, Tool, ToolSet } from "ai"
import { copyToolCoordinationBindings, requiresSettledSiblings, toolExecutionModeOf, ToolResultDelivery } from "@/tool/execution-mode"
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

export class ToolWavePreemptedError extends Error {
  constructor(
    message = "Skipped before execution because a new user steering message arrived; review the user's updated instructions before deciding whether this tool call is still needed.",
  ) {
    super(message)
    this.name = "ToolWavePreemptedError"
  }
}

export interface ToolExecutionBatchMonitor {
  readonly signal: AbortSignal
  readonly monitor: StreamActivityMonitor
  beginCall(toolCallId: string): () => void
  holdDeadline(toolCallId: string, deadline: ToolExecutionDeadline): void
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
  // A call owns its finite hold through progress flush and terminal persistence.
  const activeCalls = new Map<string, Disposable | undefined>()
  const monitor = withStreamActivity({
    idleMs: input.idleMs,
    maxPauseMs: input.idleMs,
    signal: input.signal,
    label: input.label ?? "session-tool",
    describePause: () => [...activeCalls.keys()].map((id) => `tool-call:${id}`).join(", "),
  })
  const retract = input.publishActivityMonitor?.(monitor)

  return {
    signal: monitor.signal,
    monitor,
    beginCall(toolCallId: string) {
      activeCalls.set(toolCallId, undefined)
      monitor.pause()
      let settled = false
      return () => {
        if (settled) return
        settled = true
        activeCalls.get(toolCallId)?.[Symbol.dispose]()
        activeCalls.delete(toolCallId)
        monitor.resume()
      }
    },
    holdDeadline(toolCallId: string, deadline: ToolExecutionDeadline) {
      assertToolExecutionDeadline(deadline)
      if (!activeCalls.has(toolCallId)) {
        throw new Error("Execution deadline requires the exact active SDK Tool call")
      }
      if (activeCalls.get(toolCallId)) throw new Error("Tool call already owns an execution deadline")
      activeCalls.set(toolCallId, monitor.holdPauseUntil(deadline.settlementDeadlineAt))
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
  readonly delivery: ToolResultDelivery
  readonly promise: Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }>
  readonly abort: (reason?: unknown) => void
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
  const signal = AbortSignal.any([input.externalAbort, controller.signal])
  const delivery = new ToolResultDelivery()
  const promise: SpeculativeToolExecution["promise"] = (async () => {
    try {
      signal.throwIfAborted()
      const raw = input.execute(input.call.input, {
        toolCallId: input.call.toolCallId,
        messages: input.messages,
        abortSignal: signal,
        context: delivery,
      })
      const value = await resolveToolExecutionOutput(raw, signal)
      return { ok: true as const, value }
    } catch (error) {
      return { ok: false as const, error }
    }
  })()
  return {
    delivery,
    promise,
    abort(reason = new Error("Speculative read-only tool execution cancelled")) {
      controller.abort(reason)
    },
  }
}

/** Cancel all unclaimed reads before waiting for any one of them to close. */
export async function abortSpeculativeExecutions(reads?: Map<string, SpeculativeToolExecution>) {
  if (!reads?.size) return
  const pending = Array.from(reads.values(), read => {
    read.abort()
    return read.promise
  })
  reads.clear()
  await Promise.allSettled(pending)
}

export async function executeCollectedToolCalls(input: {
  calls: readonly CollectedToolCall[]
  tools: ToolSet
  messages: ModelMessage[]
  monitor: ToolExecutionBatchMonitor
  externalAbort: AbortSignal
  /** Optional Phase-1 speculative read-only executions keyed by `toolCallId`. */
  speculativeExecutions?: Map<string, SpeculativeToolExecution>
  /**
   * Optional inter-wave preemption predicate (e.g. mid-turn user `next_step` steer).
   * Evaluated after at least one wave has completed; when `true`, remaining unstarted
   * waves are cancelled cleanly with `ToolWavePreemptedError` outcomes without
   * running `beforeExecute` or mutating workspace state.
   */
  shouldPreemptRemainingWaves?: () => Promise<boolean> | boolean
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
  preempted?: boolean
}> {
  // Preflight can settle later calls before any earlier execution starts.
  // Record each receipt at its original position, independent of settlement order.
  const outcomes: Array<ToolBatchCallOutcome | undefined> = []
  let fatalError: unknown
  let preempted = false

  type PlannedCall = {
    index: number
    call: CollectedToolCall
    definition?: Tool
    execute?: NonNullable<Tool["execute"]>
    mode: ReturnType<typeof toolExecutionModeOf>
    afterSiblings: boolean
  }

  type AdmittedCall = {
    index: number
    call: CollectedToolCall
    execute: NonNullable<Tool["execute"]>
  }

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

  const discarded: Promise<unknown>[] = []
  const discardSpeculative = (toolCallId: string) => {
    const spec = input.speculativeExecutions?.get(toolCallId)
    if (!spec) return
    input.speculativeExecutions!.delete(toolCallId)
    spec.abort()
    discarded.push(spec.promise)
  }

  try {
    // Partition calls into ordered execution waves directly from tool execution
    // mode first, so inter-wave steering preemption can skip remaining waves
    // BEFORE running `beforeExecute` (avoiding premature snapshots or repeat-guard entries).
    const ordinaryOrSerialized: PlannedCall[] = []
    const afterSiblings: PlannedCall[] = []
    for (const [index, call] of input.calls.entries()) {
      const definition = Object.prototype.hasOwnProperty.call(input.tools, call.toolName)
        ? input.tools[call.toolName]
        : undefined
      const execute = definition?.execute
      const isAfterSiblings = Boolean(definition && execute && requiresSettledSiblings(definition))
      const mode = definition && execute ? toolExecutionModeOf(definition as object, call.input) : "serialized"
      const planned: PlannedCall = {
        index,
        call,
        definition,
        execute,
        mode,
        afterSiblings: isAfterSiblings,
      }
      if (isAfterSiblings) {
        afterSiblings.push(planned)
      } else {
        ordinaryOrSerialized.push(planned)
      }
    }

    const plannedWaves: PlannedCall[][] = []
    for (const entry of ordinaryOrSerialized) {
      if (entry.definition && entry.execute && entry.mode === "ordinary") {
        const currentWave = plannedWaves.at(-1)
        if (
          currentWave &&
          currentWave[0]!.definition &&
          currentWave[0]!.execute &&
          currentWave[0]!.mode === "ordinary"
        ) {
          currentWave.push(entry)
        } else {
          plannedWaves.push([entry])
        }
      } else {
        plannedWaves.push([entry])
      }
    }
    for (const tail of afterSiblings) {
      plannedWaves.push([tail])
    }

    async function admitWave(wave: PlannedCall[]): Promise<AdmittedCall[]> {
      const admitted: AdmittedCall[] = []
      for (const item of wave) {
        if (fatalError !== undefined) {
          discardSpeculative(item.call.toolCallId)
          break
        }
        if (input.monitor.timedOut() || input.externalAbort.aborted) {
          discardSpeculative(item.call.toolCallId)
          fatalError = input.monitor.signal.reason ?? input.externalAbort.reason
          break
        }
        if (!item.definition || !item.execute) {
          discardSpeculative(item.call.toolCallId)
          await recordFailure(
            item.index,
            item.call,
            new Error(`Tool "${item.call.toolName}" is not available in the current execution surface.`),
          )
          continue
        }
        if (input.beforeExecute) {
          let verdict: Awaited<ReturnType<typeof input.beforeExecute>>
          try {
            verdict = await input.beforeExecute(item.call, item.definition)
          } catch (error) {
            discardSpeculative(item.call.toolCallId)
            if (input.monitor.timedOut() || input.externalAbort.aborted) {
              fatalError = input.monitor.signal.reason ?? input.externalAbort.reason ?? error
              break
            }
            await recordFailure(item.index, item.call, error)
            continue
          }
          if (verdict?.error !== undefined) {
            discardSpeculative(item.call.toolCallId)
            await recordFailure(item.index, item.call, verdict.error, verdict.fatal)
            continue
          }
        }
        admitted.push({ index: item.index, call: item.call, execute: item.execute })
      }
      return admitted
    }

    async function settle(group: AdmittedCall[]) {
      if (group.length === 0 || fatalError !== undefined || input.externalAbort.aborted || input.monitor.timedOut()) {
        for (const item of group) discardSpeculative(item.call.toolCallId)
        return
      }
      const settled = await Promise.allSettled(
        group.map(async ({ index, call, execute }) => {
          const finishCall = input.monitor.beginCall(call.toolCallId)
          const speculative = input.speculativeExecutions?.get(call.toolCallId)
          if (speculative) input.speculativeExecutions!.delete(call.toolCallId)
          const monitor = speculative ? AbortSignal.any([input.monitor.signal]) : undefined
          const cancelRead = () => speculative?.abort(input.monitor.signal.reason)
          try {
            if (monitor?.aborted) {
              cancelRead()
              await speculative?.promise
            } else monitor?.addEventListener("abort", cancelRead, { once: true })
            input.monitor.signal.throwIfAborted()
            const delivery = speculative?.delivery ?? new ToolResultDelivery()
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
                context: delivery,
              })
              output = await resolveToolExecutionOutput(raw, input.monitor.signal, () => input.monitor.observe())
            }
            const persisted = await input.onCompleted(call, output)
            // A discarded prefetch or a failed receipt never reaches this point.
            // Publish before the following serialized wave starts.
            delivery.delivered()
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
            monitor?.removeEventListener("abort", cancelRead)
            finishCall()
          }
        }),
      )
      const failures = settled.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, "Failed to settle tool calls")
    }

    let executedAtLeastOneWave = false
    for (let waveIdx = 0; waveIdx < plannedWaves.length; waveIdx++) {
      if (fatalError !== undefined || input.externalAbort.aborted || input.monitor.timedOut()) break
      if (executedAtLeastOneWave && input.shouldPreemptRemainingWaves && (await input.shouldPreemptRemainingWaves())) {
        preempted = true
        for (let remIdx = waveIdx; remIdx < plannedWaves.length; remIdx++) {
          for (const skipped of plannedWaves[remIdx]!) {
            discardSpeculative(skipped.call.toolCallId)
            await recordFailure(skipped.index, skipped.call, new ToolWavePreemptedError(), false)
            if (fatalError !== undefined) break
          }
          if (fatalError !== undefined) break
        }
        break
      }
      const admittedGroup = await admitWave(plannedWaves[waveIdx]!)
      if (fatalError !== undefined) break
      if (discarded.length) await Promise.allSettled(discarded.splice(0))
      await settle(admittedGroup)
      executedAtLeastOneWave = true
    }

    if (fatalError === undefined && (input.monitor.timedOut() || input.externalAbort.aborted)) {
      fatalError = input.monitor.signal.reason ?? input.externalAbort.reason
    }

    return {
      outcomes: outcomes.filter((outcome) => outcome !== undefined),
      fatalError,
      ...(preempted ? { preempted: true } : {}),
    }
  } finally {
    await abortSpeculativeExecutions(input.speculativeExecutions)
    if (discarded.length) await Promise.allSettled(discarded)
  }
}
