import type { Tool as AITool, ModelMessage } from "ai"
import { Log } from "@/util/log"
import type { Config } from "@/config/config"
import type { Provider } from "@/provider/provider"
import type { LLM } from "@/session/llm"
import { Message } from "@/session/message"
import { ContextBudget } from "@/session/context-budget"
import { isCompletedReplyToUserMessage, isSettledReplyToUserMessage } from "@/session/completed-reply"
import MAX_STEPS from "@/session/prompt/max-steps.txt"
import { compareTimelineOrderKeys, timelineMessageOrderKey } from "@/timeline/order"
import {
  alreadyCompactedPromptBudgetError,
  estimateTurnRequestBudget,
  hasCompletedCompactionForSource,
  hasPostCompactionMaterialForSource,
  hasUncompactedRetainedTailForSource,
  lastRequestTokenUsage,
  parseToolSchemaBudgetRatio,
  predictiveCompactionDecision,
  structuredOutputReservation,
  summarizeModelMessagePayloads,
  type ReservedStructuredOutputTool,
} from "./turn-budget"

export {
  alreadyCompactedPromptBudgetError,
  compileStructuredOutputPayloadValidator,
  completedCompactionForSource,
  createStructuredOutputTool,
  estimateTurnRequestBudget,
  hasCompletedCompactionForSource,
  hasPostCompactionMaterialForSource,
  hasUncompactedRetainedTailForSource,
  lastRequestTokenUsage,
  parseToolSchemaBudgetRatio,
  predictiveCompactionDecision,
  providerToolResultToModelOutput,
  STRUCTURED_OUTPUT_DESCRIPTION,
  structuredOutputReservation,
  structuredOutputToolChoice,
  summarizeModelMessagePayloads,
  validateStructuredOutputPayload,
  type PredictiveCompactionDecision,
  type ReservedStructuredOutputTool,
  type StructuredOutputPayloadValidator,
  type TurnRequestBudgetEstimate,
} from "./turn-budget"

/**
 * Pure, business-domain-agnostic ReAct (Reasoning and Acting) turn microkernel.
 *
 * Architectural boundary (enforced mechanically by `check:module-topology`):
 * This module and `./turn-budget.ts` MUST NEVER import from `orchestrator/*`,
 * `engine/*`, `mission/*`, `expert-squad/*`, `agent/*`, `scheduler/*`, or
 * `protocol/*`. Domain-specific turn policies (Conversation + Inbox, Task-root
 * Orchestrator activation, Expert-Squad Worker descriptors) plug in exclusively
 * through the `TurnLifecycleAdapter` seam below.
 */

const log = Log.create({ service: "runtime.agent-loop" })

// -----------------------------------------------------------------------------
// Turn message state, delivery partitioning & prompt projection helpers
// -----------------------------------------------------------------------------

export function collectLoopState(msgs: Message.WithParts[]) {
  let lastUser: Message.User | undefined
  let lastAssistant: Message.Assistant | undefined
  let lastFinished: Message.Assistant | undefined
  let lastFinishedRequestTokens: Message.Assistant["tokens"] | undefined
  for (let i = msgs.length - 1; i >= 0; i--) {
    const msg = msgs[i]
    if (!lastUser && msg.info.role === "user") lastUser = msg.info as Message.User
    if (!lastAssistant && msg.info.role === "assistant") lastAssistant = msg.info as Message.Assistant
    if (!lastFinished && msg.info.role === "assistant" && msg.info.finish) {
      lastFinished = msg.info as Message.Assistant
      lastFinishedRequestTokens = lastRequestTokenUsage(msg)
    }
    if (lastUser && lastFinished) break
  }
  if (!lastUser) throw new Error("No user message found in stream. This should never happen.")
  return { lastUser, lastAssistant, lastFinished, lastFinishedRequestTokens }
}

export function isPendingDeliveryUserMessage(message: Message.WithParts): boolean {
  return message.info.role === "user" && message.info.pendingDelivery === true
}

export function partitionPendingDelivery(
  msgs: Message.WithParts[],
  attachedTargets: ReadonlySet<string>,
  acceptedInputMessageIDs?: readonly string[],
): { visible: Message.WithParts[]; deliver: Message.WithParts[] } {
  const pending = msgs.filter(isPendingDeliveryUserMessage)
  if (pending.length === 0) return { visible: msgs, deliver: [] }
  // A resumed turn can still own its inputs after its original caller
  // disconnected. Only the next turn may consume arrivals queued during it.
  const inFlight = acceptedInputMessageIDs?.length
    ? new Set([...attachedTargets, ...acceptedInputMessageIDs])
    : attachedTargets
  const answeringDeliveredTarget = msgs.some(
    (message) =>
      message.info.role === "user" && !isPendingDeliveryUserMessage(message) && inFlight.has(message.info.id),
  )
  if (answeringDeliveredTarget) {
    return { visible: msgs.filter((message) => !isPendingDeliveryUserMessage(message)), deliver: [] }
  }
  return { visible: msgs, deliver: pending }
}

