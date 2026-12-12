import Ajv2020 from "ajv/dist/2020"
import type { AnySchema, ErrorObject } from "ajv"
import { tool, jsonSchema, type Tool as AITool, type ModelMessage } from "ai"
import type z from "zod"
import { Token } from "@/util/token"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { Message } from "@/session/message"
import { ContextBudget } from "@/session/context-budget"
import { RequestBudget } from "@/session/request-budget"
import { CompactionHandoff } from "@/session/compaction-handoff"
import { CompactionCoverage } from "@/session/compaction-coverage"
import { compareTimelineOrderKeys, timelineMessageOrderKey } from "@/timeline/order"
import { prepareProviderTool } from "@/tool/surface-resolver"
import type { ProviderToolNameOwner } from "@/tool/provider-name-authority"

/**
 * Pure, business-domain-agnostic and Instance-free request-budget,
 * compaction-thrashing, and structured-output primitives shared by `AgentLoop`.
 */

export const STRUCTURED_OUTPUT_DESCRIPTION =
  "Record structured data matching the requested schema when it is useful; also summarize the turn in the visible assistant message."

// -----------------------------------------------------------------------------
// Structured-output validation & tool creation
// -----------------------------------------------------------------------------

type StrictAITool = AITool & { strict?: boolean }

function strictTool(input: AITool): AITool {
  return { ...(input as StrictAITool), strict: true } as AITool
}

const structuredOutputAjv = new Ajv2020({ allErrors: true, strict: false })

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

