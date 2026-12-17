import type { Tool as AITool, ModelMessage } from "ai"
import { Log } from "@/util/log"
import { safeStringify } from "@/util/log-safety"
import type { Config } from "@/config/config"
import type { Provider } from "@/provider/provider"
import type { LLM } from "@/session/llm"
import { Message } from "@/session/message"
import { ContextBudget } from "@/session/context-budget"
import { isSettledReplyToUserMessage, unfinishedToolStep } from "@/session/completed-reply"
import MAX_STEPS from "@/session/prompt/max-steps.txt"
import {
  compactionAnchorIndex,
  compactionMaterial,
  completedCompactionForSource,
  estimateTurnRequestBudget,
  isAtOrAfterCompactionCheckpoint,
  lastRequestTokenUsage,
  latestActiveCompactionCheckpoint,
  parseToolSchemaBudgetRatio,
  predictiveCompactionDecision,
  promptBudgetOverflowError,
  structuredOutputToolChoice,
  summarizeModelMessagePayloads,
} from "./turn-budget"

export {
  compileStructuredOutputPayloadValidator,
  compactionMaterial,
  completedCompactionForSource,
  createStructuredOutputTool,
  estimateTurnRequestBudget,
  formatStructuredOutputEnforcementPrompt,
  isAtOrAfterCompactionCheckpoint,
  isPostCompactionAssistantStep,
  lastRequestTokenUsage,
  latestActiveCompactionCheckpoint,
  missingStructuredOutputError,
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
 * through the turn adapters below.
 */

const log = Log.create({ service: "runtime.agent-loop" })

// -----------------------------------------------------------------------------
// Turn message state, delivery partitioning & prompt projection helpers
// -----------------------------------------------------------------------------

export function collectLoopState(
  msgs: Message.WithParts[],
  deliver: readonly Message.WithParts[] = [],
  settledBeforeCompaction?: (messageID: string) => boolean,
) {
  const activeCheckpoint = latestActiveCompactionCheckpoint(msgs)
  let lastUser: Message.User | undefined
  let lastUserIndex = -1
  let lastAssistant: Message.WithParts | undefined
  let lastFinished: Message.Assistant | undefined
  let lastFinishedRequestTokens: Message.Assistant["tokens"] | undefined
  for (let i = msgs.length - 1; i >= 0; i--) {
    const msg = msgs[i]
    if (!lastUser && msg.info.role === "user") {
      lastUser = msg.info
      lastUserIndex = i
    }
    if (!lastAssistant && msg.info.role === "assistant") lastAssistant = msg
    if (
      !lastFinished &&
      msg.info.role === "assistant" &&
      msg.info.finish &&
      isAtOrAfterCompactionCheckpoint(msg, activeCheckpoint)
    ) {
      lastFinished = msg.info
      lastFinishedRequestTokens = lastRequestTokenUsage(msg)
    }
    if (lastUser && lastFinished) break
  }
  if (!lastUser) throw new Error("No user message found in stream. This should never happen.")
  // After a restart an earlier queued input may still need delivery even though
  // the newer user has a receipt. Keep the transcript in its original order.
  const queued = deliver.at(-1)?.info
  if (lastAssistant?.info.role === "assistant" && !lastUser.pendingDelivery && lastUserIndex < msgs.length - 1) {
    const latestID = lastUser.id
    const { parentID, summary } = lastAssistant.info
    // A checkpoint can retain the input but cover the receipt that settled it.
    const coveredReply = () => completedCompactionForSource(msgs, latestID) && settledBeforeCompaction?.(latestID)
    if (queued?.role === "user" && (isSettledReplyToUserMessage(lastAssistant, latestID) || (summary && coveredReply()))) {
      lastUser = queued
    } else if (!summary && parentID !== latestID) {
      // The first tool step consumed the queue marker. Its parent still owns the turn.
      let settled = false
      for (let i = lastUserIndex + 1; i < msgs.length && !settled; i++) {
        settled = isSettledReplyToUserMessage(msgs[i]!, latestID)
      }
      if (settled || coveredReply()) {
        const parent = msgs.findLast(message => message.info.id === parentID)?.info
        if (parent?.role === "user") lastUser = parent
      }
    }
  }
  return { lastUser, lastAssistant, lastFinished, lastFinishedRequestTokens }
}

export function partitionPendingDelivery(
  msgs: Message.WithParts[],
  attachedTargets: ReadonlySet<string>,
  acceptedInputMessageIDs?: readonly string[],
): { visible: Message.WithParts[]; deliver: Message.WithParts[] } {
  const deliver: Message.WithParts[] = []
  let visible: Message.WithParts[] | undefined
  // A previously accepted step owns a fixed input batch. A fresh caller can
  // accept earlier queued work, while arrivals after that caller must wait.
  let defer = Boolean(acceptedInputMessageIDs?.length)
  for (let index = 0; index < msgs.length; index++) {
    const message = msgs[index]!
    if (Message.isPendingInput(message)) {
      if (defer && !acceptedInputMessageIDs?.includes(message.info.id)) {
        visible ??= msgs.slice(0, index)
        continue
      }
      deliver.push(message)
    } else if (message.info.role === "user" && attachedTargets.has(message.info.id)) {
      defer = true
    }
    visible?.push(message)
  }
  return { visible: visible ?? msgs, deliver }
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

/** Hold queued arrivals behind the open step while corrections join its batch. */
export function pendingToolInputs(
  inputHistory: readonly Message.WithParts[],
  messages: readonly Message.WithParts[],
  retired: (user: Message.User) => boolean,
) {
  const owner = inputHistory.findLast(row =>
    row.info.role === "assistant" || (!Message.isPendingInput(row) && row.info.deliveryLane !== "next_step"),
  )
  const step = unfinishedToolStep(owner)
  if (!step || !inputHistory.some(Message.isPendingInput)) return
  const parent = messages.findLast(row => row.info.id === step.parentID)?.info
  if (parent?.role === "user" && !retired(parent)) return Message.acceptedInputMessageIDs(step)
}

export function currentUnacceptedInputBatch(
  msgs: Message.WithParts[],
  lastUser: Message.User,
  deliver: readonly Message.WithParts[],
  alreadySettled?: (input: Message.User) => boolean,
): readonly string[] {
  const newestAssistantIndex = msgs.findLastIndex(message => message.info.role === "assistant")
  const previous = unfinishedToolStep(msgs[newestAssistantIndex])
  const currentIDs = new Set(deliver.map(message => message.info.id))
  const ids = msgs
    .filter(
      (message, index): message is Message.WithParts & { info: Message.User } =>
        message.info.role === "user" &&
        message.info.copySources === undefined &&
        (Message.isPendingInput(message) ? currentIDs.has(message.info.id) : index > newestAssistantIndex) &&
        (message.info.id === lastUser.id || !alreadySettled?.(message.info)),
    )
    .map((message) => message.info.id)
  // A next-step correction continues the pending reply. Reconstruct its
  // entire input batch from the persisted tool step, including after re-entry.
  if (previous && (ids.length === 0 ? previous.parentID === lastUser.id : lastUser.deliveryLane === "next_step")) {
    return [...new Set([...Message.acceptedInputMessageIDs(previous), ...ids])]
  }
  return ids.length > 0 ? ids : [lastUser.id]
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
          : safeStringify(error)
    return `Session prompt loop ended after internal ${agent} summary checkpoint with ${name}${detail ? `: ${detail}` : ""}`
  }
  return `Session prompt loop ended after internal ${agent} summary checkpoint before continuation`
}

export type TurnStepOutcome = "continue" | "stop" | "restart"
export type AgentLoopStepDisposition = TurnStepOutcome | "compact"

export type TurnStepConfig = {
  agentID: string
  maxSteps: number
  model: Provider.Model
  config: Config.Info
  outputFormat?: Message.OutputFormat
  /** When true, pin `toolChoice` directly to `StructuredOutput` while keeping `prepared.tools` intact. */
  forceStructuredOutput?: boolean
  extraSystemBlocks?: readonly { label: string; text: string }[]
  toolSchemaBudgetRatio?: number
}

export type TurnStepPrompt = {
  system: string[]
  systemLabels: string[]
  modelMessages: ModelMessage[]
  capabilitySurface?: LLM.StreamInput["capabilitySurface"]
}

export type TurnStepExecutionResult = {
  disposition: AgentLoopStepDisposition | "deferred"
  structuredOutput?: unknown
  assistantError?: Message.Assistant["error"]
}

export type TurnStepTermination =
  | { kind: "budget_error"; error: NonNullable<Message.Assistant["error"]> }
  | { kind: "predictive_compaction"; assistantMessageID: string }
  | { kind: "reactive_compaction"; assistantMessageID: string; confirmedOverflow: boolean }

export type CompactionCheck = (error: Message.Assistant["error"]) => Promise<Message.Assistant["error"]>

export type PreparedTurnStep = {
  assistantMessageID: string
  tools: Record<string, AITool>
  buildPrompt: (input: {
    isLastStep: boolean
    maxStepsPrompt: string | undefined
    extraSystemBlocks: readonly { label: string; text: string }[] | undefined
  }) => Promise<TurnStepPrompt>
  executeProviderStep: (input: TurnStepPrompt & {
    tools: Record<string, AITool>
    toolChoice?: LLM.StreamInput["toolChoice"]
    beforeRequest: (request: LLM.PreparedRequest) => Promise<boolean>
    beforeCompaction: CompactionCheck
  }) => Promise<TurnStepExecutionResult>
  readPostStepMessages: () => Promise<Message.WithParts[]>
  onTermination: (event: TurnStepTermination) => Promise<void>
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
  | ({ kind: "execute" } & Omit<ExecuteTurnStepInput, "step" | "sessionID" | "abort">)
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
  }): Promise<PreparedTurnStep>
}