export function failedAcceptedInputBatch(
  msgs: Message.WithParts[],
  attachedTargets: ReadonlySet<string>,
  tailMessageID: string,
): readonly string[] | undefined {
  for (let index = msgs.length - 1; index >= 0; index--) {
    const message = msgs[index]!
    if (
      message.info.role !== "assistant" ||
      message.info.summary === true ||
      message.info.parentID !== tailMessageID ||
      message.info.time.completed === undefined ||
      (message.info.finish !== "error" && message.info.error === undefined)
    ) {
      continue
    }
    const accepted = Message.acceptedInputMessageIDs(message.info)
    if (accepted.some((messageID) => attachedTargets.has(messageID))) return accepted
  }
}

export function currentUnacceptedInputBatch(
  msgs: Message.WithParts[],
  lastUser: Message.User,
  deliver: readonly Message.WithParts[],
): readonly string[] {
  let newestAssistantIndex = -1
  for (let index = msgs.length - 1; index >= 0; index--) {
    if (msgs[index]?.info.role === "assistant") {
      newestAssistantIndex = index
      break
    }
  }
  const deliveredIDs = new Set(deliver.map((message) => message.info.id))
  const ids = msgs
    .filter(
      (message, index): message is Message.WithParts & { info: Message.User } =>
        message.info.role === "user" && (index > newestAssistantIndex || deliveredIDs.has(message.info.id)),
    )
    .map((message) => message.info.id)
  // A next-step correction continues the pending reply. Reconstruct its
  // entire input batch from the persisted tool step, including after re-entry.
  const previous = msgs[newestAssistantIndex]
  if (
    previous?.info.role === "assistant" &&
    previous.info.finish === "tool-calls" &&
    !previous.info.summary &&
    !previous.info.error &&
    (ids.length === 0 ? previous.info.parentID === lastUser.id : lastUser.deliveryLane === "next_step") &&
    !isSettledReplyToUserMessage(previous, previous.info.parentID)
  ) {
    return [...new Set([...Message.acceptedInputMessageIDs(previous.info), ...ids])]
  }
  return ids.length > 0 ? ids : [lastUser.id]
}

export function shouldEnterStandby(input: { lastUser: Message.User; lastAssistant: Message.Assistant | undefined }) {
  return !!(
    input.lastAssistant && isCompletedReplyToUserMessage({ info: input.lastAssistant, parts: [] }, input.lastUser.id)
  )
}

export type PromptFinalMessageSelection =
  | { type: "message"; message: Message.WithParts }
  | { type: "maintenance-summary"; message: Message.WithParts }
  | { type: "none" }

export function selectPromptFinalMessageFromNewest(messages: Iterable<Message.WithParts>): PromptFinalMessageSelection {
  for (const item of messages) {
    if (item.info.role === "user") return { type: "none" }
    if (item.info.role !== "assistant") continue
    if (item.info.summary === true) return { type: "maintenance-summary", message: item }
    return { type: "message", message: item }
  }
  return { type: "none" }
}

export function maintenanceSummaryFailureMessage(message: Message.WithParts) {
  const agent = message.info.role === "assistant" ? message.info.agent : "unknown"
  const error = message.info.role === "assistant" ? message.info.error : undefined
  if (error && typeof error === "object") {
    const record = error as { name?: unknown; message?: unknown; data?: { message?: unknown } }
    const name = typeof record.name === "string" ? record.name : "MaintenanceError"
    const detail =
      typeof record.data?.message === "string"
        ? record.data.message
        : typeof record.message === "string"
          ? record.message
          : JSON.stringify(error)
    return `Session prompt loop ended after internal ${agent} summary checkpoint with ${name}${detail ? `: ${detail}` : ""}`
  }
  return `Session prompt loop ended after internal ${agent} summary checkpoint before continuation`
}

export function continuedUserInputSystem(input: {
  step: number
  lastFinished?: { info: { id: string; time: { created: number }; orderKey?: string } }
  msgs: ReadonlyArray<{
    info: { id: string; role: string; author?: string; time: { created: number }; orderKey?: string }
    parts: ReadonlyArray<{ type: string; text?: string }>
  }>
}): string | undefined {
  if (input.step <= 1 || !input.lastFinished) return
  const lastFinishedOrderKey = input.lastFinished.info.orderKey ?? timelineMessageOrderKey(input.lastFinished)
  const hasLaterUserText = input.msgs.some(
    (message) =>
      message.info.role === "user" &&
      message.info.author === "user" &&
      compareTimelineOrderKeys(message.info.orderKey ?? timelineMessageOrderKey(message), lastFinishedOrderKey) > 0 &&
      message.parts.some(
        (part) => part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0,
      ),
  )
  if (!hasLaterUserText) return
  return "A real user message arrived after the last completed assistant response. Address that message as current input, then continue the active work."
}

