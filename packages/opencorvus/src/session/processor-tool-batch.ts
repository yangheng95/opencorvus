import type { createProcessorAttempts } from "./processor-attempts"
import { Message } from "./message"
import { FifoPermitPool } from "@/util/queue"
import { SessionSummary } from "./summary"
import type { LLM } from "./llm"
import { isSelfCommittedCompletionTool, isSelfCommittedToolMetadata } from "@/tool/execution-mode"
import { toolFailureCauseFromUnknown } from "./tool-failure-cause"
import { type ToolResultControl } from "./tool-result-control"
import {
  abortSpeculativeExecutions,
  executeCollectedToolCalls,
  ToolWavePreemptedError,
  type CollectedToolCall,
  type SpeculativeToolExecution,
} from "@/runtime/tool-pipeline"
import { cloneToolInputForPersistence } from "@/tool/result-attachment-materialization"
import { normalizeToolResult, SESSION_TOOL_NOTICE } from "./tool-result-normalization"
import { recoverCompletedToolResult } from "./tool-result-recovery"
import { SessionInbox } from "./inbox"
import { SessionRuntimeContext } from "./runtime-context"
import {
  RepeatedToolCallSoftWarningError,
  RepeatedToolCallHardBreakerError,
  withSystemReminder,
  repeatMetadata,
  repeatFailure,
  evaluateRepeatedToolCall,
} from "./repeated-tool-call"
import * as continuation from "./processor-continuation"
import * as parts from "./processor-parts"
import type { createProcessorToolState } from "./processor-tool-state"

import type { RepeatedToolCallDecision } from "./processor-continuation"

