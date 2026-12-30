import Ajv from "ajv"
import Ajv2019 from "ajv/dist/2019"
import Ajv2020 from "ajv/dist/2020"
import type { AnySchema, ErrorObject } from "ajv"
import { tool, jsonSchema, type Tool as AITool, type ModelMessage } from "ai"
import type z from "zod"
import { CanonicalCache } from "@/util/canonical-cache"
import { canonicalDigestSource } from "@/util/canonical-digest"
import type { Provider } from "@/provider/provider"
import { ProviderSchema } from "@/provider/schema"
import { ProviderTransform } from "@/provider/transform"
import { Message } from "@/session/message"
import { ContextBudget } from "@/session/context-budget"
import { RequestBudget } from "@/session/request-budget"
import { CompactionHandoff } from "@/session/compaction-handoff"
import { CompactionCoverage } from "@/session/compaction-coverage"
import { AssistantDiagnostics } from "@/session/assistant-diagnostics"
import { compareTimelineOrderKeys, timelineMessageOrderKey } from "@/timeline/order"
import { prepareProviderTool } from "@/tool/provider-tool"
import type { ProviderToolNameOwner } from "@/tool/provider-name-authority"

/**
 * Pure, business-domain-agnostic and Instance-free request-budget,
 * compaction-thrashing, and structured-output primitives shared by `AgentLoop`.
 */

export const STRUCTURED_OUTPUT_DESCRIPTION =
  "REQUIRED: Call this tool to submit the final structured response matching the requested JSON schema before ending this turn. You may call other tools first to gather evidence, then call StructuredOutput with valid JSON matching the schema."

// -----------------------------------------------------------------------------
// Structured-output validation & tool creation
// -----------------------------------------------------------------------------

type StrictAITool = AITool & { strict?: boolean }

function strictTool(input: AITool): AITool {
  return { ...(input as StrictAITool), strict: true } as AITool
}

const MAX_STRUCTURED_OUTPUT_VALIDATOR_CACHE = 128
const structuredOutputValidatorCache = new CanonicalCache<StructuredOutputPayloadValidator>(
  MAX_STRUCTURED_OUTPUT_VALIDATOR_CACHE,
)

export type StructuredOutputPayloadValidator = (
  value: unknown,
) => { success: true } | { success: false; error: string }

function formatJsonSchemaErrors(errors: ErrorObject[] | null | undefined): string {
  if (!errors?.length) return "schema validator rejected the payload"
  return errors.map((error) => `${error.instancePath || "<root>"} ${error.message ?? "is invalid"}`).join("; ")
}

function compileUncachedStructuredOutputValidator(schema: unknown): StructuredOutputPayloadValidator {
  const dialect = schema && typeof schema === "object" && "$schema" in schema ? schema.$schema : undefined
  const Validator =
    dialect === "http://json-schema.org/draft-07/schema#"
      ? Ajv
      : dialect === "https://json-schema.org/draft/2019-09/schema"
        ? Ajv2019
        : Ajv2020
  const ajv = new Validator({ allErrors: true, strict: false })
  const validate = ajv.compile(schema as AnySchema)
  return (value) => {
    if (validate(value)) return { success: true }
    return { success: false, error: formatJsonSchemaErrors(validate.errors) }
  }
}

export function compileStructuredOutputPayloadValidator(schema: unknown): StructuredOutputPayloadValidator {
  let digest: ReturnType<typeof canonicalDigestSource> | undefined
  try {
    digest = canonicalDigestSource("structured-output-schema", schema)
  } catch {
    return compileUncachedStructuredOutputValidator(schema)
  }
  const cached = structuredOutputValidatorCache.get(digest)
  if (cached) return cached
  const compiled = compileUncachedStructuredOutputValidator(schema)
  structuredOutputValidatorCache.set(digest, compiled)
  return compiled
}

export function validateStructuredOutputPayload(
  payload: unknown,
  validator: StructuredOutputPayloadValidator,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  if (payload === undefined)
    return { ok: false, reason: "StructuredOutput requires a JSON value matching the declared arguments" }

  const validation = validator(payload)
  if (!validation.success) {
    return {
      ok: false,
      reason: `StructuredOutput payload did not match the registered JSON schema: ${validation.error}`,
    }
  }

  return { ok: true, value: payload }
}