export async function providerInputProjection(input: {
  system: readonly string[]
  systemLabels: readonly string[]
  dynamicContextText: string
  msgs: Message.WithParts[]
  model: Provider.Model
}) {
  const system = [...input.system]
  const systemLabels = [...input.systemLabels]
  if (input.dynamicContextText) {
    system.push(input.dynamicContextText)
    systemLabels.push("session-state")
  }
  const projection = await Message.toModelProjection(input.msgs, input.model)
  return {
    system,
    systemLabels,
    modelMessages: projection.messages,
    toolResults: projection.toolResults,
  }
}

// -----------------------------------------------------------------------------
// TurnLifecycleAdapter seam & AgentLoop microkernel
// -----------------------------------------------------------------------------

export type AgentLoopStepDisposition = "continue" | "stop" | "compact"
export type TurnStepOutcome = "continue" | "stop"

export type TurnStepConfig = {
  agentID: string
  maxSteps: number
  model: Provider.Model
  config: Config.Info
  outputFormat?: Message.OutputFormat
  extraSystemBlocks?: readonly { label: string; text: string }[]
  toolSchemaBudgetRatio?: number
}

export type TurnStepPrompt = {
  system: string[]
  systemLabels: string[]
  modelMessages: ModelMessage[]
  /** Optional fully-assembled system blocks used for pre-admission predictive budget evaluation. */
  budgetSystem?: string[]
  /** Optional model max output tokens used for pre-admission predictive budget evaluation. */
  maxOutputTokens?: number
}

export type TurnStepExecutionResult = {
  disposition: AgentLoopStepDisposition | "deferred"
  structuredOutput?: unknown
  assistantError?: Message.Assistant["error"]
  postStepMessages?: Message.WithParts[]
}

export type PreparedTurnStep = {
  assistantMessageID: string
  tools: Record<string, AITool>
  buildPrompt: (input: {
    isLastStep: boolean
    maxStepsPrompt: string | undefined
    continuedUserSystem: string | undefined
    extraSystemBlocks: readonly { label: string; text: string }[] | undefined
  }) => Promise<TurnStepPrompt>
  /**
   * Optional persistence admission hook invoked only after pre-admission
   * predictive prompt-budget evaluation succeeds, preventing phantom blank
   * `assistantMessage` DB inserts/deletes and orphan `SessionEventLog` rows
   * when predictive compaction triggers.
   */
  admitTurn?: () => Promise<void>
  executeProviderStep: (input: {
    system: string[]
    systemLabels: string[]
    modelMessages: ModelMessage[]
    tools: Record<string, AITool>
    toolChoice?: LLM.StreamInput["toolChoice"]
    beforeRequest: (request: LLM.PreparedRequest) => Promise<boolean>
  }) => Promise<TurnStepExecutionResult>
  readPostStepMessages: () => Promise<Message.WithParts[]>
  stopWithBudgetError: (error: NonNullable<Message.Assistant["error"]>) => Promise<void>
  onPredictiveCompaction: (input: { assistantMessageID: string }) => Promise<void>
  onReactiveCompaction: (input: { assistantMessageID: string; confirmedOverflow: boolean }) => Promise<void>
  onReactiveBudgetOverflow: (input: { assistantMessageID: string; errorMessage: string }) => Promise<void>
  cleanup?: () => void
}

export type ExecuteTurnStepInput = {
  step: number
  sessionID: string
  msgs: Message.WithParts[]
  lastUser: Message.User
  lastFinished: Message.Assistant | undefined
  lastFinishedRequestTokens?: Message.Assistant["tokens"]
  acceptedInputMessageIDs: readonly string[]
  abort: AbortSignal
}

export type BeforeTurnStepDecision<TResult = void> =
  | {
      kind: "execute"
      msgs: Message.WithParts[]
      lastUser: Message.User
      lastFinished: Message.Assistant | undefined
      lastFinishedRequestTokens?: Message.Assistant["tokens"]
      acceptedInputMessageIDs: readonly string[]
    }
  | { kind: "continue"; resetStep?: boolean }
  | { kind: "break"; result?: TResult }

/**
 * Single-step ReAct provider execution contract consumed by `AgentLoop.executeStep`.
 */
