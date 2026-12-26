import { createProcessorStreamParts, type StreamedPart } from "./processor-stream-parts"
import { createHash as prefixHash } from "node:crypto"
import { RequestBudget } from "./request-budget"
import { SessionEventLog } from "./event-log"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { Message } from "./message"
import { safeStringify } from "@/util/log-safety"
import { createStepTimingTracker } from "@opencorvus-ai/util/token-throughput"
import { Identifier } from "@/id/id"
import { Session } from "."
import { SessionStatus } from "./status"
import { Plugin } from "@/plugin"
import { computerRequestMetadata } from "@/provider/computer-tool"
import { LLM } from "./llm"
import { recordProviderActivityEvent } from "./provider-activity-facts"
import { ContextBudget } from "./context-budget"
import {
  chunkHeartbeatKind,
  chunkRequiresReplayProtection,
  reasoningDeltaHasSemanticContent,
  type LLMActivityEvent,
} from "@/llm/activity"
import { toolInputIssues } from "@/llm/repair-hint"
import { type ToolResultControl } from "./tool-result-control"
import { parsePartialJson, StreamProviderError, ToolChoiceViolationError } from "ai"
import {
  abortSpeculativeExecutions,
  localComputer,
  localExecutor,
  projectWireToolsForStream,
  startSpeculativeToolExecution,
  type CollectedToolCall,
} from "@/runtime/tool-pipeline"
import { cloneToolInputForPersistence } from "@/tool/result-attachment-materialization"
import { Instance } from "@/project/instance"
import { isSpeculativeStreamReadOnlyBuiltin } from "@/permission/invocation"
import { normalizeToolResult, SESSION_TOOL_NOTICE } from "./tool-result-normalization"
import { reconcileToolRequestFact, toolRequestData } from "./tool-part-facts"
import { canonicalWireSha256 } from "@/util/canonical-digest"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { AgentTrace } from "@/trace"
import { createLLMStreamObservation, llmStreamEventType } from "@/util/llm-stream-observation"
import { observePendingToolInputStructure } from "@/util/pending-tool-input-observation"
import { requiresSettledSiblings, toolExecutionModeOf } from "@/tool/execution-mode"
import {
  DOOM_LOOP_THRESHOLD,
  RepeatedToolCallHardBreakerError,
  wouldSkipOrBreakRepeatCall,
  withSystemReminder,
  repeatMetadata,
  evaluateRepeatedToolCall,
} from "./repeated-tool-call"
import * as parts from "./processor-parts"
import { aggregateBilling } from "./usage-cost"

import type { RepeatedToolCallDecision } from "./processor-continuation"

import type { LLMActivityRun } from "@/llm/activity"
import type { BatchContext, createStagedCalls } from "./processor-tool-batch"
const { log } = parts
export type Admission =
  | {
      resolveStagedPart: (
        toolCallID: string,
        toolName: string,
        toolInput: Message.ToolInput,
      ) => Message.ToolPart | undefined
      onDurableToolRequestPersisted: () => void
    }
  | undefined