function unwrapAIToolModelOutputArgs(args: unknown): unknown {
  if (!args || typeof args !== "object") return args
  const record = args as Record<string, unknown>
  if ("toolCallId" in record && "output" in record) return record.output
  return args
}

function isProjectToolResult(output: unknown): output is { output: string } {
  return !!output && typeof output === "object" && typeof (output as Record<string, unknown>).output === "string"
}

function providerToolResultToModelOutput(args: unknown) {
  const output = unwrapAIToolModelOutputArgs(args)
  if (typeof output === "string") return { type: "text", value: output }
  if (isProjectToolResult(output)) return { type: "text", value: output.output }
  return { type: "json", value: output as never }
}

export function createStructuredOutputTool(input: {
  schema: Record<string, unknown>
  onSuccess: (output: unknown) => void
}): AITool {
  const plan = ProviderSchema.structuredResponse(input.schema)
  const payloadValidator = compileStructuredOutputPayloadValidator(input.schema)
  return strictTool(
    tool({
      description: STRUCTURED_OUTPUT_DESCRIPTION,
      inputSchema: jsonSchema(plan.inputSchema),
      async execute(args) {
        const payload = validateStructuredOutputPayload(plan.decode(args), payloadValidator)
        if (!payload.ok) {
          throw new Message.StructuredOutputPayloadError({
            message: payload.reason,
            reason: payload.reason,
          })
        }
        input.onSuccess(payload.value)
        return {
          output: "Structured output captured successfully.",
          title: "Structured Output",
          metadata: { valid: true },
        }
      },
      toModelOutput(result) {
        return {
          type: "text",
          value: providerToolResultToModelOutput(result).value,
        }
      },
    }),
  )
}

export type ReservedStructuredOutputTool = {
  name: "StructuredOutput"
  owner: ProviderToolNameOwner
  tool: AITool
}

export function structuredOutputReservation(input: {
  format: Message.OutputFormat | undefined
  model: Provider.Model
  assistantMessageID: string
  onSuccess: (output: unknown) => void
}): ReservedStructuredOutputTool | undefined {
  if (input.format?.type !== "json_schema") return undefined
  if (!input.model.capabilities.toolcall) {
    throw new Message.StructuredOutputPayloadError({
      message: `Model ${input.model.providerID}/${input.model.id} does not support tool calling required for StructuredOutput.`,
      reason: "Model capabilities.toolcall is false; StructuredOutput requires tool calling.",
    })
  }
  return {
    name: "StructuredOutput",
    owner: { source: "structured", ref: `assistant:${input.assistantMessageID}:response-encoder` },
    tool: prepareProviderTool({
      name: "StructuredOutput",
      source: "structured",
      model: input.model,
      tool: createStructuredOutputTool({
        schema: input.format.schema,
        onSuccess: input.onSuccess,
      }),
    }),
  }
}

export function structuredOutputToolChoice(
  format: z.infer<typeof Message.Format> | undefined,
  options?: { force?: boolean },
): { type: "tool"; toolName: "StructuredOutput" } | undefined {
  if (format?.type !== "json_schema") return undefined
  if (options?.force !== true) return undefined
  return { type: "tool", toolName: "StructuredOutput" }
}

export function formatStructuredOutputEnforcementPrompt(input: {
  attempt: number
  maxRetries: number
  previousFinish?: string
}): string {
  const detail =
    input.previousFinish === "tool-calls"
      ? "The previous step ended without a valid `StructuredOutput` tool result."
      : "The previous response ended without calling the required `StructuredOutput` tool."
  return [
    `[StructuredOutput enforcement ${input.attempt}/${input.maxRetries}]`,
    `${detail} Call the \`StructuredOutput\` tool now with a JSON object that strictly matches the requested schema.`,
  ].join("\n")
}

export function missingStructuredOutputError(input: { attempts: number }) {
  const retrySuffix =
    input.attempts > 0
      ? ` after ${input.attempts} enforcement ${input.attempts === 1 ? "retry" : "retries"}`
      : ""
  return new Message.StructuredOutputPayloadError({
    message: `Turn ended without a valid StructuredOutput tool call matching the requested JSON schema${retrySuffix}.`,
    reason: "StructuredOutput was not called with a schema-valid payload before turn completion.",
  }).toObject()
}