export function compileStructuredOutputPayloadValidator(schema: unknown): StructuredOutputPayloadValidator {
  const validate = structuredOutputAjv.compile(schema as AnySchema)
  return (value) => {
    if (validate(value)) return { success: true }
    return { success: false, error: formatJsonSchemaErrors(validate.errors) }
  }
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

export function structuredOutputToolChoice(
  _format: z.infer<typeof Message.Format>,
  _model?: { capabilities?: { reasoning?: boolean } },
): undefined {
  return undefined
}

// -----------------------------------------------------------------------------
// Predictive context budget, compaction thrashing & message diagnostics
// -----------------------------------------------------------------------------

const TOOL_SCHEMA_BUDGET_RATIO_DEFAULT = 0.5
const COMPACTION_MIN_RESIDUE_TOKENS = 1_500
const COMPACTION_THRASHING_MIN_HEADROOM_RATIO = 0.15
const COMPACTION_THRASHING_OVERFLOW_REPEAT_CAP = 3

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
  if (input.totalTokensEst <= input.limit) return { kind: "skip" }

  if (input.toolSchemaTokensEst > input.usableBudget * input.toolSchemaBudgetRatio) {
    return { kind: "fail-tool-schema" }
  }

  const minResidueTokens = input.minResidueTokens ?? COMPACTION_MIN_RESIDUE_TOKENS
  const nonCompressibleTokens = input.systemTokensEst + input.toolSchemaTokensEst
  const postCompactionMinTokens = nonCompressibleTokens + minResidueTokens
  if (postCompactionMinTokens > input.limit) {
    return { kind: "fail-prompt-budget", reason: "post-compaction-still-over" }
  }

  const overflowTokens = input.totalTokensEst - input.limit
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
        chars: JSON.stringify(part).length,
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

export type CompactionThrashingCheck = {
  thrashing: boolean
  reason?: string
  completedAutoCount: number
  completedOverflowCount: number
  postCompactionBaseTokens?: number
  overflowLimit: number
}

export function compactionThrashingOverflow(input: {
  messages: Message.WithParts[]
  sourceUserMessageID: string
  overflowLimit: number
  nonCompressibleTokensEst?: number
}): CompactionThrashingCheck {
  const autoSummaries = input.messages.filter((msg) => {
    if (msg.info.role !== "assistant") return false
    if (msg.info.parentID !== input.sourceUserMessageID) return false
    if (!CompactionHandoff.isValidSummaryMessage(msg.info)) return false
    const marker = msg.parts.find((part): part is Message.CompactionPart => part.type === "compaction")
    return marker?.auto === true
  })
  const completedAutoCount = autoSummaries.length
  const completedOverflowCount = autoSummaries.filter((msg) =>
    msg.parts.some((part) => part.type === "compaction" && part.overflow === true),
  ).length
  if (completedAutoCount < 2 || input.overflowLimit <= 0) {
    return {
      thrashing: false,
      completedAutoCount,
      completedOverflowCount,
      overflowLimit: input.overflowLimit,
    }
  }

  const latestSummary = autoSummaries.at(-1)!
  const latestSummaryOrderKey = timelineMessageOrderKey(latestSummary)
  const latestMarker = latestSummary.parts.find((part): part is Message.CompactionPart => part.type === "compaction")
  const coverage = new Map(latestMarker?.covered_parts?.map((entry) => [entry.messageID, entry]))
  let postCompactionBaseTokens: number | undefined
  let postCompactionToolCalls = 0
  for (const msg of input.messages) {
    if (msg.info.role !== "assistant" || CompactionHandoff.isValidSummaryMessage(msg.info)) continue
    const entry = coverage.get(msg.info.id)
    const matched = entry ? CompactionCoverage.matchingPartIDs(entry, msg) : undefined
    const isOpenForSource =
      msg.info.parentID === input.sourceUserMessageID && msg.info.time.completed === undefined
    if (
      !entry &&
      !isOpenForSource &&
      compareTimelineOrderKeys(timelineMessageOrderKey(msg), latestSummaryOrderKey) <= 0
    ) {
      continue
    }
    for (const part of msg.parts) {
      if (matched?.has(part.id)) continue
      if (part.type === "tool") postCompactionToolCalls += 1
      if (part.type === "step-finish" && postCompactionBaseTokens === undefined) {
        const count = ContextBudget.usageCount(part.tokens)
        if (count > 0) postCompactionBaseTokens = count
      }
    }
  }

  const effectiveBaseTokens = Math.max(postCompactionBaseTokens ?? 0, input.nonCompressibleTokensEst ?? 0)
  const headroom = Math.max(0, input.overflowLimit - effectiveBaseTokens)
  const minRequiredHeadroom = Math.floor(input.overflowLimit * COMPACTION_THRASHING_MIN_HEADROOM_RATIO)
  if (effectiveBaseTokens > 0 && headroom < minRequiredHeadroom) {
    return {
      thrashing: true,
      reason:
        `Compaction thrashing detected after ${completedAutoCount} auto-compactions for source ` +
        `${input.sourceUserMessageID}: post-compaction base prompt (${effectiveBaseTokens} tokens) ` +
        `leaves only ${headroom} tokens below limit=${input.overflowLimit} (<${minRequiredHeadroom} minimum headroom).`,
      completedAutoCount,
      completedOverflowCount,
      postCompactionBaseTokens,
      overflowLimit: input.overflowLimit,
    }
  }

  if (completedOverflowCount >= COMPACTION_THRASHING_OVERFLOW_REPEAT_CAP && postCompactionToolCalls <= 2) {
    return {
      thrashing: true,
      reason:
        `Compaction thrashing detected after ${completedOverflowCount} overflow compactions for source ` +
        `${input.sourceUserMessageID} with only ${postCompactionToolCalls} tool call(s) in the latest epoch.`,
      completedAutoCount,
      completedOverflowCount,
      postCompactionBaseTokens,
      overflowLimit: input.overflowLimit,
    }
  }

  return {
    thrashing: false,
    completedAutoCount,
    completedOverflowCount,
    postCompactionBaseTokens,
    overflowLimit: input.overflowLimit,
  }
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
  model: Provider.Model
}): TurnRequestBudgetEstimate {
  const systemChars = input.system.reduce((sum, s) => sum + s.length, 0)
  const systemTokensEst = input.system.reduce((sum, s) => sum + Token.estimate(s), 0)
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
  const effectiveOutputLimit = ProviderTransform.maxOutputTokens(input.model)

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