export interface TurnStepAdapter {
  resolveTurnConfig(input: ExecuteTurnStepInput): Promise<TurnStepConfig | "stop">

  beforeTurn(input: {
    stepInput: ExecuteTurnStepInput
    turnConfig: TurnStepConfig
    isLastStep: boolean
    createStructuredOutput: (
      assistantMessageID: string,
      onCapture?: (output: unknown) => void,
    ) => ReservedStructuredOutputTool | undefined
  }): Promise<PreparedTurnStep>
}

/**
 * Multi-step turn cycle control hooks consumed by `AgentLoop.runTurnCycle`.
 */
export interface TurnCycleHooks<TResult = void> {
  beforeStep?(input: {
    sessionID: string
    step: number
    abort: AbortSignal
  }): Promise<BeforeTurnStepDecision<TResult>>

  afterStep?(input: {
    sessionID: string
    step: number
    turn: TurnStepOutcome
    lastUser: Message.User
    abort: AbortSignal
  }): Promise<{ steered?: boolean; resetStep?: boolean } | void>

  shouldContinueAfterStep?(input: {
    sessionID: string
    step: number
    turn: TurnStepOutcome
    steered: boolean
    lastUser: Message.User
  }): Promise<boolean>

  onTurnComplete?(input: {
    sessionID: string
    step: number
    lastUser: Message.User
  }): Promise<{ continueLoop: boolean; resetStep?: boolean; result?: TResult }>
}

/**
 * Turn cycle adapter for `AgentLoop.runTurnCycle`: callers provide either a
 * delegated `executeStep` implementation or the inline `TurnStepAdapter`
 * (`resolveTurnConfig` + `beforeTurn`), without needing throwing stubs.
 */
export type TurnCycleAdapter<TResult = void> =
  | (TurnCycleHooks<TResult> & {
      executeStep(stepInput: ExecuteTurnStepInput): Promise<TurnStepOutcome>
    })
  | (TurnCycleHooks<TResult> & TurnStepAdapter & { executeStep?: undefined })

/**
 * Complete single-step + multi-step lifecycle adapter alias combining
 * `TurnStepAdapter` and `TurnCycleHooks`.
 */
export type TurnLifecycleAdapter<TResult = void> = TurnStepAdapter & TurnCycleHooks<TResult>