// -----------------------------------------------------------------------------
// Predictive context budget, compaction thrashing & message diagnostics
// -----------------------------------------------------------------------------

const TOOL_SCHEMA_BUDGET_RATIO_DEFAULT = 0.5
const COMPACTION_MIN_RESIDUE_TOKENS = 1_500

export function parseToolSchemaBudgetRatio(raw?: string): number {
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 && value <= 1 ? value : TOOL_SCHEMA_BUDGET_RATIO_DEFAULT
}

export type PredictiveCompactionDecision =
  | { kind: "skip" }
  | { kind: "compact" }
  | { kind: "fail-tool-schema" }
  | { kind: "fail-prompt-budget"; reason: "post-compaction-still-over" | "nothing-to-compress" }

export function predictiveCompactionDecision(input: {
  totalTokensEst: number
  limit: number
  usableBudget: number
  systemTokensEst: number
  toolSchemaTokensEst: number
  messagePayloadTokensEst: number
  mediaTokensEst: number
  toolSchemaBudgetRatio: number
  minResidueTokens?: number
}): PredictiveCompactionDecision {
  if (input.usableBudget === 0) return { kind: "fail-prompt-budget", reason: "post-compaction-still-over" }
  if (input.totalTokensEst < input.limit) return { kind: "skip" }

  if (input.toolSchemaTokensEst > input.usableBudget * input.toolSchemaBudgetRatio) {
    return { kind: "fail-tool-schema" }
  }

  const minResidueTokens = input.minResidueTokens ?? COMPACTION_MIN_RESIDUE_TOKENS
  const nonCompressibleTokens = input.systemTokensEst + input.toolSchemaTokensEst
  const postCompactionMinTokens = nonCompressibleTokens + minResidueTokens
  if (postCompactionMinTokens >= input.limit) {
    return { kind: "fail-prompt-budget", reason: "post-compaction-still-over" }
  }

  const overflowTokens = input.totalTokensEst - input.limit + 1
  if (input.messagePayloadTokensEst + input.mediaTokensEst < overflowTokens + minResidueTokens) {
    return { kind: "fail-prompt-budget", reason: "nothing-to-compress" }
  }

  return { kind: "compact" }
}

export function promptBudgetOverflowError(
  budget: TurnRequestBudgetEstimate,
  context: ContextBudget.Request,
  message: string,
) {
  return new Message.PromptBudgetOverflowError({
    message,
    systemTokensEst: budget.systemTokensEst,
    messagePayloadChars: budget.messagePayloadChars,
    toolSchemaChars: budget.toolSchemaChars,
    compressibleMessageChars: budget.messagePayloadChars,
    nonCompressiblePromptChars: budget.systemChars + budget.toolSchemaChars,
    usableBudget: context.usableBudget,
    limit: context.limit,
    toolNames: budget.toolNames,
  }).toObject()
}

export function summarizeModelMessagePayloads(messages: ModelMessage[], limit = 8) {
  const rows: Array<{
    messageIndex: number
    partIndex: number
    role: string
    type: string
    chars: number
    tokensEst: number
    mediaTokensEst: number
    toolName?: string
    toolCallId?: string
    mediaType?: string
  }> = []
  messages.forEach((message, messageIndex) => {
    const content = Array.isArray(message.content) ? message.content : [message.content]
    content.forEach((part, partIndex) => {
      const p = (typeof part === "string" ? { type: "text" } : part) as Record<string, unknown>
      rows.push({
        messageIndex,
        partIndex,
        role: message.role,
        type: typeof p.type === "string" ? p.type : "unknown",
        ...RequestBudget.estimateContentPart(part),
        toolName: typeof p.toolName === "string" ? p.toolName : undefined,
        toolCallId: typeof p.toolCallId === "string" ? p.toolCallId : undefined,
        mediaType: typeof p.mediaType === "string" ? p.mediaType : undefined,
      })
    })
  })
  return rows.sort((a, b) => b.tokensEst - a.tokensEst).slice(0, limit)
}

export function lastFinishedRequest(message: Message.WithParts) {
  for (let i = message.parts.length - 1; i >= 0; i--) {
    const part = message.parts[i]
    if (part.type === "step-finish") return { index: i, tokens: part.tokens }
  }
}

