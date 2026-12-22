import type { ModelMessage, Tool, ToolSet } from "ai"
import { isComputerDeclaration, type ComputerTarget } from "@/provider/computer-tool"
import { copyToolCoordinationBindings, requiresSettledSiblings, toolExecutionModeOf, ToolResultDelivery } from "@/tool/execution-mode"
import { assertToolExecutionDeadline, type ToolExecutionDeadline } from "@/tool/execution-deadline"
import { withStreamActivity, type StreamActivityMonitor } from "@/util/stream-activity"

// Only the execution surface owns this binding. The SDK receives a fresh
// declaration with neither a callback nor access to the local desktop target.
const localComputers = new WeakMap<object, { execute: NonNullable<Tool["execute"]>; target: ComputerTarget | null }>()

export function bindComputerExecutor(tool: Tool, execute: NonNullable<Tool["execute"]>, target: ComputerTarget | null) {
  if (!isComputerDeclaration(tool)) throw new Error("Expected OpenAI computer declaration")
  localComputers.set(tool, { execute, target })
  return tool
}

export function localComputer(tool?: Tool) {
  return tool && localComputers.get(tool)
}

export function localExecutor(tool?: Tool) {
  return isComputerDeclaration(tool) ? localComputer(tool)?.execute : tool?.execute
}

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
export async function abortSpeculativeExecutions(reads?: Map<string, SpeculativeToolExecution>, reason?: unknown) {
  if (!reads?.size) return
  const pending = Array.from(reads.values(), read => {
    read.abort(reason)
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
  const { signal } = input.monitor
  let fatalError: unknown
  let preempted = false
  const stopped = () => fatalError !== undefined || signal.aborted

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
    // Only the batch's own cancellation belongs to Session convergence.
    // A tool may have already failed when a notification observes the stop.
    if (signal.aborted && Object.is(error, signal.reason)) return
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
    spec.abort(signal.reason)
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
      const execute = localExecutor(definition)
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
        if (stopped()) {
          discardSpeculative(item.call.toolCallId)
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
      if (group.length === 0 || stopped()) {
        for (const item of group) discardSpeculative(item.call.toolCallId)
        return
      }
      const settled = await Promise.allSettled(
        group.map(async ({ index, call, execute }) => {
          const finishCall = input.monitor.beginCall(call.toolCallId)
          const speculative = input.speculativeExecutions?.get(call.toolCallId)
          if (speculative) input.speculativeExecutions!.delete(call.toolCallId)
          const monitor = speculative ? AbortSignal.any([signal]) : undefined
          const cancelRead = () => speculative?.abort(signal.reason)
          const delivery = speculative?.delivery ?? new ToolResultDelivery()
          try {
            if (monitor?.aborted) {
              cancelRead()
              await speculative?.promise
            } else monitor?.addEventListener("abort", cancelRead, { once: true })
            signal.throwIfAborted()
            let output: unknown
            if (speculative) {
              const boxed = await speculative.promise
              if (!boxed.ok) throw boxed.error
              output = boxed.value
            } else {
              const raw = execute(call.input, {
                toolCallId: call.toolCallId,
                messages: input.messages,
                abortSignal: signal,
                context: delivery,
              })
              output = await resolveToolExecutionOutput(raw, signal, () => input.monitor.observe())
            }
            const persisted = await input.onCompleted(call, output)
            outcomes[index] = {
              status: "completed",
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              input: call.input,
              output: persisted === undefined ? output : persisted,
            }
          } catch (error) {
            await recordFailure(index, call, error)
            return
          } finally {
            monitor?.removeEventListener("abort", cancelRead)
            finishCall()
          }
          // The receipt is committed. Publication faults belong to batch settlement.
          delivery.delivered()
        }),
      )
      const failures = settled.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, "Failed to settle tool calls")
    }

    for (let waveIdx = 0; waveIdx < plannedWaves.length; waveIdx++) {
      if (stopped()) break
      if (waveIdx > 0 && input.shouldPreemptRemainingWaves && (await input.shouldPreemptRemainingWaves())) {
        if (signal.aborted) break
        preempted = true
        for (let remIdx = waveIdx; remIdx < plannedWaves.length; remIdx++) {
          for (const skipped of plannedWaves[remIdx]!) {
            discardSpeculative(skipped.call.toolCallId)
            await recordFailure(skipped.index, skipped.call, new ToolWavePreemptedError(), false)
            if (stopped()) break
          }
          if (stopped()) break
        }
        break
      }
      const admittedGroup = await admitWave(plannedWaves[waveIdx]!)
      if (stopped()) break
      if (discarded.length) await Promise.allSettled(discarded.splice(0))
      await settle(admittedGroup)
    }
  } finally {
    await abortSpeculativeExecutions(input.speculativeExecutions, signal.reason)
    if (discarded.length) await Promise.allSettled(discarded)
  }

  // The Session still owns the batch while abandoned reads settle.
  return {
    outcomes: outcomes.filter((outcome) => outcome !== undefined),
    fatalError: fatalError === undefined ? signal.reason : fatalError,
    ...(preempted ? { preempted: true } : {}),
  }
}