export namespace AgentLoop {
  /**
   * Execute one ReAct model step through `TurnStepAdapter`:
   *   1. Resolve turn config & max-steps boundary
   *   2. Prepare turn context, tools & optional StructuredOutput reservation
   *   3. Build labeled system + model message projection
   *   4. Run final prepared request-budget validation
   *   5. Stream LLM + execute tools
   *   6. Run reactive compaction / request-budget validation and return `"continue"` or `"stop"`
   */
  export async function executeStep(
    input: ExecuteTurnStepInput,
    adapter: TurnStepAdapter,
  ): Promise<TurnStepOutcome> {
    let structured: unknown | undefined
    const turnConfig = await adapter.resolveTurnConfig(input)
    if (turnConfig === "stop") return "stop"

    const isLastStep = input.step >= turnConfig.maxSteps
    let responseEncoder: ReservedStructuredOutputTool | undefined
    const prepared = await adapter.beforeTurn({
      stepInput: input,
      turnConfig,
      isLastStep,
      createStructuredOutput(assistantMessageID, onCapture) {
        responseEncoder = structuredOutputReservation({
          format: turnConfig.outputFormat,
          model: turnConfig.model,
          assistantMessageID,
          onSuccess(output) {
            structured = output
            onCapture?.(output)
          },
        })
        return responseEncoder
      },
    })

    try {
      const continuedUserSystem = continuedUserInputSystem({
        step: input.step,
        lastFinished: input.lastFinished ? { info: input.lastFinished } : undefined,
        msgs: input.msgs,
      })

      const prompt = await prepared.buildPrompt({
        isLastStep,
        maxStepsPrompt: isLastStep ? MAX_STEPS : undefined,
        continuedUserSystem,
        extraSystemBlocks: turnConfig.extraSystemBlocks,
      })
      const { system, systemLabels, modelMessages } = prompt

      // The final step can encode a requested structured answer, or disable
      // further tool invocations via `toolChoice: "none"` while keeping the
      // exact `prepared.tools` table intact at Byte 0 so the final synthesis
      // request hits 100% of the conversation's KV Cache prefix.
      const tools =
        isLastStep && responseEncoder
          ? { [responseEncoder.name]: responseEncoder.tool }
          : prepared.tools
      const toolChoice: LLM.StreamInput["toolChoice"] =
        isLastStep && !responseEncoder && Object.keys(prepared.tools).length > 0
          ? "none"
          : undefined

      type BudgetRequestShape = Pick<
        LLM.PreparedRequest,
        "system" | "messages" | "tools" | "maxOutputTokens" | "recordValidatedBudget"
      >
      const sameBudgetRequest = (a: BudgetRequestShape, b: BudgetRequestShape): boolean => {
        if (a.maxOutputTokens !== b.maxOutputTokens) return false
        if (a.system.length !== b.system.length) return false
        for (let i = 0; i < a.system.length; i += 1) {
          if (a.system[i] !== b.system[i]) return false
        }
        if (a.messages.length !== b.messages.length) return false
        for (let i = 0; i < a.messages.length; i += 1) {
          if (a.messages[i] !== b.messages[i]) return false
        }
        const aKeys = Object.keys(a.tools)
        const bKeys = Object.keys(b.tools)
        if (aKeys.length !== bKeys.length) return false
        for (let i = 0; i < aKeys.length; i += 1) {
          const key = aKeys[i]!
          if (bKeys[i] !== key || a.tools[key] !== b.tools[key]) return false
        }
        return true
      }

      const requestState: {
        budget?: ReturnType<typeof estimateTurnRequestBudget>
        preAdmissionSnapshot?: {
          request: BudgetRequestShape
          budget: ReturnType<typeof estimateTurnRequestBudget>
        }
        decision?: { kind: "compact" } | { kind: "stop"; error: NonNullable<Message.Assistant["error"]> }
      } = {}
      const deferWithError = (error: NonNullable<Message.Assistant["error"]>) => {
        requestState.decision = { kind: "stop", error }
        return false
      }
      const evaluateRequestBudget = (
        request: BudgetRequestShape,
        phase: "pre-admission" | "final",
      ): boolean => {
        const budget =
          phase === "final" &&
          requestState.preAdmissionSnapshot &&
          sameBudgetRequest(requestState.preAdmissionSnapshot.request, request)
            ? requestState.preAdmissionSnapshot.budget
            : estimateTurnRequestBudget({
                system: request.system,
                modelMessages: request.messages,
                tools: request.tools,
                maxOutputTokens: request.maxOutputTokens,
              })
        requestState.budget = budget
        if (phase === "pre-admission") {
          requestState.preAdmissionSnapshot = {
            request: {
              system: [...request.system],
              messages: [...request.messages],
              tools: { ...request.tools },
              maxOutputTokens: request.maxOutputTokens,
            },
            budget,
          }
        }

        if (phase === "final") {
          log.info("context-diagnostics", {
            step: input.step,
            providerID: turnConfig.model.providerID,
            modelID: turnConfig.model.id,
            contextLimit: turnConfig.model.limit.context,
            catalogInputLimit: turnConfig.model.limit.input,
            catalogOutputLimit: turnConfig.model.limit.output,
            effectiveOutputLimit: budget.effectiveOutputLimit,
            systemPromptParts: request.system.length,
            systemChars: budget.systemChars,
            systemTokensEst: budget.systemTokensEst,
            toolCount: budget.toolCount,
            toolNames: budget.toolNames,
            messageCount: request.messages.length,
            userMsgCount: budget.userMsgCount,
            assistantMsgCount: budget.assistantMsgCount,
            messagePayloadChars: budget.messagePayloadChars,
            toolSchemaChars: budget.toolSchemaChars,
            totalContentChars: budget.totalContentChars,
            contentTokensEst: budget.contentTokensEst,
            mediaCount: budget.mediaCount,
            mediaCounts: budget.mediaCounts,
            mediaTokensEst: budget.mediaTokensEst,
            toolCallCount: budget.toolCallCount,
            totalTokensEst: budget.totalTokensEst,
          })
        }

        const predictiveBudget = ContextBudget.predictiveLimit({
          config: turnConfig.config,
          model: turnConfig.model,
          effectiveOutputTokens: request.maxOutputTokens,
        })
        const usagePressure =
          input.lastFinished &&
          input.lastFinished.summary !== true &&
          ContextBudget.isUsageOverflow({
            config: turnConfig.config,
            model: turnConfig.model,
            tokens: input.lastFinishedRequestTokens ?? input.lastFinished.tokens,
            effectiveOutputTokens: request.maxOutputTokens,
          })

        if (!predictiveBudget) {
          if (phase === "final") {
            log.warn("predictive-compaction-skipped-no-budget", {
              step: input.step,
              providerID: turnConfig.model.providerID,
              modelID: turnConfig.model.id,
            })
          }
        } else {
          const ratio = turnConfig.toolSchemaBudgetRatio ?? parseToolSchemaBudgetRatio()
          let decision = predictiveCompactionDecision({
            totalTokensEst: budget.totalTokensEst,
            limit: predictiveBudget.limit,
            usableBudget: predictiveBudget.usableBudget,
            systemTokensEst: budget.systemTokensEst,
            toolSchemaTokensEst: budget.toolSchemaTokensEst,
            messagePayloadTokensEst: budget.messagePayloadTokensEst,
            mediaTokensEst: budget.mediaTokensEst,
            toolSchemaBudgetRatio: ratio,
          })
          if (
            decision.kind === "skip" &&
            usagePressure &&
            (!hasCompletedCompactionForSource(input.msgs, input.lastUser.id) ||
              hasPostCompactionMaterialForSource(input.msgs, input.lastUser.id))
          ) {
            decision = { kind: "compact" }
          }

          if (decision.kind === "fail-tool-schema") {
            if (!predictiveBudget.hasExplicitCap) {
              log.warn("predictive-compaction-advisory-passthrough", {
                step: input.step,
                phase,
                reason: "tool-schema-over-budget",
                toolSchemaChars: budget.toolSchemaChars,
                toolSchemaTokensEst: budget.toolSchemaTokensEst,
                usableBudget: predictiveBudget.usableBudget,
                ratio,
                toolNames: budget.toolNames,
              })
            } else {
              log.error("predictive-compaction-fail-tool-schema", {
                step: input.step,
                phase,
                toolSchemaChars: budget.toolSchemaChars,
                toolSchemaTokensEst: budget.toolSchemaTokensEst,
                usableBudget: predictiveBudget.usableBudget,
                ratio,
                toolNames: budget.toolNames,
              })
              return deferWithError(
                new Message.ToolSchemaBudgetError({
                  message:
                    `Tool schema payload (${budget.toolSchemaChars} chars, estimated ${budget.toolSchemaTokensEst} tokens) exceeds ` +
                    `${Math.round(ratio * 100)}% of model input ` +
                    `budget (${predictiveBudget.usableBudget}). Compaction does not shrink tool ` +
                    `definitions; reduce the agent's tool surface or pick a model ` +
                    `with a larger context window.`,
                  toolSchemaChars: budget.toolSchemaChars,
                  usableBudget: predictiveBudget.usableBudget,
                  ratio,
                  toolNames: budget.toolNames,
                }).toObject(),
              )
            }
          }

          if (decision.kind === "fail-prompt-budget") {
            const nonCompressiblePromptChars = budget.systemChars + budget.toolSchemaChars
            const topPayloadParts = summarizeModelMessagePayloads(request.messages)
            if (!predictiveBudget.hasExplicitCap) {
              log.warn("predictive-compaction-advisory-passthrough", {
                step: input.step,
                phase,
                reason: decision.reason,
                totalTokensEst: budget.totalTokensEst,
                limit: predictiveBudget.limit,
                usableBudget: predictiveBudget.usableBudget,
                systemTokensEst: budget.systemTokensEst,
                toolSchemaChars: budget.toolSchemaChars,
                messagePayloadChars: budget.messagePayloadChars,
                topPayloadParts,
                nonCompressiblePromptChars,
                toolNames: budget.toolNames,
              })
            } else {
              log.error("predictive-compaction-fail-prompt-budget", {
                step: input.step,
                phase,
                reason: decision.reason,
                totalTokensEst: budget.totalTokensEst,
                limit: predictiveBudget.limit,
                usableBudget: predictiveBudget.usableBudget,
                systemTokensEst: budget.systemTokensEst,
                toolSchemaChars: budget.toolSchemaChars,
                messagePayloadChars: budget.messagePayloadChars,
                topPayloadParts,
                nonCompressiblePromptChars,
                toolNames: budget.toolNames,
              })
              return deferWithError(
                new Message.PromptBudgetOverflowError({
                  message:
                    `Compaction cannot recover this prepared request ` +
                    `(reason=${decision.reason}). totalTokensEst=${budget.totalTokensEst} ` +
                    `> limit=${predictiveBudget.limit}; system+tool schemas alone ` +
                    `=${nonCompressiblePromptChars} chars. Increase the configured prompt budget or ` +
                    `compaction threshold within the model's input capacity.`,
                  systemTokensEst: budget.systemTokensEst,
                  messagePayloadChars: budget.messagePayloadChars,
                  toolSchemaChars: budget.toolSchemaChars,
                  compressibleMessageChars: budget.messagePayloadChars,
                  nonCompressiblePromptChars,
                  usableBudget: predictiveBudget.usableBudget,
                  limit: predictiveBudget.limit,
                  toolNames: budget.toolNames,
                }).toObject(),
              )
            }
          }

          if (decision.kind === "compact") {
            const topPayloadParts = summarizeModelMessagePayloads(request.messages)
            log.warn("predictive-compaction-triggered", {
              step: input.step,
              phase,
              totalTokensEst: budget.totalTokensEst,
              limit: predictiveBudget.limit,
              threshold: predictiveBudget.threshold,
              usableBudget: predictiveBudget.usableBudget,
              messagePayloadChars: budget.messagePayloadChars,
              topPayloadParts,
            })
            if (
              hasCompletedCompactionForSource(input.msgs, input.lastUser.id) &&
              !hasPostCompactionMaterialForSource(input.msgs, input.lastUser.id) &&
              !hasUncompactedRetainedTailForSource(input.msgs, input.lastUser.id)
            ) {
              if (!predictiveBudget.hasExplicitCap) {
                log.warn("predictive-compaction-advisory-passthrough", {
                  step: input.step,
                  phase,
                  reason: "already-compacted-estimate-over-limit",
                  totalTokensEst: budget.totalTokensEst,
                  limit: predictiveBudget.limit,
                  usableBudget: predictiveBudget.usableBudget,
                })
              } else {
                return deferWithError(
                  alreadyCompactedPromptBudgetError({
                    sourceUserID: input.lastUser.id,
                    reason:
                      `Predictive compaction cannot recover this turn because the filtered ` +
                      `prompt is still estimated at ${budget.totalTokensEst} tokens over ` +
                      `limit=${predictiveBudget.limit}`,
                    systemTokensEst: budget.systemTokensEst,
                    messagePayloadChars: budget.messagePayloadChars,
                    toolSchemaChars: budget.toolSchemaChars,
                    systemChars: budget.systemChars,
                    usableBudget: predictiveBudget.usableBudget,
                    limit: predictiveBudget.limit,
                    toolNames: budget.toolNames,
                  }),
                )
              }
            } else {
              requestState.decision = { kind: "compact" }
              return false
            }
          }
        }

        if (phase === "final") {
          request.recordValidatedBudget?.({
            totalTokensEst: budget.totalTokensEst,
            systemTokensEst: budget.systemTokensEst,
            toolSchemaTokensEst: budget.toolSchemaTokensEst,
            messagePayloadTokensEst: budget.messagePayloadTokensEst,
            mediaTokensEst: budget.mediaTokensEst,
          })
        }

        return true
      }

      if (prepared.admitTurn) {
        const preAdmissionAllowed = evaluateRequestBudget(
          {
            system: prompt.budgetSystem ?? system,
            messages: modelMessages,
            tools,
            maxOutputTokens: prompt.maxOutputTokens ?? turnConfig.model.limit.output,
          },
          "pre-admission",
        )
        if (!preAdmissionAllowed) {
          input.abort.throwIfAborted()
          const decision = requestState.decision
          if (!decision) throw new Error("A pre-admission deferred step must carry its owned budget decision")
          if (decision.kind === "stop") {
            await prepared.stopWithBudgetError(decision.error)
            return "stop"
          }
          await prepared.onPredictiveCompaction({ assistantMessageID: prepared.assistantMessageID })
          return "continue"
        }
        await prepared.admitTurn()
      }

      const beforeRequest = async (request: LLM.PreparedRequest) => evaluateRequestBudget(request, "final")

      const result = await prepared.executeProviderStep({
        system,
        systemLabels,
        modelMessages,
        tools,
        ...(toolChoice !== undefined ? { toolChoice } : {}),
        beforeRequest,
      })
      if (result.disposition === "deferred") {
        input.abort.throwIfAborted()
        const decision = requestState.decision
        if (!decision) throw new Error("A deferred Provider request must carry its owned budget decision")
        if (decision.kind === "stop") {
          await prepared.stopWithBudgetError(decision.error)
          return "stop"
        }
        await prepared.onPredictiveCompaction({ assistantMessageID: prepared.assistantMessageID })
        return "continue"
      }
      const budget = requestState.budget
      if (!budget) {
        if (result.assistantError) return "stop"
        throw new Error("The Provider adapter must inspect its final prepared request")
      }

      if (structured !== undefined || result.structuredOutput !== undefined) {
        return "stop"
      }

      if (result.disposition === "stop" || (isLastStep && result.disposition === "continue")) return "stop"

      if (result.disposition === "compact") {
        const confirmedOverflow = Message.ContextOverflowError.isInstance(result.assistantError)
        const currentMessages = result.postStepMessages ?? (await prepared.readPostStepMessages())
        const usableBudget = ContextBudget.usable({
          config: turnConfig.config,
          model: turnConfig.model,
          effectiveOutputTokens: budget.effectiveOutputLimit,
        })
        const overflowLimit = Math.floor(usableBudget * ContextBudget.threshold({ config: turnConfig.config }))
        if (
          hasCompletedCompactionForSource(currentMessages, input.lastUser.id) &&
          !hasPostCompactionMaterialForSource(currentMessages, input.lastUser.id) &&
          !hasUncompactedRetainedTailForSource(currentMessages, input.lastUser.id)
        ) {
          const decision = alreadyCompactedPromptBudgetError({
            sourceUserID: input.lastUser.id,
            reason: confirmedOverflow
              ? "Provider reported context overflow"
              : "Measured request usage exceeded the context threshold",
            systemTokensEst: budget.systemTokensEst,
            messagePayloadChars: budget.messagePayloadChars,
            toolSchemaChars: budget.toolSchemaChars,
            systemChars: budget.systemChars,
            usableBudget,
            limit: overflowLimit,
            toolNames: budget.toolNames,
          })
          await prepared.onReactiveBudgetOverflow({
            assistantMessageID: prepared.assistantMessageID,
            errorMessage: decision.data.message,
          })
          return "stop"
        }
        await prepared.onReactiveCompaction({
          assistantMessageID: prepared.assistantMessageID,
          confirmedOverflow,
        })
      }

      return "continue"
    } finally {
      prepared.cleanup?.()
    }
  }