export function lastRequestTokenUsage(message: Message.WithParts): Message.Assistant["tokens"] | undefined {
  return lastFinishedRequest(message)?.tokens
}

function compareMessageChronology(left: Message.WithParts, right: Message.WithParts): number {
  const leftTime = left.info.time.created
  const rightTime = right.info.time.created
  if (
    Number.isInteger(leftTime) &&
    leftTime > 0 &&
    Number.isInteger(rightTime) &&
    rightTime > 0 &&
    left.info.id.trim().length > 0 &&
    !left.info.id.includes(":") &&
    right.info.id.trim().length > 0 &&
    !right.info.id.includes(":")
  ) {
    return compareTimelineOrderKeys(timelineMessageOrderKey(left), timelineMessageOrderKey(right))
  }
  if (leftTime !== rightTime) return leftTime < rightTime ? -1 : 1
  return left.info.id === right.info.id ? 0 : left.info.id < right.info.id ? -1 : 1
}

/**
 * Locate the chronologically latest valid compaction summary checkpoint in an
 * active projected window (`Message.filterCompacted` moves the checkpoint right
 * after the preserved anchor, ahead of any pre-compaction retained tail).
 */
export function latestActiveCompactionCheckpoint(
  messages: readonly Message.WithParts[],
): Message.WithParts | undefined {
  let latest: Message.WithParts | undefined
  for (const msg of messages) {
    if (!CompactionHandoff.isCheckpoint(msg)) continue
    if (!latest || compareMessageChronology(msg, latest) > 0) {
      latest = msg
    }
  }
  return latest
}

/**
 * True when `message` is the active compaction checkpoint itself or was created
 * chronologically after it (excluding pre-compaction retained tail messages
 * whose single-request token receipts measured the already-replaced prefix).
 */
export function isAtOrAfterCompactionCheckpoint(
  message: Message.WithParts,
  checkpoint: Message.WithParts | undefined,
): boolean {
  return !checkpoint || compareMessageChronology(message, checkpoint) >= 0
}

/**
 * True when `message` is an ordinary non-summary assistant step executed
 * chronologically after the active compaction checkpoint.
 */
export function isPostCompactionAssistantStep(
  message: Message.WithParts,
  checkpoint: Message.WithParts | undefined,
): message is Message.WithParts & { info: Message.Assistant } {
  if (message.info.role !== "assistant") return false
  if (message.info.summary === true || CompactionHandoff.isValidSummaryMessage(message.info)) return false
  return !checkpoint || compareMessageChronology(message, checkpoint) > 0
}

/** A summary can replace only history after the first user message. */
export function compactionAnchorIndex(messages: readonly Message.WithParts[]) {
  const first = messages.findIndex((message) => message.info.role === "user")
  return first < messages.length - 1 ? first : -1
}

export function completedCompactionForSource(
  messages: Message.WithParts[],
  sourceUserMessageID: string,
): Message.WithParts | undefined {
  return messages.findLast(
    (msg) =>
      msg.info.role === "assistant" &&
      msg.info.parentID === sourceUserMessageID &&
      CompactionHandoff.isCheckpoint(msg),
  )
}

function hasUncoveredCompactionMaterial(message: Message.WithParts, matched?: ReadonlySet<string>): boolean {
  return message.parts.some(
    (part) =>
      !matched?.has(part.id) &&
      (part.type === "text" ||
        part.type === "reasoning" ||
        part.type === "tool" ||
        part.type === "patch" ||
        part.type === "file" ||
        part.type === "source-url" ||
        part.type === "source-document" ||
        part.type === "source-file" ||
        part.type === "interactive-artifact" ||
        part.type === "snapshot"),
  )
}

/** The original control can only replace history up to the next user input. */
export function compactionSourceEnd(messages: readonly Message.WithParts[], sourceUserMessageID: string) {
  const source = messages.findIndex((message) => message.info.id === sourceUserMessageID)
  for (let index = source + 1; index < messages.length; index++) {
    if (messages[index]!.info.role === "user") return index
  }
  return messages.length
}