const { log } = parts
const { ToolBatchTimeout } = continuation
export interface BatchContext {
  input: Parameters<typeof createProcessorToolState>[0]
  toolState: ReturnType<typeof createProcessorToolState>
  attempts: ReturnType<typeof createProcessorAttempts>
  toolLoop: continuation.ToolLoopState
  streamInput: LLM.StreamInput
  stepMessages: LLM.StreamInput["messages"]
  pendingBatchToolCalls: Map<string, CollectedToolCall>
  speculativeStepExecutions: Map<string, SpeculativeToolExecution>
  applyToolResultControl(control: ToolResultControl | undefined): void
  persistToolCallError: ReturnType<typeof toolErrorWriter>
  lastStepKey?: string
  lastAttemptNumber: number
  requestDeferred: boolean
  settleStepFinish(snapshot?: boolean): Promise<void>
}
export function createStagedCalls(input: BatchContext["input"], tools: BatchContext["toolState"]) {
  const {
    processorSession,
    activeToolParts,
    withToolPartLock,
    retireToolInputDraft,
    priorToolPart,
    persistedToolPart,
    toolStartTime,
    discardToolInputDraft,
  } = tools

  const stagedCalls = new Map<string, { request: Message.ToolPart; draft?: Message.ToolPart }>()
  const retireStagedPhase1Calls = async (reason: string) => {
    const failures: unknown[] = []
    for (const [id, call] of stagedCalls) {
      try {
        // A write may have committed before delivery rejected. Only retire a live draft.
        if (call.draft && persistedToolPart(id)?.id !== call.draft.id) {
          await discardToolInputDraft(call.draft, reason)
        }
        stagedCalls.delete(id)
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, reason)
  }
  const commitStagedPhase1ToolParts = async (signal?: AbortSignal) => {
    for (const [toolCallId, call] of stagedCalls) {
      await withToolPartLock(toolCallId, async () => {
        if (stagedCalls.get(toolCallId) !== call) return
        const { request: staged, draft } = call
        const existing = priorToolPart(toolCallId)
        if (existing && (existing.state.status === "running" || existing.state.status === "completed")) {
          if (draft && draft.id !== existing.id) await retireToolInputDraft(draft)
          activeToolParts.set(toolCallId, existing)
          stagedCalls.delete(toolCallId)
          return
        }
        // Only emit PartRemoved if an unpromoted draft has a different ID than the promoted running Part.
        if (draft && draft.id !== staged.id) {
          await retireToolInputDraft(draft)
          call.draft = undefined
        }
        const metadata = staged.metadata
        const nextPart: Message.ToolPart = {
          id: staged.id,
          messageID: input.assistantMessage.id,
          sessionID: input.assistantMessage.sessionID,
          type: "tool",
          callID: toolCallId,
          tool: staged.tool,
          state: {
            status: "running",
            input: cloneToolInputForPersistence(staged.state.input),
            time: { start: toolStartTime(staged) },
          },
          ...(metadata ? { metadata: metadata as Record<string, unknown> } : {}),
        }
        const part = signal
          ? await processorSession.updatePartWithSignal(signal, nextPart)
          : await processorSession.updatePart(nextPart)
        if (part.type === "tool" && part.state.status === "running") {
          activeToolParts.set(toolCallId, part)
        }
        stagedCalls.delete(toolCallId)
      })
    }
  }
  return { stagedCalls, retireStagedPhase1Calls, commitStagedPhase1ToolParts }
}
export function toolErrorWriter(input: BatchContext["input"], tools: BatchContext["toolState"]) {
  const { processorSession, activeToolParts, mcpAppCalls, withToolPartLock, openPartForFailure, toolStartTime } = tools

  const persistToolCallError = async (errorInput: {
    toolCallId: string
    toolName: string
    input?: unknown
    error: unknown
    classification: "tool-input-invalid" | "tool-execution"
    signal?: AbortSignal
    decision?: RepeatedToolCallDecision
  }): Promise<boolean> => {
    let accepted = false
    await withToolPartLock(errorInput.toolCallId, async () => {
      const match = openPartForFailure(errorInput.toolCallId)
      if (match) {
        const resolvedInput =
          errorInput.input === undefined ? match.state.input : cloneToolInputForPersistence(errorInput.input)
        const kind =
          errorInput.error instanceof RepeatedToolCallSoftWarningError
            ? "repeated-tool-call-warning"
            : errorInput.error instanceof RepeatedToolCallHardBreakerError
              ? "repeated-tool-call-hard-break"
              : errorInput.error instanceof ToolWavePreemptedError
                ? "tool-wave-preempted"
                : errorInput.classification
        const cause = toolFailureCauseFromUnknown({
          error: errorInput.error,
          originSite: "session.processor.tool-error",
          classification: errorInput.classification,
          kind,
          data: {
            toolCallId: errorInput.toolCallId,
            toolName: errorInput.toolName,
          },
        })
        const { reminder, metadata } = repeatFailure(errorInput.decision, errorInput.error, cause)
        if (reminder) {
          log.warn("repeated identical tool call error advisory", {
            sessionID: input.sessionID,
            tool: errorInput.toolName,
            toolCallId: errorInput.toolCallId,
          })
        }
        const failure = reminder ? { ...cause, message: withSystemReminder(cause.message, reminder) } : cause
        if (!(await recoverCompletedToolResult(match))) {
          const updatedPart = {
            ...match,
            state: {
              status: "error" as const,
              input: resolvedInput,
              failure,
              ...(metadata ? { metadata } : {}),
              time: Message.completedToolTime(toolStartTime(match)),
            },
          }
          if (errorInput.signal) await processorSession.updatePartWithSignal(errorInput.signal, updatedPart)
          else await processorSession.updatePart(updatedPart)
        }
        activeToolParts.delete(errorInput.toolCallId)
        accepted = true
      }
    })
    mcpAppCalls.delete(errorInput.toolCallId)
    return accepted
  }
  return persistToolCallError
}
export async function executeBatch(
  ctx: BatchContext &
    Pick<ReturnType<typeof createStagedCalls>, "retireStagedPhase1Calls" | "commitStagedPhase1ToolParts"> & {
      idleMs: number
      visibleCalendar?: string
    },
) {
  const {
    input,
    toolLoop,
    streamInput,
    stepMessages,
    pendingBatchToolCalls,
    speculativeStepExecutions,
    applyToolResultControl,
    persistToolCallError,
    settleStepFinish,
    lastStepKey,
    lastAttemptNumber,
    requestDeferred,
    retireStagedPhase1Calls,
    commitStagedPhase1ToolParts,
  } = ctx

  const {
    completeToolPart,
    beginToolBatch,
    endToolBatch,
    observeWorkspaceAccess,
    recordWorkspaceToolOutcome,
    publishSnapshotPatch,
  } = ctx.toolState

  const { trackCreatedPart } = ctx.attempts

  // Phase 2: Stream-then-Execute Harness ToolPipeline (zero open LLM stream; reuses any Phase-1 read-only prefetches).
  const batchCalls =
    requestDeferred || input.assistantMessage.error || input.assistantMessage.finish === "interrupted"
      ? []
      : [...pendingBatchToolCalls.values()]
  if (batchCalls.length === 0) {
    await settleStepFinish()
    await retireStagedPhase1Calls("Phase-1 stream deferred or produced zero local batch calls")
    await abortSpeculativeExecutions(speculativeStepExecutions)
  } else {
    let observedWorkspace = false
    try {
      await commitStagedPhase1ToolParts(input.abort)

      const batchMonitor = beginToolBatch(ctx.idleMs)
      const guardDecisions = new Map<CollectedToolCall, RepeatedToolCallDecision>()
      const admitted = new Set<CollectedToolCall>()
      let visibleCalendar = ctx.visibleCalendar
      let checkCatalog = input.resolvePendingSkillCatalogUpdate
      const contextCommit = new FifoPermitPool(1)
      try {
        const { fatalError } = await executeCollectedToolCalls({
          calls: batchCalls,
          tools: streamInput.tools,
          messages: stepMessages,
          monitor: batchMonitor,
          speculativeExecutions: speculativeStepExecutions,
          shouldPreemptRemainingWaves: () => SessionInbox.hasPendingNextStep(input.sessionID),
          beforeExecute: async (call, definition) => {
            const doomLoop = evaluateRepeatedToolCall(
              toolLoop,
              call.toolName,
              call.input,
              Date.now(),
              call.stepKey ?? lastStepKey,
              definition as object,
              streamInput.user?.id ?? input.assistantMessage.parentID,
            )
            guardDecisions.set(call, doomLoop)
            if (doomLoop.action === "soft_warn") {
              log.warn("repeated identical tool call soft warning", {
                sessionID: input.sessionID,
                tool: call.toolName,
                consecutiveCalls: doomLoop.count,
                cycleLength: doomLoop.cycleLength,
                sameStepCount: doomLoop.sameStepCount,
                liveProcessPoll: doomLoop.liveProcessPoll,
              })
              return { error: new RepeatedToolCallSoftWarningError(doomLoop.message!), fatal: false }
            }
            if (doomLoop.action === "hard_break") {
              log.warn("repeated identical tool call hard circuit breaker", {
                sessionID: input.sessionID,
                tool: call.toolName,
                consecutiveCalls: doomLoop.count,
                cycleLength: doomLoop.cycleLength,
                sameStepCount: doomLoop.sameStepCount,
                liveProcessPoll: doomLoop.liveProcessPoll,
              })
              return { error: new RepeatedToolCallHardBreakerError(doomLoop.message!), fatal: true }
            }
            const observation = observeWorkspaceAccess(call.toolName, call.input)
            if (observation) {
              await observation
              observedWorkspace = true
            }
            admitted.add(call)
          },
          onCompleted: async (call, rawOutput) => {
            recordWorkspaceToolOutcome(call.toolName, call.input, "completed")
            const output = normalizeToolResult(rawOutput)
            // The unchanged-result reminder is part of the persisted Tool result,
            // so the UI, later steps and compaction all read the same text.
            const guardDecision = guardDecisions.get(call)
            const advisory = guardDecision?.recordCompletion?.(output)
            if (advisory) {
              log.warn("repeated identical tool call advisory", {
                sessionID: input.sessionID,
                tool: call.toolName,
                toolCallId: call.toolCallId,
              })
            }
            const toolDef = streamInput.tools[call.toolName] as object | undefined
            const selfCommitted = isSelfCommittedCompletionTool(toolDef) || isSelfCommittedToolMetadata(output.metadata)
            const notices: string[] = []
            let persistedMetadata = output.metadata
            if (!selfCommitted && advisory && guardDecision) {
              notices.push(withSystemReminder("", advisory))
              persistedMetadata = { ...persistedMetadata, ...repeatMetadata(guardDecision, "advisory") }
            }
            // A rejected ToolPart never delivered its notices. Keep them
            // available to the next completion until the write commits.
            const commit = async () => {
              const skill = !selfCommitted && (await checkCatalog?.())
              const calendar =
                !selfCommitted && visibleCalendar !== undefined && SessionRuntimeContext.calendarChange(visibleCalendar)
              for (const update of [calendar, skill]) {
                if (!update) continue
                notices.push(update.text)
                persistedMetadata = SessionRuntimeContext.attachToolMetadata(persistedMetadata, update.metadata)
              }
              if (notices.length)
                persistedMetadata = { ...persistedMetadata, [SESSION_TOOL_NOTICE]: notices.join("\n\n") }
              const control = await completeToolPart(
                {
                  toolCallId: call.toolCallId,
                  input: call.input,
                  output: { ...output, metadata: persistedMetadata },
                  signal: batchMonitor.signal,
                },
                (partID) => trackCreatedPart(lastAttemptNumber, partID),
                toolDef,
              )
              if (calendar) visibleCalendar = undefined
              if (skill) checkCatalog = undefined
              return control
            }
            const control = selfCommitted ? await commit() : await contextCommit.run(commit)
            applyToolResultControl(control)
          },
          onError: async (call, error) => {
            // Preempted waves and rejected calls also receive error receipts.
            if (admitted.has(call)) recordWorkspaceToolOutcome(call.toolName, call.input, "error", error)
            await persistToolCallError({
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              input: call.input,
              error,
              classification: "tool-execution",
              decision: guardDecisions.get(call),
            })
            if (error instanceof Error && error.name === "McpCatalogBindingStaleError") return { fatal: true }
          },
        })
        // Distinguish the monitor's own timeout from caller cancellation.
        if (batchMonitor.monitor.timedOut() && fatalError === batchMonitor.signal.reason) {
          throw new ToolBatchTimeout({ message: batchMonitor.signal.reason.message }, { cause: fatalError })
        }
        if (fatalError !== undefined) throw fatalError
      } finally {
        endToolBatch(batchMonitor)
      }
    } finally {
      await settleStepFinish()
      const published = await publishSnapshotPatch()
      if (published || observedWorkspace) {
        await SessionSummary.summarize({
          sessionID: input.sessionID,
          checkpointOwner: published ? undefined : input.assistantMessage.id,
        })
      }
    }
  }
}