export type StepFinish = {
  reason: string
  tokens: Message.StepFinishPart["tokens"]
  cost: number
  billing?: Message.StepFinishPart["billing"]
  timing?: Message.StepFinishPart["timing"]
}
export interface StreamContext extends BatchContext {
  streamParts: ReturnType<typeof createProcessorStreamParts>
  wireTools: ReturnType<typeof projectWireToolsForStream>
  stagedCalls: ReturnType<typeof createStagedCalls>["stagedCalls"]
  options?: { beforeRequest(request: LLM.PreparedRequest): Promise<boolean> }
  admit(): Promise<void> | undefined
  activePhase1ToolAdmission: Admission
  acceptStepFinish(finish: StepFinish): void
  needsCompaction: boolean
  readonly parkAfterToolResult: boolean
  readonly coordinationHandoff: Extract<ToolResultControl, { kind: "handoff_drain" }> | undefined
  nextStepSequence: number
  pendingStart?: Extract<LLMActivityEvent, { type: "started" }>
}
export async function runStreamAttempt(run: LLMActivityRun, ctx: StreamContext) {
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
    options,
    wireTools,
    stagedCalls,
    admit,
    acceptStepFinish,
  } = ctx

  const {
    statusOwner,
    processorSession,
    activeToolParts,
    mcpAppToolLifecycles,
    mcpAppCalls,
    toolPauseOwner,
    withToolPartLock,
    publishToolInputDraft,
    retireToolInputDraft,
    priorToolPart,
    preserveSelfCommittedToolPart,
    toolStartTime,
    completeToolPart,
  } = ctx.toolState

  const { attemptScopes, trackCreatedPart, allocateAttemptPartID, trackToolCall, markToolExecutionStarted } =
    ctx.attempts

  const {
    textParts,
    reasoningParts,
    pendingReasoning,
    dirtyDrafts,
    draftPublisher,
    settleStreamedPartFlush,
    reasoningPublisher,
    settleReasoningFlush,
    closeStreamedPart,
    closeOpenParts,
  } = ctx.streamParts

  let attemptEnded = false
  await using _streamExit = {
    async [Symbol.asyncDispose]() {
      if (!attemptEnded) await streamInput.stream?.onAbort?.({ steps: [] })
    },
  }
  await abortSpeculativeExecutions(speculativeStepExecutions)
  pendingBatchToolCalls.clear()
  ctx.lastStepKey = undefined
  ctx.lastAttemptNumber = run.attempt
  ctx.activePhase1ToolAdmission = {
    resolveStagedPart(toolCallID, toolName, toolInput) {
      const staged = stagedCalls.get(toolCallID)?.request
      if (!staged) return undefined
      const incoming: Message.ToolPart = {
        ...staged,
        tool: toolName,
        state: {
          ...staged.state,
          input: cloneToolInputForPersistence(toolInput),
        },
      }
      const reconciled = reconcileToolRequestFact(toolRequestData(staged), toolRequestData(incoming))
      if (reconciled.kind === "conflict") {
        throw new Session.ImmutableContentError(
          `Tool request Part ${staged.id} conflicts with its immutable request fact — ${reconciled.description}`,
          "immutable_tool_request",
        )
      }
      return staged
    },
    onDurableToolRequestPersisted() {
      markToolExecutionStarted(run.attempt)
    },
  }
  let stepSawNonSpeculativeCall = false
  const speculativeStepCounts = new Map<string, number>()
  const speculativeBeforeHookCache = new Map<string, boolean>()
  const hasExternalBeforeHookForSpeculation = async (toolName: string): Promise<boolean> => {
    const cached = speculativeBeforeHookCache.get(toolName)
    if (cached !== undefined) return cached
    const hasHooks = await Plugin.hasToolExecuteBeforeHooks(toolName).catch(() => true)
    speculativeBeforeHookCache.set(toolName, hasHooks)
    return hasHooks
  }

  const observation = createLLMStreamObservation()
  const stepTimer = createStepTimingTracker()
  const streamRequest = LLM.streamRequestIdentity(streamInput)
  const activity = { id: run.id, attempt: run.attempt, assistantMessageID: input.assistantMessage.id }
  const recordObservation = (phase: "aborted" | "settled") => {
    try {
      if (!AgentTrace.isEnabled()) return
      const taskID = taskIDForSession(input.sessionID)
      if (!taskID) return
      const rawInputs: string[] = []
      for (const callID of attemptScopes.get(run.attempt)?.toolCallIDs ?? []) {
        const part = activeToolParts.get(callID)
        if (part?.state.status === "pending") rawInputs.push(part.state.raw)
      }
      const sourceUTF16Budget = Math.floor(AgentTrace.eventByteBudget() / 2)
      AgentTrace.recordLLMStreamObservation({
        taskID,
        sessionID: input.sessionID,
        streamRequest,
        activity,
        phase,
        observation: observation.snapshot(),
        pendingToolInputs: {
          ...observePendingToolInputStructure(rawInputs, sourceUTF16Budget),
          sourceUTF16Budget,
        },
      })
    } catch {
      log.warn("stream observation failed", { sessionID: input.sessionID, activityID: run.id, phase })
    }
  }
  const observeAbort = () => recordObservation("aborted")
  run.signal.addEventListener("abort", observeAbort, { once: true })
  await using _observationSettlement = {
    async [Symbol.asyncDispose]() {
      run.signal.removeEventListener("abort", observeAbort)
      recordObservation("settled")
    },
  }
  // The SDK stringifies errors with a second copy of the input.
  // Keep the field issues while the structured call is available.
  const invalidToolCalls = new Map<string, string | undefined>()
  const providerCalls = new Map<string, RepeatedToolCallDecision>()
  type PreparedStepState = {
    prefix?: Record<string, unknown>
    stepKey: string
  }
  const preparedSteps: PreparedStepState[] = []
  let activeStepState: PreparedStepState | undefined
  let currentStepState: PreparedStepState | undefined
  let preparation: Promise<unknown> | undefined
  await using _preparationSettlement = {
    async [Symbol.asyncDispose]() {
      // The SDK producer can still be preparing after the abortable
      // consumer exits. Join it before attempt cleanup owns its Parts;
      // the stream/abort path already carries its failure outcome.
      if (preparation) await Promise.allSettled([preparation])
    },
  }
  const request = await LLM.prepare({
    ...streamInput,
    messages: stepMessages,
    abort: run.signal,
    activity,
    tools: wireTools,
    onPreparedPrefix(system, tools, capacity) {
      const pin = GenomeTreeCache.currentPin()
      if (!pin || !activeStepState) return
      const budget = RequestBudget.estimate({ system, tools, messages: [] })
      const catalog = prefixHash("sha256")
        .update(
          JSON.stringify(
            Object.entries(tools).map(([id, tool]) => [id, RequestBudget.cachedToolPayload(id, tool).payloadText]),
          ),
        )
        .digest("hex")
      activeStepState.prefix = {
        control_kind: "rsi_prefix",
        provider: input.model.providerID,
        apiModel: input.model.api.id,
        family: pin.modelFamily,
        agent: input.assistantMessage.agent,
        catalog,
        epoch: SessionEventLog.latestSeq(input.sessionID, "compaction_checkpoint"),
        systemTokens: budget.systemTokensEst,
        toolSchemaTokens: budget.toolSchemaTokensEst,
        totalPrefixTokens: budget.systemTokensEst + budget.toolSchemaTokensEst,
        usableContextTokens: capacity,
      }
    },
    accountingStep: () => ({ stepKey: ctx.lastStepKey!, attempt: run.attempt + 1 }),
    prepareStep: (step) => {
      const preparing = (async () => {
        run.signal.throwIfAborted()
        const stepStartPartID = allocateAttemptPartID(run.attempt)
        await processorSession.updatePartWithSignal(run.signal, {
          id: stepStartPartID,
          messageID: input.assistantMessage.id,
          sessionID: input.sessionID,
          type: "step-start",
        })
        const stepState: PreparedStepState = {
          stepKey: `${input.assistantMessage.id}:${stepStartPartID}:${run.attempt}:${ctx.nextStepSequence++}`,
        }
        preparedSteps.push(stepState)
        activeStepState = stepState
        ctx.lastStepKey = stepState.stepKey
        run.signal.throwIfAborted()
        return await streamInput.prepareStep?.(step)
      })()
      preparation = preparing
      return preparing
    },
  })

  const send = options ? await options.beforeRequest(request) : true
  run.signal.throwIfAborted()
  if (!send) {
    attemptEnded = true
    ctx.requestDeferred = true
    return
  }
  await admit()
  run.signal.throwIfAborted()
  // The activity also covers preparation. Persist its actual
  // start once, after acceptance and before the first send.
  if (ctx.pendingStart) {
    recordProviderActivityEvent(input.assistantMessage.id, ctx.pendingStart)
    ctx.pendingStart = undefined
  }
  stepTimer.startStep()
  const stream = await request.start()

  // The prepared request starts the canonical @/llm/api wrapped stream.
  observation.start()
  let missedOutput: ToolChoiceViolationError | undefined
  let stepFinishReason: string | undefined
  for await (const value of stream.stream) {
    observation.received(value)
    let semanticChunkAccepted = false
    let heartbeatEligible = false
    try {
      run.bump("first-byte")
      if (chunkRequiresReplayProtection(value as unknown as Record<string, unknown>)) run.markReplayUnsafe()
      await streamInput.stream?.onChunk?.({ chunk: value } as never)
      observation.hookFinished()
      run.signal.throwIfAborted()
      switch (value.type) {
        case "start":
          observation.reject("control")
          SessionStatus.set(input.sessionID, { type: "streaming" }, statusOwner)
          break

        case "text-start":
        case "reasoning-start": {
          const type = value.type === "text-start" ? "text" : "reasoning"
          const parts = type === "text" ? textParts : reasoningParts
          if (parts.has(value.id)) {
            observation.reject("duplicate_start")
            break
          }
          const part: StreamedPart = {
            id: allocateAttemptPartID(run.attempt),
            messageID: input.assistantMessage.id,
            sessionID: input.assistantMessage.sessionID,
            type,
            text: "",
            time: { start: Date.now() },
            metadata: value.providerMetadata,
          }
          parts.set(value.id, part)
          await processorSession.updatePartWithSignal(run.signal, part)
          semanticChunkAccepted = true
          break
        }

        case "text-delta":
        case "reasoning-delta": {
          const parts = value.type === "text-delta" ? textParts : reasoningParts
          const part = parts.get(value.id)
          if (!part) {
            observation.reject("stream_mismatch")
            break
          }
          const start = part.text.length
          part.text += value.text
          if (value.text.length > 0) {
            if (part.type === "reasoning") stepTimer.markReasoningOutput(value.text)
            else stepTimer.markOutput()
          }
          if (value.providerMetadata) part.metadata = value.providerMetadata
          if (part.type === "reasoning") {
            if (value.text && !pendingReasoning.has(part)) pendingReasoning.set(part, start)
            if (reasoningDeltaHasSemanticContent(value.text)) reasoningPublisher.schedule(run.signal)
          } else {
            dirtyDrafts.add(part)
            draftPublisher.schedule(run.signal)
            await Session.updatePartDeltaWithSignal(run.signal, {
              sessionID: part.sessionID,
              messageID: part.messageID,
              partID: part.id,
              partType: part.type,
              field: "text",
              delta: value.text,
              value: part.text,
            })
          }
          semanticChunkAccepted = true
          break
        }

        case "text-end":
        case "reasoning-end": {
          const parts = value.type === "text-end" ? textParts : reasoningParts
          const part = parts.get(value.id)
          if (!part) {
            observation.reject("stream_mismatch")
            break
          }
          if (part.type === "reasoning") {
            await settleReasoningFlush(part, run.signal)
          } else {
            // A sibling text stream or Tool input can still own a pending snapshot.
            dirtyDrafts.delete(part)
            await draftPublisher.join()
            const output = await Plugin.trigger(
              "experimental.text.complete",
              { sessionID: part.sessionID, messageID: part.messageID, partID: part.id },
              { text: part.text },
            )
            part.text = output.text
          }
          if (value.providerMetadata) part.metadata = value.providerMetadata
          await closeStreamedPart(part, run.signal)
          parts.delete(value.id)
          semanticChunkAccepted = true
          break
        }

        case "tool-input-start": {
          const { id: toolCallID, toolName } = value
          if (!toolCallID) {
            observation.reject("missing_id")
            break
          }
          semanticChunkAccepted = await withToolPartLock(toolCallID, async () => {
            // A repeated start cannot replace an existing prefix or reopen a durable/staged call.
            if (priorToolPart(toolCallID) || stagedCalls.has(toolCallID)) {
              observation.reject("duplicate_start")
              return false
            }
            const lifecycle = mcpAppToolLifecycles.get(toolName)
            if (lifecycle) {
              await lifecycle.start(toolCallID)
              mcpAppCalls.set(toolCallID, lifecycle)
            }
            const part: Message.ToolPart = {
              id: Identifier.ascending("part"),
              messageID: input.assistantMessage.id,
              sessionID: input.assistantMessage.sessionID,
              type: "tool",
              tool: toolName,
              callID: toolCallID,
              state: { status: "pending", input: {}, raw: "", time: { start: Date.now() } },
            }
            await processorSession.updatePartWithSignal(run.signal, part)
            trackToolCall(run.attempt, toolCallID)
            activeToolParts.set(toolCallID, part)
            await publishToolInputDraft(part, run.signal)
            return true
          })
          break
        }

        case "tool-input-delta": {
          const { id: toolCallID, delta } = value
          if (!toolCallID || !delta) {
            observation.reject(!toolCallID ? "missing_id" : "empty_delta")
            break
          }
          const match = activeToolParts.get(toolCallID)
          if (match && match.state.status === "pending") {
            stepTimer.markOutput()
            match.state.raw += delta
            dirtyDrafts.add(match)
            draftPublisher.schedule(run.signal)
            const lifecycle = mcpAppCalls.get(toolCallID)
            if (lifecycle) {
              const partial = await parsePartialJson(match.state.raw)
              if (partial.value && typeof partial.value === "object" && !Array.isArray(partial.value)) {
                await lifecycle.partial(toolCallID, partial.value as Record<string, unknown>)
              }
            }
            semanticChunkAccepted = true
          } else {
            observation.reject(match || stagedCalls.has(toolCallID) ? "not_pending" : "unknown_tool")
          }
          break
        }

        case "tool-input-end":
          observation.reject("control")
          break

        case "tool-call": {
          if (ctx.coordinationHandoff) {
            throw new Error(
              `Unexpected tool call ${value.toolCallId} started after coordination handoff ${ctx.coordinationHandoff.request_id}`,
            )
          }
          stepTimer.markOutput()
          const isInvalidToolCall = Boolean(value.dynamic && value.invalid === true)
          if (isInvalidToolCall) {
            const issues = toolInputIssues(value.error)
            invalidToolCalls.set(value.toolCallId, issues && safeStringify(issues))
          }
          const definition = streamInput.tools[value.toolName]
          const hasLocalExecutor = typeof localExecutor(definition) === "function"
          const computer = localComputer(definition)
          const requestMetadata = computer
            ? computerRequestMetadata(value.toolCallId, value.providerMetadata, computer.target)
            : value.providerMetadata
          const deferToPhase2Batch = hasLocalExecutor && !isInvalidToolCall
          // Provider-executed tools (no local `.execute`) and Phase-1 SDK-rejected
          // calls persist immutable `tool_part_request` facts during the stream.
          // Validated local tools defer `tool_part_request` persistence until Phase 2
          // after `withLLMActivity` completes, keeping Phase 1 100% replay-safe.
          if (!deferToPhase2Batch) {
            markToolExecutionStarted(run.attempt)
            if (!hasLocalExecutor && !isInvalidToolCall) {
              run.pause(toolPauseOwner(value.toolCallId))
              stepTimer.pause(value.toolCallId)
            }
          }
          const persistedToolInput = cloneToolInputForPersistence(value.input)
          const running = await withToolPartLock(value.toolCallId, async () => {
            const match = priorToolPart(value.toolCallId)
            const committed = preserveSelfCommittedToolPart(
              match,
              value.toolName,
              persistedToolInput,
              streamInput.tools[value.toolName] as object | undefined,
            )
            if (committed) return false
            if (deferToPhase2Batch && (!match || match.state.status === "pending")) {
              const call = stagedCalls.get(value.toolCallId)
              const existingStaged = call?.request
              const candidate: Message.ToolPart = {
                id: existingStaged?.id ?? match?.id ?? Identifier.ascending("part"),
                messageID: input.assistantMessage.id,
                sessionID: input.assistantMessage.sessionID,
                type: "tool",
                callID: value.toolCallId,
                tool: value.toolName,
                state: {
                  status: "running",
                  input: persistedToolInput,
                  time: {
                    start: existingStaged ? toolStartTime(existingStaged) : match ? toolStartTime(match) : Date.now(),
                  },
                },
                ...(requestMetadata
                  ? { metadata: requestMetadata }
                  : existingStaged?.metadata
                    ? { metadata: existingStaged.metadata }
                    : {}),
              }
              if (existingStaged) {
                const reconciled = reconcileToolRequestFact(toolRequestData(existingStaged), toolRequestData(candidate))
                if (reconciled.kind === "conflict") {
                  throw new Session.ImmutableContentError(
                    `Tool request Part ${existingStaged.id} conflicts with its immutable request fact — ${reconciled.description}`,
                    "immutable_tool_request",
                  )
                }
                if (existingStaged.metadata === undefined && requestMetadata !== undefined) {
                  call.request = candidate
                  const pendingCall = pendingBatchToolCalls.get(value.toolCallId)
                  if (pendingCall) {
                    pendingCall.providerMetadata = requestMetadata
                  }
                }
                return true
              }
              trackToolCall(run.attempt, value.toolCallId)
              if (match?.state.status === "pending") {
                dirtyDrafts.delete(match)
                activeToolParts.delete(value.toolCallId)
              }
              stagedCalls.set(value.toolCallId, { request: candidate, draft: match })
              return true
            }
            markToolExecutionStarted(run.attempt)
            if (match?.state.status === "pending") trackCreatedPart(run.attempt, match.id)
            trackToolCall(run.attempt, value.toolCallId)
            await retireToolInputDraft(match)
            const part = await processorSession.updatePartWithSignal(run.signal, {
              ...(match ?? {
                id: allocateAttemptPartID(run.attempt),
                messageID: input.assistantMessage.id,
                sessionID: input.assistantMessage.sessionID,
                type: "tool" as const,
                callID: value.toolCallId,
                tool: value.toolName,
              }),
              tool: value.toolName,
              state: {
                status: "running",
                input: persistedToolInput,
                time: {
                  start: match ? toolStartTime(match) : Date.now(),
                },
              },
              metadata: requestMetadata,
            })
            if (part.type !== "tool" || part.state.status !== "running") {
              activeToolParts.delete(value.toolCallId)
              return false
            }
            activeToolParts.set(value.toolCallId, part)
            return true
          })
          const mcpAppLifecycle = mcpAppToolLifecycles.get(value.toolName)
          if (mcpAppLifecycle && !hasLocalExecutor) {
            await mcpAppLifecycle.input(value.toolCallId, value.input as Record<string, unknown>)
            mcpAppCalls.set(value.toolCallId, mcpAppLifecycle)
          }

          if (hasLocalExecutor && !isInvalidToolCall) {
            // Reconcile the immutable request before coalescing redelivery.
            // A replay must own neither a second prefetch nor a second execution.
            if (!running || pendingBatchToolCalls.has(value.toolCallId)) {
              observation.reject("nonsemantic")
              break
            }
            const collectedCall: CollectedToolCall = {
              toolCallId: value.toolCallId,
              toolName: value.toolName,
              input: persistedToolInput,
              stepKey: (currentStepState ?? activeStepState)?.stepKey,
              providerMetadata: requestMetadata,
            }
            pendingBatchToolCalls.set(value.toolCallId, collectedCall)
            const execute = definition?.execute
            let speculated = false
            if (
              !stepSawNonSpeculativeCall &&
              execute &&
              definition &&
              !mcpAppToolLifecycles.has(value.toolName) &&
              !requiresSettledSiblings(definition as object) &&
              toolExecutionModeOf(definition as object, persistedToolInput) === "ordinary" &&
              isSpeculativeStreamReadOnlyBuiltin(value.toolName, persistedToolInput, Instance.directory)
            ) {
              const specSig = canonicalWireSha256("speculative-read-call", [value.toolName, persistedToolInput])
              const priorSameStep = speculativeStepCounts.get(specSig) ?? 0
              const parentUserID = streamInput.user?.id ?? input.assistantMessage.parentID
              const hasExternalBeforeHook = await hasExternalBeforeHookForSpeculation(value.toolName)
              if (
                !hasExternalBeforeHook &&
                priorSameStep < DOOM_LOOP_THRESHOLD - 1 &&
                !wouldSkipOrBreakRepeatCall(
                  toolLoop,
                  value.toolName,
                  persistedToolInput,
                  definition as object,
                  parentUserID,
                )
              ) {
                speculativeStepCounts.set(specSig, priorSameStep + 1)
                speculativeStepExecutions.set(
                  value.toolCallId,
                  startSpeculativeToolExecution({
                    call: collectedCall,
                    execute,
                    messages: stepMessages,
                    externalAbort: input.abort,
                  }),
                )
                speculated = true
              }
            }
            if (!speculated) {
              stepSawNonSpeculativeCall = true
            }
          } else if (!hasLocalExecutor && !providerCalls.has(value.toolCallId)) {
            const doomLoop = evaluateRepeatedToolCall(
              toolLoop,
              value.toolName,
              persistedToolInput,
              Date.now(),
              (currentStepState ?? activeStepState)?.stepKey,
              streamInput.tools[value.toolName] as object | undefined,
              streamInput.user?.id ?? input.assistantMessage.parentID,
            )
            providerCalls.set(value.toolCallId, doomLoop)
            if (doomLoop.action === "hard_break") {
              log.warn("repeated identical tool call hard circuit breaker", {
                sessionID: input.sessionID,
                tool: value.toolName,
                consecutiveCalls: doomLoop.count,
                cycleLength: doomLoop.cycleLength,
                sameStepCount: doomLoop.sameStepCount,
                liveProcessPoll: doomLoop.liveProcessPoll,
              })
              throw new RepeatedToolCallHardBreakerError(doomLoop.message!)
            }
          }
          semanticChunkAccepted = true
          break
        }
        case "tool-result": {
          if (localComputer(streamInput.tools[value.toolName])) {
            throw new Error("A local computer invocation cannot accept a server execution result")
          }
          pendingBatchToolCalls.delete(value.toolCallId)
          markToolExecutionStarted(run.attempt)
          run.resume(toolPauseOwner(value.toolCallId))
          stepTimer.resume(value.toolCallId)
          const output = normalizeToolResult(value.output)
          const decision = providerCalls.get(value.toolCallId)
          const advisory = decision?.recordCompletion?.(output)
          if (advisory && decision) {
            output.metadata = {
              ...output.metadata,
              ...repeatMetadata(decision, "advisory"),
              [SESSION_TOOL_NOTICE]: withSystemReminder("", advisory),
            }
          }
          const control = await completeToolPart(
            {
              toolCallId: value.toolCallId,
              input: value.input,
              signal: run.signal,
              output,
            },
            (partID) => trackCreatedPart(run.attempt, partID),
          )
          applyToolResultControl(control)
          semanticChunkAccepted = true
          break
        }

        case "tool-error": {
          pendingBatchToolCalls.delete(value.toolCallId)
          markToolExecutionStarted(run.attempt)
          run.resume(toolPauseOwner(value.toolCallId))
          stepTimer.resume(value.toolCallId)
          const error = invalidToolCalls.get(value.toolCallId) ?? value.error
          const classification = invalidToolCalls.delete(value.toolCallId) ? "tool-input-invalid" : "tool-execution"
          const toolErrorAccepted = await persistToolCallError({
            toolCallId: value.toolCallId,
            toolName: value.toolName,
            input: value.input,
            error,
            classification,
            decision: providerCalls.get(value.toolCallId),
            signal: run.signal,
          })
          semanticChunkAccepted = toolErrorAccepted
          break
        }
        case "error": {
          const error = value.error
          // The SDK reports a missed forced tool before the real finish-step.
          // Keep its usage and original stop for the session's visible retry policy.
          if (
            ToolChoiceViolationError.isInstance(error) &&
            error.finishReason === "stop" &&
            streamInput.user?.format?.type === "json_schema" &&
            error.toolChoice.type === "tool" &&
            error.toolChoice.toolName === "StructuredOutput" &&
            typeof streamInput.toolChoice === "object" &&
            streamInput.toolChoice.toolName === error.toolChoice.toolName
          ) {
            missedOutput = error
            observation.reject("control")
            break
          }
          throw error
        }

        case "start-step": {
          const prepared = preparedSteps.shift()
          if (!prepared) throw new Error("Provider step started without its committed Session boundary")
          stepFinishReason = undefined
          stepTimer.ensureStarted()
          currentStepState = prepared
          ctx.lastStepKey = prepared.stepKey
          semanticChunkAccepted = true
          break
        }

        case "finish-step":
          const usage = Session.getUsage({
            model: input.model,
            usage: value.usage,
            metadata: value.providerMetadata,
          })
          const stepTiming = stepTimer.finish(usage.tokens)
          if (currentStepState?.prefix) {
            const total = usage.tokens.input + usage.tokens.cache.read + usage.tokens.cache.write
            SessionEventLog.append({
              sessionID: input.sessionID,
              kind: "session_control",
              refID: input.assistantMessage.id,
              payload: {
                ...currentStepState.prefix,
                stepKey: currentStepState.stepKey,
                cacheRatio:
                  total && value.usage.inputTokenDetails?.cacheReadTokens != null
                    ? usage.tokens.cache.read / total
                    : null,
              },
            })
          }
          stepFinishReason = missedOutput?.finishReason ?? value.finishReason
          input.assistantMessage.billing = aggregateBilling(input.assistantMessage, usage.billing)
          input.assistantMessage.finish = stepFinishReason
          missedOutput = undefined
          input.assistantMessage.cost += usage.cost
          // Accumulate across steps so multi-step messages keep all
          // tokens (overwrite-only would silently drop earlier steps;
          // `cost +=` is already cumulative — match it).
          input.assistantMessage.tokens = {
            input: input.assistantMessage.tokens.input + usage.tokens.input,
            output: input.assistantMessage.tokens.output + usage.tokens.output,
            reasoning: input.assistantMessage.tokens.reasoning + usage.tokens.reasoning,
            total: (input.assistantMessage.tokens.total ?? 0) + (usage.tokens.total ?? 0),
            cache: {
              read: input.assistantMessage.tokens.cache.read + usage.tokens.cache.read,
              write: input.assistantMessage.tokens.cache.write + usage.tokens.cache.write,
            },
          }
          acceptStepFinish({
            reason: input.assistantMessage.finish,
            tokens: usage.tokens,
            cost: usage.cost,
            billing: usage.billing,
            ...(stepTiming ? { timing: stepTiming } : {}),
          })
          if (!pendingBatchToolCalls.size) await settleStepFinish(false)
          await processorSession.updateMessage(input.assistantMessage)
          if (activeStepState === currentStepState) {
            activeStepState = undefined
          }
          currentStepState = undefined
          // A compactor's input is the history it just replaced.
          // Its usage cannot predict the next conversation step.
          if (
            input.assistantMessage.author !== "compaction" &&
            ContextBudget.isUsageOverflow(request.contextBudget, usage.tokens)
          ) {
            ctx.needsCompaction = true
          }
          semanticChunkAccepted = true
          break

        case "source": {
          observation.reject("nonsemantic")
          const source =
            value.sourceType === "url"
              ? Message.SourceUrlPayload.parse({
                  type: "source-url",
                  sourceId: value.id,
                  url: value.url,
                  title: value.title,
                  provider: input.assistantMessage.providerID,
                  providerMetadata: value.providerMetadata,
                })
              : Message.SourceDocumentPayload.parse({
                  type: "source-document",
                  sourceId: value.id,
                  mediaType: value.mediaType,
                  title: value.title,
                  filename: value.filename,
                  provider: input.assistantMessage.providerID,
                  providerMetadata: value.providerMetadata,
                })
          const persisted = await processorSession.persistMessageSources({
            sessionID: input.assistantMessage.sessionID,
            messageID: input.assistantMessage.id,
            sources: [source],
          })
          for (const part of persisted) trackCreatedPart(run.attempt, part.id)
          break
        }

        case "finish":
          observation.reject("control")
          await streamInput.stream?.onEnd?.(value as never)
          attemptEnded = true
          break

        default:
          observation.reject("unsupported")
          log.info("unhandled", { type: llmStreamEventType(value) })
          continue
      }
      // An async chunk hook or publication may settle only after
      // the activity owner has aborted it. Fence the late handler
      // before it can publish another heartbeat or advance the
      // physical stream after retry cleanup has started.
      run.signal.throwIfAborted()
      if (semanticChunkAccepted) {
        const heartbeatKind = chunkHeartbeatKind(value as unknown as Record<string, unknown>)
        heartbeatEligible = Boolean(heartbeatKind)
        if (heartbeatKind) {
          run.bump(heartbeatKind)
          observation.heartbeat(heartbeatKind, value)
        } else {
          observation.reject("nonsemantic")
        }
      }
      if (ctx.needsCompaction) break
      if (ctx.parkAfterToolResult) break
    } catch (error) {
      observation.failed(run.signal.aborted ? "abort" : observation.phase === "hook" ? "hook" : "handler")
      throw error
    } finally {
      observation.decision(semanticChunkAccepted, heartbeatEligible, value)
      observation.chunkFinished()
    }
  }
  if (missedOutput) throw missedOutput
  await settleStreamedPartFlush()
  await closeOpenParts(run.signal)
  if (
    !ctx.needsCompaction &&
    !ctx.parkAfterToolResult &&
    !ctx.requestDeferred &&
    !run.signal.aborted &&
    (stepFinishReason === "interrupted" || (!attemptEnded && !stepFinishReason))
  ) {
    pendingBatchToolCalls.clear()
    throw new StreamProviderError({
      type: "stream_error",
      code: "stream_interrupted",
      message: "The provider stream ended before emitting a completion event.",
      isRetryable: true,
    })
  }
}