export function compactionMaterial(
  messages: Message.WithParts[],
  summary: Message.WithParts,
  rejectedAssistantID?: string,
): "new" | "retained" | "covered" {
  const marker = summary.parts.find((part) => part.type === "compaction")
  if (!marker || summary.info.role !== "assistant") throw new Error("Expected a compaction checkpoint")
  const end = compactionSourceEnd(messages, summary.info.parentID)
  const order = timelineMessageOrderKey(summary)
  const coverage = new Map(marker.covered_parts?.map((entry) => [entry.messageID, entry]))
  let inTail = false
  let retained = false
  for (let index = 0; index < end; index++) {
    const message = messages[index]!
    if (message.info.id === marker.tail_start_id) inTail = true
    if (message.info.role !== "assistant" || CompactionHandoff.isValidSummaryMessage(message.info)) continue
    const entry = coverage.get(message.info.id)
    const newer = entry !== undefined || compareTimelineOrderKeys(timelineMessageOrderKey(message), order) > 0
    if (!newer && (!inTail || retained)) continue
    const diagnostics = message.info.id !== rejectedAssistantID && (entry
      ? CompactionCoverage.diagnosticsDigest(message.info) !== entry.diagnostics_sha256
      : AssistantDiagnostics.facts(message.info))
    const matched = entry ? CompactionCoverage.matchingPartIDs(entry, message) : undefined
    if (!diagnostics && !hasUncoveredCompactionMaterial(message, matched)) continue
    if (newer) return "new"
    retained = true
  }
  return retained ? "retained" : "covered"
}

export type TurnRequestBudgetEstimate = {
  systemChars: number
  systemTokensEst: number
  toolCount: number
  toolNames: string
  userMsgCount: number
  assistantMsgCount: number
  toolCallCount: number
  messagePayloadChars: number
  messagePayloadTokensEst: number
  toolSchemaChars: number
  toolSchemaTokensEst: number
  totalContentChars: number
  contentTokensEst: number
  mediaTokensEst: number
  mediaCount: number
  mediaCounts: ReturnType<typeof RequestBudget.estimateModelMessagePayload>["mediaCounts"]
  totalTokensEst: number
  effectiveOutputLimit: number | undefined
}

export function estimateTurnRequestBudget(input: {
  system: readonly string[]
  modelMessages: ModelMessage[]
  tools: Record<string, AITool>
  maxOutputTokens: number | undefined
}): TurnRequestBudgetEstimate {
  const { chars: systemChars, tokensEst: systemTokensEst } = RequestBudget.estimateSystemPayload(input.system)
  const toolKeys = Object.keys(input.tools)
  const toolCount = toolKeys.length
  const toolNames = toolKeys.join(",")
  let userMsgCount = 0
  let assistantMsgCount = 0
  let toolCallCount = 0

  for (const msg of input.modelMessages) {
    if (msg.role === "user") userMsgCount++
    if (msg.role === "assistant") assistantMsgCount++
    if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if ("type" in part && (part.type === "tool-call" || part.type === "tool-result")) toolCallCount++
      }
    }
  }

  const payloadEstimate = RequestBudget.estimateModelMessagePayload(input.modelMessages)
  const messagePayloadChars = payloadEstimate.messagePayloadChars
  const toolPayloadEstimate = RequestBudget.estimateToolPayload(input.tools)
  const toolSchemaChars = toolPayloadEstimate.chars
  const toolSchemaTokensEst = toolPayloadEstimate.tokensEst
  const messagePayloadTokensEst = payloadEstimate.messagePayloadTokensEst
  const totalContentChars = messagePayloadChars + toolSchemaChars
  const contentTokensEst = messagePayloadTokensEst + toolSchemaTokensEst
  const mediaTokensEst = payloadEstimate.mediaTokensEst
  const mediaCount = Object.values(payloadEstimate.mediaCounts).reduce((sum, count) => sum + count, 0)
  const totalTokensEst = systemTokensEst + contentTokensEst + mediaTokensEst
  const effectiveOutputLimit = input.maxOutputTokens

  return {
    systemChars,
    systemTokensEst,
    toolCount,
    toolNames,
    userMsgCount,
    assistantMsgCount,
    toolCallCount,
    messagePayloadChars,
    messagePayloadTokensEst,
    toolSchemaChars,
    toolSchemaTokensEst,
    totalContentChars,
    contentTokensEst,
    mediaTokensEst,
    mediaCount,
    mediaCounts: payloadEstimate.mediaCounts,
    totalTokensEst,
    effectiveOutputLimit,
  }
}
