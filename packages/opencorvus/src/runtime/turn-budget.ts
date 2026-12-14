import Ajv2020 from "ajv/dist/2020"
import type { AnySchema, ErrorObject } from "ajv"
import { tool, jsonSchema, type Tool as AITool, type ModelMessage } from "ai"
import type z from "zod"
import { CanonicalCache } from "@/util/canonical-cache"
import { canonicalDigestSource } from "@/util/canonical-digest"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { Message } from "@/session/message"
import { ContextBudget } from "@/session/context-budget"
import { RequestBudget } from "@/session/request-budget"
import { CompactionHandoff } from "@/session/compaction-handoff"
import { CompactionCoverage } from "@/session/compaction-coverage"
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
  value: Record<string, unknown>,
) => { success: true } | { success: false; error: string }

function isStructuredOutputPayload(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function structuredOutputPayloadType(value: unknown): string {
  if (value === undefined) return "undefined"
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  return typeof value
}

function formatJsonSchemaErrors(errors: ErrorObject[] | null | undefined): string {
  if (!errors?.length) return "schema validator rejected the payload"
  return errors.map((error) => `${error.instancePath || "<root>"} ${error.message ?? "is invalid"}`).join("; ")
}

function compileUncachedStructuredOutputValidator(schema: unknown): StructuredOutputPayloadValidator {
  const ajv = new Ajv2020({ allErrors: true, strict: false })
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
): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
  if (!isStructuredOutputPayload(payload)) {
    return {
      ok: false,
      reason: `StructuredOutput payload must be a JSON object; received ${structuredOutputPayloadType(payload)}`,
    }
  }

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

export function providerToolResultToModelOutput(args: unknown) {
  const output = unwrapAIToolModelOutputArgs(args)
  if (typeof output === "string") return { type: "text", value: output }
  if (isProjectToolResult(output)) return { type: "text", value: output.output }
  return { type: "json", value: output as never }
}

export function createStructuredOutputTool(input: {
  schema: Record<string, any>
  onSuccess: (output: unknown) => void
}): AITool {
  const { $schema, ...toolSchema } = input.schema
  const inputSchema = jsonSchema(toolSchema as any)
  const payloadValidator = compileStructuredOutputPayloadValidator(toolSchema)
  return strictTool(
    tool({
      id: "StructuredOutput" as any,
      description: STRUCTURED_OUTPUT_DESCRIPTION,
      inputSchema,
      async execute(args) {
        const payload = validateStructuredOutputPayload(args, payloadValidator)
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

export const STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY = "structured_output_enforcement" as const

export type StructuredOutputEnforcementMetadata = {
  attempt: number
  max_retries: number
  origin_user_message_id: string
  previous_assistant_id: string
}

export function structuredOutputToolChoice(
  format: z.infer<typeof Message.Format> | undefined,
  options?: { force?: boolean },
): { type: "tool"; toolName: "StructuredOutput" } | undefined {
  if (format?.type !== "json_schema") return undefined
  if (options?.force !== true) return undefined
  return { type: "tool", toolName: "StructuredOutput" }
}

export function readStructuredOutputEnforcement(
  extra: Record<string, unknown> | undefined,
): StructuredOutputEnforcementMetadata | undefined {
  const raw = extra?.[STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY]
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  if (
    typeof record.attempt !== "number" ||
    !Number.isInteger(record.attempt) ||
    record.attempt < 1 ||
    typeof record.max_retries !== "number" ||
    !Number.isInteger(record.max_retries) ||
    record.max_retries < 0 ||
    typeof record.origin_user_message_id !== "string" ||
    !record.origin_user_message_id ||
    typeof record.previous_assistant_id !== "string" ||
    !record.previous_assistant_id
  ) {
    return undefined
  }
  return {
    attempt: record.attempt,
    max_retries: record.max_retries,
    origin_user_message_id: record.origin_user_message_id,
    previous_assistant_id: record.previous_assistant_id,
  }
}

export function structuredOutputEnforcementAttempt(user: Pick<Message.User, "extra">): number {
  return readStructuredOutputEnforcement(user.extra)?.attempt ?? 0
}

export function isStructuredOutputEnforcementMessage(user: Pick<Message.User, "extra">): boolean {
  return readStructuredOutputEnforcement(user.extra) !== undefined
}

export function structuredOutputMaxRetries(
  format: Extract<Message.OutputFormat, { type: "json_schema" }>,
): number {
  return typeof format.retryCount === "number" && Number.isInteger(format.retryCount) && format.retryCount >= 0
    ? format.retryCount
    : 2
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
  const value = Number(raw ?? process.env.OPENCORVUS_TOOL_SCHEMA_BUDGET_RATIO ?? "")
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

export function alreadyCompactedPromptBudgetError(input: {
  sourceUserID: string
  reason: string
  systemTokensEst: number
  messagePayloadChars: number
  toolSchemaChars: number
  systemChars: number
  usableBudget: number
  limit: number
  toolNames: string
}) {
  return new Message.PromptBudgetOverflowError({
    message:
      `${input.reason} after source user ${input.sourceUserID} already had ` +
      `a valid structured compaction summary. Recording another same-source ` +
      `compaction cannot reduce the remaining filtered prompt.`,
    systemTokensEst: input.systemTokensEst,
    messagePayloadChars: input.messagePayloadChars,
    toolSchemaChars: input.toolSchemaChars,
    compressibleMessageChars: input.messagePayloadChars,
    nonCompressiblePromptChars: input.systemChars + input.toolSchemaChars,
    usableBudget: input.usableBudget,
    limit: input.limit,
    toolNames: input.toolNames,
  }).toObject()
}

export function summarizeModelMessagePayloads(messages: ModelMessage[], limit = 8) {
  const rows: Array<{
    messageIndex: number
    partIndex: number
    role: string
    type: string
    chars: number
    toolName?: string
    toolCallId?: string
    mediaType?: string
  }> = []
  messages.forEach((message, messageIndex) => {
    const content = Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }]
    content.forEach((part, partIndex) => {
      const p = part as Record<string, unknown>
      rows.push({
        messageIndex,
        partIndex,
        role: message.role,
        type: typeof p.type === "string" ? p.type : "unknown",
        chars: RequestBudget.estimateJsonValueChars(part),
        toolName: typeof p.toolName === "string" ? p.toolName : undefined,
        toolCallId: typeof p.toolCallId === "string" ? p.toolCallId : undefined,
        mediaType: typeof p.mediaType === "string" ? p.mediaType : undefined,
      })
    })
  })
  return rows.sort((a, b) => b.chars - a.chars).slice(0, limit)
}

export function lastRequestTokenUsage(message: Message.WithParts): Message.Assistant["tokens"] | undefined {
  for (let i = message.parts.length - 1; i >= 0; i--) {
    const part = message.parts[i]
    if (part.type === "step-finish") return part.tokens
  }
  return undefined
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
      CompactionHandoff.isValidSummaryMessage(msg.info) &&
      msg.parts.some((part) => part.type === "compaction"),
  )
}

export function hasCompletedCompactionForSource(messages: Message.WithParts[], sourceUserMessageID: string): boolean {
  return completedCompactionForSource(messages, sourceUserMessageID) !== undefined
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

/** Material explicitly retained by the latest checkpoint can still be compacted once. */
export function hasUncompactedRetainedTailForSource(
  messages: Message.WithParts[],
  sourceUserMessageID: string,
): boolean {
  const summary = completedCompactionForSource(messages, sourceUserMessageID)
  const marker = summary?.parts.find((part): part is Message.CompactionPart => part.type === "compaction")
  if (!marker?.tail_start_id) return false
  const start = messages.findIndex((message) => message.info.id === marker.tail_start_id)
  if (start < 0) return false
  const sourceIndex = messages.findIndex((message) => message.info.id === sourceUserMessageID)
  const followingInput = messages.findIndex((message, index) => index > sourceIndex && message.info.role === "user")
  const coverage = new Map(marker.covered_parts?.map((entry) => [entry.messageID, entry]))
  return messages.slice(start, followingInput < 0 ? undefined : followingInput).some((message) => {
    if (message.info.role !== "assistant" || CompactionHandoff.isValidSummaryMessage(message.info)) return false
    const entry = coverage.get(message.info.id)
    return hasUncoveredCompactionMaterial(message, entry ? CompactionCoverage.matchingPartIDs(entry, message) : undefined)
  })
}

export function hasPostCompactionMaterialForSource(
  messages: Message.WithParts[],
  sourceUserMessageID: string,
): boolean {
  const latestSummaryIndex = messages.findLastIndex(
    (msg) =>
      msg.info.role === "assistant" &&
      msg.info.parentID === sourceUserMessageID &&
      CompactionHandoff.isValidSummaryMessage(msg.info),
  )
  if (latestSummaryIndex < 0) return false
  const summaryOrderKey = timelineMessageOrderKey(messages[latestSummaryIndex]!)
  const marker = messages[latestSummaryIndex]!.parts.find((part) => part.type === "compaction")
  const coverage = new Map(marker?.covered_parts?.map((entry) => [entry.messageID, entry]))
  return messages.some((msg) => {
    if (msg.info.role === "assistant" && CompactionHandoff.isValidSummaryMessage(msg.info)) return false
    const entry = coverage.get(msg.info.id)
    const matched = entry ? CompactionCoverage.matchingPartIDs(entry, msg) : undefined
    if (
      entry &&
      msg.info.role === "assistant" &&
      CompactionCoverage.diagnosticsDigest(msg.info) !== entry.diagnostics_sha256
    ) {
      return true
    }
    if (!entry && compareTimelineOrderKeys(timelineMessageOrderKey(msg), summaryOrderKey) <= 0) return false
    return hasUncoveredCompactionMaterial(msg, matched)
  })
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
  effectiveOutputLimit: number
}

export function estimateTurnRequestBudget(input: {
  system: readonly string[]
  modelMessages: ModelMessage[]
  tools: Record<string, AITool>
  maxOutputTokens: number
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