  /**
   * Run a multi-step ReAct turn loop directly on top of a `TurnCycleAdapter`.
   * Serves as the single authoritative turn-cycle microkernel for both `SessionLoop`
   * and standalone/unit callers without introducing any domain dependencies.
   */
  export async function runTurnCycle<TResult = void>(input: {
    sessionID: string
    abort: AbortSignal
    loadMessages?: () => Promise<Message.WithParts[]>
    adapter: TurnCycleAdapter<TResult>
    initialStep?: number
  }): Promise<{ steps: number; outcome: "stop" | "aborted"; result?: TResult }> {
    let step = input.initialStep ?? 0
    while (true) {
      if (input.abort.aborted) return { steps: step, outcome: "aborted" }
      let stepMsgs: Message.WithParts[]
      let lastUser: Message.User
      let lastFinished: Message.Assistant | undefined
      let lastFinishedRequestTokens: Message.Assistant["tokens"] | undefined
      let acceptedInputMessageIDs: readonly string[]
      if (input.adapter.beforeStep) {
        const decision = await input.adapter.beforeStep({
          sessionID: input.sessionID,
          step,
          abort: input.abort,
        })
        if (decision.kind === "continue") {
          if (decision.resetStep) step = 0
          continue
        }
        if (decision.kind === "break") {
          return { steps: step, outcome: input.abort.aborted ? "aborted" : "stop", result: decision.result }
        }
        stepMsgs = decision.msgs
        lastUser = decision.lastUser
        lastFinished = decision.lastFinished
        lastFinishedRequestTokens = decision.lastFinishedRequestTokens
        acceptedInputMessageIDs = decision.acceptedInputMessageIDs
      } else {
        if (!input.loadMessages) {
          throw new Error("AgentLoop.runTurnCycle requires either adapter.beforeStep or loadMessages")
        }
        stepMsgs = await input.loadMessages()
        const state = collectLoopState(stepMsgs)
        lastUser = state.lastUser
        lastFinished = state.lastFinished
        lastFinishedRequestTokens = state.lastFinishedRequestTokens
        acceptedInputMessageIDs = currentUnacceptedInputBatch(stepMsgs, lastUser, [])
      }
      step++
      const stepInput: ExecuteTurnStepInput = {
        step,
        sessionID: input.sessionID,
        msgs: stepMsgs,
        lastUser,
        lastFinished,
        lastFinishedRequestTokens,
        acceptedInputMessageIDs,
        abort: input.abort,
      }
      const turn =
        "executeStep" in input.adapter && typeof input.adapter.executeStep === "function"
          ? await input.adapter.executeStep(stepInput)
          : await executeStep(stepInput, input.adapter as TurnStepAdapter)
      const after = await input.adapter.afterStep?.({
        sessionID: input.sessionID,
        step,
        turn,
        lastUser,
        abort: input.abort,
      })
      if (after?.resetStep) step = 0
      const steered = after?.steered === true
      if (input.adapter.shouldContinueAfterStep) {
        const shouldContinue = await input.adapter.shouldContinueAfterStep({
          sessionID: input.sessionID,
          step,
          turn,
          steered,
          lastUser,
        })
        if (shouldContinue) continue
      } else if (steered || turn === "continue") {
        continue
      }
      const completed = await input.adapter.onTurnComplete?.({
        sessionID: input.sessionID,
        step,
        lastUser,
      })
      if (completed?.continueLoop) {
        if (completed.resetStep !== false) step = 0
        continue
      }
      return { steps: step, outcome: "stop", result: completed?.result }
    }
  }
}