export type AfterTurnStepDecision<TResult = void> =
  | { kind: "continue"; resetStep?: boolean }
  | { kind: "stop"; result?: TResult }

export interface TurnCycleAdapter<TResult = void> {
  beforeStep(input: {
    sessionID: string
    step: number
    abort: AbortSignal
  }): Promise<BeforeTurnStepDecision<TResult>>
  executeStep(input: ExecuteTurnStepInput): Promise<TurnStepOutcome>
  afterStep?(input: {
    sessionID: string
    step: number
    turn: TurnStepOutcome
    lastUser: Message.User
    abort: AbortSignal
  }): Promise<AfterTurnStepDecision<TResult> | void>
}

function fullyCompacted(messages: Message.WithParts[], sourceID: string, rejectedAssistantID?: string) {
  const summary = completedCompactionForSource(messages, sourceID)
  return summary !== undefined && compactionMaterial(messages, summary, rejectedAssistantID) === "covered"
}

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
    const turnConfig = await adapter.resolveTurnConfig(input)
    if (turnConfig === "stop") return "stop"

    const isLastStep = input.step >= turnConfig.maxSteps
    const prepared = await adapter.beforeTurn({ stepInput: input, turnConfig, isLastStep })

    try {
      const prompt = await prepared.buildPrompt({
        isLastStep,
        maxStepsPrompt: isLastStep ? MAX_STEPS : undefined,
        extraSystemBlocks: turnConfig.extraSystemBlocks,
      })

      // Preserve the prepared tool table across retries and final steps.
      const tools = prepared.tools
      const forced = structuredOutputToolChoice(turnConfig.outputFormat, {
        force: isLastStep || turnConfig.forceStructuredOutput,
      })
      const toolChoice: LLM.StreamInput["toolChoice"] = forced && Object.prototype.hasOwnProperty.call(tools, forced.toolName)
        ? forced
        : isLastStep && !forced && Object.keys(tools).length > 0
          ? "none"
          : undefined

      const requestState: {
        final?: { budget: ReturnType<typeof estimateTurnRequestBudget>; contextBudget: ContextBudget.Request }
        decision?: { kind: "compact" } | { kind: "stop"; error: NonNullable<Message.Assistant["error"]> }
      } = {}
      const deferWithError = (error: NonNullable<Message.Assistant["error"]>) => {
        requestState.decision = { kind: "stop", error }
        return false
      }
      const beforeRequest = async (request: LLM.PreparedRequest) => {
        const budget = estimateTurnRequestBudget({
          system: request.system,
          modelMessages: request.messages,
          tools: request.tools,
          maxOutputTokens: request.maxOutputTokens,
        })
        const predictiveBudget = request.contextBudget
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

        // A retry is still part of the admitted reply. Its current request
        // must pass the hard capacity check, but it cannot withdraw a send.
        if (!requestState.final && predictiveBudget.auto) {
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
            input.lastFinished &&
            input.lastFinished.summary !== true &&
            ContextBudget.isUsageOverflow(predictiveBudget, input.lastFinishedRequestTokens ?? input.lastFinished.tokens)
          ) {
            decision = { kind: "compact" }
          }

          if (
            decision.kind === "compact" &&
            (compactionAnchorIndex(input.msgs) < 0 || fullyCompacted(input.msgs, input.lastUser.id))
          ) {
            // The automatic trigger is not a ceiling. An anchor or a fully
            // covered source can still fit within the prepared request.
            decision = predictiveBudget.hasExplicitCap && budget.totalTokensEst > predictiveBudget.usableBudget
              ? { kind: "fail-prompt-budget", reason: "nothing-to-compress" }
              : { kind: "skip" }
          }

          if (decision.kind === "fail-tool-schema") {
            if (!predictiveBudget.hasExplicitCap) {
              log.warn("predictive-compaction-advisory-passthrough", {
                step: input.step,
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
                promptBudgetOverflowError(
                  budget,
                  predictiveBudget,
                  `Compaction cannot recover this prepared request ` +
                    `(reason=${decision.reason}). totalTokensEst=${budget.totalTokensEst} ` +
                    `>= limit=${predictiveBudget.limit}; system+tool schemas alone ` +
                    `=${nonCompressiblePromptChars} chars. Increase the configured prompt budget or ` +
                    `compaction threshold within the model's input capacity.`,
                ),
              )
            }
          }

          if (decision.kind === "compact") {
            const topPayloadParts = summarizeModelMessagePayloads(request.messages)
            log.warn("predictive-compaction-triggered", {
              step: input.step,
              totalTokensEst: budget.totalTokensEst,
              limit: predictiveBudget.limit,
              threshold: predictiveBudget.threshold,
              usableBudget: predictiveBudget.usableBudget,
              messagePayloadChars: budget.messagePayloadChars,
              topPayloadParts,
            })
            requestState.decision = decision
            return false
          }
        }

        request.recordValidatedBudget?.({
          totalTokensEst: budget.totalTokensEst,
          systemTokensEst: budget.systemTokensEst,
          toolSchemaTokensEst: budget.toolSchemaTokensEst,
          messagePayloadTokensEst: budget.messagePayloadTokensEst,
          mediaTokensEst: budget.mediaTokensEst,
        })
        requestState.final = { budget, contextBudget: predictiveBudget }
        return true
      }

      const result = await prepared.executeProviderStep({
        ...prompt,
        tools,
        ...(toolChoice !== undefined ? { toolChoice } : {}),
        beforeRequest,
        async beforeCompaction(error) {
          const request = requestState.final
          if (!request || (error && !Message.ContextOverflowError.isInstance(error))) return error
          // The current rejection was not part of the request that exceeded capacity.
          const messages = await prepared.readPostStepMessages()
          if (!fullyCompacted(messages, input.lastUser.id, error ? prepared.assistantMessageID : undefined)) return
          return error ?? promptBudgetOverflowError(
            request.budget,
            request.contextBudget,
            `Measured request usage exceeded the context threshold after source user ${input.lastUser.id} ` +
              "already had a valid compaction summary. No additional history can be compressed.",
          )
        },
      })
      if (result.disposition === "deferred") {
        input.abort.throwIfAborted()
        const decision = requestState.decision
        if (!decision) throw new Error("A deferred Provider request must carry its owned budget decision")
        if (decision.kind === "stop") {
          await prepared.onTermination({ kind: "budget_error", error: decision.error })
          return "stop"
        }
        await prepared.onTermination({
          kind: "predictive_compaction",
          assistantMessageID: prepared.assistantMessageID,
        })
        return "continue"
      }
      if (!requestState.final) {
        if (result.assistantError) return "stop"
        throw new Error("The Provider adapter must inspect its final prepared request")
      }

      if (result.disposition === "restart") return "restart"
      if (result.structuredOutput !== undefined || result.disposition === "stop") return "stop"
      if (isLastStep && result.disposition === "continue") return "stop"

      if (result.disposition === "compact") {
        if (input.abort.aborted) return "stop"
        await prepared.onTermination({
          kind: "reactive_compaction",
          assistantMessageID: prepared.assistantMessageID,
          confirmedOverflow: Message.ContextOverflowError.isInstance(result.assistantError),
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
    adapter: TurnCycleAdapter<TResult>
    initialStep?: number
  }): Promise<{ steps: number; outcome: "stop" | "aborted"; result?: TResult }> {
    let step = input.initialStep ?? 0
    while (true) {
      if (input.abort.aborted) return { steps: step, outcome: "aborted" }
      const { sessionID, abort, adapter } = input
      const next = await adapter.beforeStep({ sessionID, step, abort })
      if (next.kind === "break") {
        return { steps: step, outcome: abort.aborted ? "aborted" : "stop", result: next.result }
      }
      if (next.kind === "continue") {
        if (next.resetStep) step = 0
        continue
      }
      if (abort.aborted) return { steps: step, outcome: "aborted" }
      const { kind: _kind, ...messages } = next
      const turn = await adapter.executeStep({ ...messages, sessionID, abort, step: ++step })
      const after = await adapter.afterStep?.({ sessionID, step, turn, lastUser: messages.lastUser, abort })
      if (after?.kind === "stop") return { steps: step, outcome: "stop", result: after.result }
      if (!after && turn === "stop") return { steps: step, outcome: "stop" }
      if (turn === "restart" || after?.resetStep) step = 0
    }
  }
}
