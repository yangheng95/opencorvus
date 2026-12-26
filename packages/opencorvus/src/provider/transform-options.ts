import { mergeDeep } from "remeda"
import { isResponses, protocolCapabilities } from "./protocol-resolver"
import type { JSONSchema7 } from "@ai-sdk/provider"
import type { JSONSchema } from "zod/v4/core"
import type { ProviderModel } from "./model-schema"
import { Flag } from "@/flag/flag"
import { requiresOpenAIStrictToolSchema } from "./strict-tool-schema"
import { transformSchema, type SchemaMode } from "./transform-schema"

export const OUTPUT_TOKEN_MAX = Flag.OPENCORVUS_EXPERIMENTAL_OUTPUT_TOKEN_MAX || 64_000
export type ToolChoice = "auto" | "required" | "none" | { type: "tool"; toolName: string }
const GPT5_NATIVE_SDKS: ReadonlySet<string> = new Set(["@ai-sdk/openai", "@ai-sdk/azure"])

// Maps npm package to the key the AI SDK expects for providerOptions
function sdkKey(npm: string): string | undefined {
  switch (npm) {
    case "@ai-sdk/openai":
    case "@ai-sdk/azure":
      return "openai"
    case "@ai-sdk/amazon-bedrock":
      return "bedrock"
    case "@ai-sdk/anthropic":
    case "@ai-sdk/google-vertex/anthropic":
      return "anthropic"
    case "@ai-sdk/google-vertex":
    case "@ai-sdk/google":
      return "google"
    case "@ai-sdk/gateway":
      return "gateway"
    case "@openrouter/ai-sdk-provider":
      return "openrouter"
    case "@ai-sdk/xai":
      return "xai"
  }
  return undefined
}

// The compatible adapter prefixes its model class with the provider name.
// The selected option key also owns signatures on streamed tool calls.
export function optionKeys(model: ProviderModel) {
  if (model.api.npm === "@ai-sdk/openai-compatible") {
    const source = model.providerID.split(".", 1)[0]!.trim()
    return { source, key: source.replace(/[_-]([a-z])/g, (_, letter: string) => letter.toUpperCase()) }
  }
  return { source: model.providerID, key: sdkKey(model.api.npm) ?? model.providerID }
}

/** A completed summary helper is an intermediate handoff in the consuming conversation. */
export function compactionContinuationMetadata(model: ProviderModel) {
  if (isResponses(model.api.protocol) && sdkKey(model.api.npm) === "openai")
    return providerOptions(model, { phase: "commentary" })
  return undefined
}

/** Minimal static top-level instructions required by the Codex OAuth Responses endpoint.
 *  The Codex Responses backend does not prefix-cache top-level `instructions`; keeping it
 *  minimal and placing the real frozen system prompt in `input[0]` (`role: "developer"`)
 *  allows the entire static system prompt to enter the KV prefix cache (~98-99% hit rate). */
export const OPENAI_OAUTH_BASE_INSTRUCTIONS =
  "You are OpenCorvus. Follow the developer instructions provided in the conversation input."

export function modelOptions(input: Parameters<typeof options>[0]) {
  return mergeDeep(options(input), input.model.options)
}

export function options(input: {
  model: ProviderModel
  sessionID: string
  providerOptions?: Record<string, unknown>
}): Record<string, unknown> {
  const result: Record<string, unknown> = { ...(input.model.transform?.options ?? {}) }

  const protocol = input.model.api.protocol
  const capabilities = protocolCapabilities(input.model)
  if (isResponses(protocol)) {
    result.store = false
    if (
      input.model.api.npm !== "@ai-sdk/xai" &&
      (protocol === "open-responses" || capabilities.reasoning.representation === "encrypted")
    ) {
      result.include = ["reasoning.encrypted_content"]
    }
  }
  if (protocol === "anthropic-messages") {
    result.toolStreaming = capabilities.tools.streamingInput
    if (capabilities.reasoning.adaptive) result.thinking = { type: "adaptive" }
  }

  if (input.model.api.npm === "@openrouter/ai-sdk-provider") {
    result["usage"] = {
      include: true,
    }
    if (input.model.api.id.includes("gemini-3")) {
      result["reasoning"] = { effort: "high" }
    }
  }

  if (
    input.model.providerID === "baseten" ||
    (input.model.providerID === "opencorvus" && ["kimi-k2-thinking", "glm-4.6"].includes(input.model.api.id))
  ) {
    result["chat_template_args"] = { enable_thinking: true }
  }

  if (input.model.capabilities.reasoning && isZhipuCompatible(input.model)) {
    result["thinking"] = {
      type: "enabled",
      clear_thinking: false,
    }
  }

  if (
    input.providerOptions?.setCacheKey !== false &&
    (capabilities.supportsPromptCacheKey || input.providerOptions?.setCacheKey)
  ) {
    result["promptCacheKey"] = input.sessionID
  }

  if (protocol === "google-interactions") {
    result.store = false
    result.thinkingSummaries = "auto"
  }
  if (protocol === "google-gemini" && input.model.capabilities.reasoning) {
    result["thinkingConfig"] = {
      includeThoughts: true,
      ...(input.model.api.id.includes("gemini-3") ? { thinkingLevel: "high" } : {}),
    }
  }

  // Enable thinking by default for kimi-k2.5/k2p5 models using anthropic SDK
  const modelId = input.model.api.id.toLowerCase()
  if (
    input.model.capabilities.reasoning && protocol === "anthropic-messages" && (maxOutputTokens(input.model) ?? 0) > 1024 &&
    (modelId.includes("k2p5") || modelId.includes("kimi-k2.5") || modelId.includes("kimi-k2p5"))
  ) {
    result["thinking"] = {
      type: "enabled",
      budgetTokens: thinkingBudget(input.model, "high"),
    }
  }

  // DashScope's OpenAI-compatible API requires `enable_thinking: true` in the request body
  // to return reasoning_content. Without it, reasoning models never output thinking tokens.
  // Detect DashScope by API URL rather than hardcoding providerIDs.
  if (
    (input.model.api.url?.includes("dashscope") || modelId.startsWith("qwen3")) &&
    input.model.capabilities.reasoning &&
    input.model.api.npm === "@ai-sdk/openai-compatible" &&
    !modelId.includes("kimi-k2-thinking")
  ) {
    result["enable_thinking"] = true
  }

  // GPT reasoning params: only for SDKs that natively support them.
  // Generic @ai-sdk/openai-compatible providers (e.g. litellm proxies) pass
  // these as raw body fields — backends that don't recognise them return 400.
  if (
    /^gpt-[56](?:[.-]|$)/.test(modelId) &&
    !input.model.api.id.includes("gpt-5-chat") &&
    (GPT5_NATIVE_SDKS.has(input.model.api.npm) || input.model.providerID.startsWith("opencorvus"))
  ) {
    if (input.model.capabilities.reasoning && capabilities.reasoning.supportedEfforts.includes("medium")) {
      result["reasoningEffort"] = "medium"
      if (isResponses(protocol)) result["reasoningSummary"] = "auto"
    }

    // Only set textVerbosity for non-chat gpt-5.x models
    // Chat models (e.g. gpt-5.2-chat-latest) only support "medium" verbosity
    if (
      input.model.api.id.includes("gpt-5.") &&
      !input.model.api.id.includes("codex") &&
      !input.model.api.id.includes("-chat") &&
      input.model.providerID !== "azure"
    ) {
      result["textVerbosity"] = "low"
    }
  }

  if (
    protocol === "openai-chat" &&
    input.model.capabilities.reasoning &&
    input.model.api.npm === "@ai-sdk/openai-compatible"
  ) {
    if (["deepseek", "moonshotai", "moonshotai-cn"].includes(input.model.providerID))
      result.thinking = { type: "enabled" }
    if (input.model.providerID === "minimax") result.reasoning_split = true
  }

  if (input.model.providerID === "venice") {
    result["promptCacheKey"] = input.sessionID
  }

  if (input.model.providerID === "openrouter") {
    result["prompt_cache_key"] = input.sessionID
  }
  if (input.model.api.npm === "@ai-sdk/gateway") {
    result["gateway"] = {
      caching: "auto",
    }
  }

  return result
}

export function smallOptions(model: ProviderModel) {
  if (isResponses(model.api.protocol)) {
    const { supportedEfforts } = protocolCapabilities(model).reasoning
    const effort = supportedEfforts.find((value) => value === "minimal" || value === "low")
    return {
      store: false,
      ...(model.api.npm !== "@ai-sdk/xai" && effort ? { reasoningEffort: effort } : {}),
    }
  }
  if (model.api.protocol === "google-interactions") return { store: false, thinkingLevel: "low" }
  if (model.api.protocol === "google-gemini") {
    // gemini-3 uses thinkingLevel, gemini-2.5 uses thinkingBudget
    if (model.api.id.includes("gemini-3")) {
      const { supportedEfforts } = protocolCapabilities(model).reasoning
      const thinkingLevel = supportedEfforts.find((value) => value === "minimal" || value === "low") ?? "low"
      return { thinkingConfig: { thinkingLevel } }
    }
    return { thinkingConfig: { thinkingBudget: model.api.id.includes("2.5-pro") ? 128 : 0 } }
  }
  if (model.providerID === "openrouter") {
    if (model.api.id.includes("google")) {
      return { reasoning: { enabled: false } }
    }
    return { reasoningEffort: "minimal" }
  }

  if (model.providerID === "venice") {
    return { veniceParameters: { disableThinking: true } }
  }

  return {}
}

/** Project trusted instructions through the provider's existing authentication contract.
 *  - Preserves multi-block system arrays (`[stablePrefix, volatileTail]`) so
 *    `ProviderTransform.message()` can relocate volatile blocks to the request tail on
 *    protocols that support trailing system/developer messages, and `applyCaching()` can
 *    anchor its 1h TTL breakpoint on the immutable leading prefix.
 *  - On OpenAI OAuth (Codex Responses), keeps top-level `options.instructions` minimal
 *    and constant while projecting the full system prompt as `SystemModelMessage` entries
 *    so `@ai-sdk/openai` places `stablePrefix` in `input[0]` (`role: "developer"`), where
 *    the Codex Responses KV cache actually indexes it. */
export function instructionOptions(
  model: ProviderModel,
  input: { text: string; parts?: readonly string[]; oauth: boolean; options: Record<string, unknown> },
): {
  instructions: string | Array<{ role: "system"; content: string }> | undefined
  options: Record<string, unknown>
} {
  const {
    preferred_edit_tool: _editor,
    supportsMultiPartToolContent: _multipart,
    adaptiveThinking: _adaptive,
    strictSchema: _strict,
    includeUsage: _usage,
    ...options
  } = input.options
  if (isResponses(model.api.protocol) && options.reasoningEffort === "none") delete options.reasoningSummary
  if (isZhipuCompatible(model) && (options.thinking as { type?: unknown } | undefined)?.type === "disabled") {
    options.thinking = { type: "disabled" }
    delete options.clear_thinking
  }
  const nonEmptyParts = input.parts?.filter((part) => part.length > 0)
  const projectedInstructions: string | Array<{ role: "system"; content: string }> | undefined =
    nonEmptyParts && nonEmptyParts.length >= 2
      ? nonEmptyParts.map((content) => ({ role: "system" as const, content }))
      : nonEmptyParts && nonEmptyParts.length === 1
        ? nonEmptyParts[0]
        : input.text.length > 0
          ? input.text
          : undefined

  if (model.providerID === "openai" && input.oauth && model.api.protocol === "openai-responses") {
    return {
      instructions: projectedInstructions,
      options: { ...options, instructions: OPENAI_OAUTH_BASE_INSTRUCTIONS },
    }
  }
  return { instructions: projectedInstructions ?? input.text, options }
}

// Maps model ID prefix to provider slug used in providerOptions.
// Example: "amazon/nova-2-lite" → "bedrock"
const SLUG_OVERRIDES: Record<string, string> = {
  amazon: "bedrock",
}

type ProviderOptions = NonNullable<import("ai").ModelMessage["providerOptions"]>

function isOptionNamespace(value: unknown): value is ProviderOptions[string] {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export function providerOptions(model: ProviderModel, input: Record<string, unknown>): ProviderOptions {
  const options = input as ProviderOptions[string]
  if (model.api.npm === "@ai-sdk/gateway") {
    // Gateway providerOptions are split across two namespaces:
    // - `gateway`: gateway-native routing/caching controls (order, only, byok, etc.)
    // - `<upstream slug>`: provider-specific model options (anthropic/openai/...)
    // We keep `gateway` as-is and route every other top-level option under the
    // model-derived upstream slug.
    const i = model.api.id.indexOf("/")
    const rawSlug = i > 0 ? model.api.id.slice(0, i) : undefined
    const slug = rawSlug ? (SLUG_OVERRIDES[rawSlug] ?? rawSlug) : undefined
    const gateway = options.gateway
    const rest = Object.fromEntries(Object.entries(options).filter(([k]) => k !== "gateway"))
    const has = Object.keys(rest).length > 0

    const result: ProviderOptions = {}
    if (isOptionNamespace(gateway)) result.gateway = gateway

    if (has) {
      if (slug) {
        // Route model-specific options under the provider slug
        result[slug] = rest
      } else if (isOptionNamespace(gateway)) {
        result.gateway = { ...gateway, ...rest }
      } else {
        result.gateway = rest
      }
    }

    return result
  }

  const { key } = optionKeys(model)
  if (model.api.npm === "@ai-sdk/azure") {
    return { [key]: options, azure: options }
  }
  return { [key]: options }
}

export function optionsForToolRequest(
  model: ProviderModel,
  options: { [x: string]: unknown },
  input: {
    toolChoice: ToolChoice | undefined
  },
) {
  if (!toolChoiceForcesToolCall(input.toolChoice)) return options
  if (hasEnableThinkingToolChoiceConflict(model, options)) {
    return { ...options, enable_thinking: false }
  }
  if (hasDeepSeekThinkingToolChoiceConflict(model)) {
    const current = options.thinking
    if (current && typeof current === "object" && (current as { type?: unknown }).type === "disabled") {
      return options
    }
    return { ...options, thinking: { type: "disabled" } }
  }
  if (hasZhipuThinkingToolChoiceConflict(model, options)) {
    return { ...options, thinking: { type: "disabled" } }
  }
  if (hasMoonshotThinkingToolChoiceConflict(model, options)) {
    return { ...options, thinking: { type: "disabled" } }
  }
  if (hasAnthropicManualThinkingToolChoiceConflict(model, options)) {
    return { ...options, thinking: { type: "disabled" } }
  }
  if (hasBedrockManualReasoningToolChoiceConflict(model, options)) {
    return { ...options, reasoningConfig: { type: "disabled" } }
  }
  return options
}

function toolChoiceForcesToolCall(toolChoice: ToolChoice | undefined) {
  return toolChoice === "required" || (typeof toolChoice === "object" && toolChoice.type === "tool")
}

function hasEnableThinkingToolChoiceConflict(model: ProviderModel, options: { [x: string]: unknown }) {
  if (model.api.npm !== "@ai-sdk/openai-compatible" || options.enable_thinking !== true) return false
  const modelID = `${model.id} ${model.api.id}`.toLowerCase()
  const isDashScope = model.api.url?.includes("dashscope") === true
  const isKimiDashScope =
    isDashScope && (modelID.includes("kimi-k2.5") || modelID.includes("kimi-k2p5") || modelID.includes("k2p5"))
  const isQwen3 =
    isDashScope ||
    model.id.toLowerCase().startsWith("qwen3") ||
    model.api.id.toLowerCase().startsWith("qwen3")
  return isKimiDashScope || isQwen3
}

function hasDeepSeekThinkingToolChoiceConflict(model: ProviderModel) {
  if (!model.capabilities?.reasoning) return false
  if (model.api.npm !== "@ai-sdk/openai-compatible" && model.api.npm !== "@ai-sdk/deepseek") return false
  const identity = `${model.providerID} ${model.id} ${model.api.id} ${model.api.url ?? ""}`.toLowerCase()
  return identity.includes("deepseek")
}

function isZhipuCompatible(model: ProviderModel) {
  return ["zai", "zhipuai"].includes(model.providerID) && model.api.npm === "@ai-sdk/openai-compatible"
}

function hasZhipuThinkingToolChoiceConflict(model: ProviderModel, options: { [x: string]: unknown }) {
  return (
    isZhipuCompatible(model) &&
    Boolean(options.thinking) &&
    typeof options.thinking === "object" &&
    (options.thinking as { type?: unknown }).type === "enabled"
  )
}

function hasMoonshotThinkingToolChoiceConflict(model: ProviderModel, options: { [x: string]: unknown }) {
  return (
    ["moonshotai", "moonshotai-cn"].includes(model.providerID) &&
    Boolean(options.thinking) &&
    typeof options.thinking === "object" &&
    (options.thinking as { type?: unknown }).type === "enabled"
  )
}

function hasAnthropicManualThinkingToolChoiceConflict(model: ProviderModel, options: { [x: string]: unknown }) {
  return (
    model.api.protocol === "anthropic-messages" &&
    Boolean(options.thinking) &&
    typeof options.thinking === "object" &&
    (options.thinking as { type?: unknown }).type === "enabled"
  )
}

function hasBedrockManualReasoningToolChoiceConflict(model: ProviderModel, options: { [x: string]: unknown }) {
  return (
    model.api.protocol === "bedrock-converse" &&
    Boolean(options.reasoningConfig) &&
    typeof options.reasoningConfig === "object" &&
    (options.reasoningConfig as { type?: unknown }).type === "enabled"
  )
}

type OutputLimitConfig = {
  provider?: Record<string, { models?: Record<string, { limit?: { output?: number } }> } | undefined>
}

export function maxOutputTokens(model: ProviderModel, config?: OutputLimitConfig): number | undefined {
  const configuredOutput = config?.provider?.[model.providerID]?.models?.[model.id]?.limit?.output
  if (typeof configuredOutput === "number" && Number.isFinite(configuredOutput) && configuredOutput > 0) {
    return Flag.OPENCORVUS_EXPERIMENTAL_OUTPUT_TOKEN_MAX
      ? Math.min(configuredOutput, Flag.OPENCORVUS_EXPERIMENTAL_OUTPUT_TOKEN_MAX)
      : configuredOutput
  }
  if (model.limit.output > 0) {
    return Math.min(model.limit.output, OUTPUT_TOKEN_MAX)
  }
  if (Flag.OPENCORVUS_EXPERIMENTAL_OUTPUT_TOKEN_MAX) {
    return Flag.OPENCORVUS_EXPERIMENTAL_OUTPUT_TOKEN_MAX
  }
  // Anthropic Messages requires max_tokens in the wire payload, and @ai-sdk/anthropic
  // silently caps unknown models to 4,096 tokens when maxOutputTokens is omitted.
  if (model.api.protocol === "anthropic-messages") {
    return OUTPUT_TOKEN_MAX
  }
  return undefined
}

/** Shared by the selectable variants and the effective post-hook request. */
export function reasoningBudgetCeiling(model: ProviderModel, total = maxOutputTokens(model) ?? OUTPUT_TOKEN_MAX) {
  const reserve = model.api.protocol === "bedrock-converse" || model.api.protocol === "google-gemini"
    ? Math.min(1024, Math.ceil(total / 2))
    : 1
  return Math.max(0, Math.floor(total) - reserve)
}

export function thinkingBudget(model: ProviderModel, level: "high" | "max") {
  const total = maxOutputTokens(model) ?? OUTPUT_TOKEN_MAX
  const desired = level === "max" ? 31_999 : Math.min(16_000, Math.max(1024, Math.floor(total / 2 - 1)))
  return Math.min(desired, reasoningBudgetCeiling(model, total))
}

/**
 * Translate OpenCorvus's total output budget into the `maxOutputTokens` and
 * reasoning budget passed to the underlying AI SDK adapter.
 *
 * `@ai-sdk/amazon-bedrock` adds `reasoningConfig.budgetTokens` on top of
 * `maxOutputTokens` when setting Converse `inferenceConfig.maxTokens`.
 * Subtracting `budgetTokens` (and clamping `budgetTokens < totalMaxOutputTokens`)
 * guarantees the wire total stays within `totalMaxOutputTokens` while keeping
 * `ContextBudget` and `RsiBudgetLedger` on the true total output ceiling.
 */
export function sdkOutputBudget(
  model: ProviderModel,
  totalMaxOutputTokens: number | undefined,
  options: Record<string, unknown>,
): { maxOutputTokens: number | undefined; options: Record<string, unknown> } {
  if (totalMaxOutputTokens === undefined) return { maxOutputTokens: undefined, options }
  const total = Math.max(1, Math.floor(totalMaxOutputTokens))
  if (model.api.protocol === "google-gemini") {
    const config = options.thinkingConfig as { thinkingBudget?: unknown } | undefined
    if (typeof config?.thinkingBudget === "number" && config.thinkingBudget > 0) {
      const thinkingBudget = Math.min(config.thinkingBudget, reasoningBudgetCeiling(model, total))
      return {
        maxOutputTokens: total,
        options: { ...options, thinkingConfig: { ...config, thinkingBudget } },
      }
    }
  }
  if (!["anthropic-messages", "bedrock-converse"].includes(model.api.protocol)) {
    return { maxOutputTokens: totalMaxOutputTokens, options }
  }
  const bedrock = model.api.protocol === "bedrock-converse"
  const field = bedrock ? "reasoningConfig" : "thinking"
  const reasoning = options[field]
  if (!reasoning || typeof reasoning !== "object" || Array.isArray(reasoning)) {
    return { maxOutputTokens: totalMaxOutputTokens, options }
  }
  const config = reasoning as { type?: unknown; budgetTokens?: unknown }
  if (
    config.type !== "enabled" ||
    typeof config.budgetTokens !== "number" ||
    !Number.isFinite(config.budgetTokens) ||
    config.budgetTokens <= 0
  ) {
    return { maxOutputTokens: totalMaxOutputTokens, options }
  }
  const clampedBudget = Math.min(Math.floor(config.budgetTokens), reasoningBudgetCeiling(model, total))
  if (clampedBudget < 1024) {
    const adjusted = { ...options }
    delete adjusted[field]
    return { maxOutputTokens: total, options: adjusted }
  }
  const sdkMax = bedrock ? total - clampedBudget : total
  const adjustedOptions =
    clampedBudget === config.budgetTokens
      ? options
      : { ...options, [field]: { ...config, budgetTokens: clampedBudget } }
  return { maxOutputTokens: sdkMax, options: adjustedOptions }
}

/** Finalize after merging model, helper and instruction options, before SDK namespacing. */
export function finalizeStreamingRequestOptions(input: {
  model: ProviderModel
  config: OutputLimitConfig
  options: Record<string, unknown>
  outputCap?: number | "omit"
}) {
  const ceiling = maxOutputTokens(input.model, input.config)
  const total = input.outputCap === "omit"
    ? undefined
    : input.outputCap === undefined ? ceiling : Math.min(input.outputCap, ceiling ?? input.outputCap)
  const budget = sdkOutputBudget(input.model, total, input.options)
  return {
    maxOutputTokens: budget.maxOutputTokens,
    providerOptions: providerOptions(input.model, budget.options),
  }
}

export function schemaMode(model: ProviderModel): SchemaMode {
  const isGemini = model.api.protocol === "google-gemini" || model.api.protocol === "google-interactions"
  const isOpenAIStrict = requiresOpenAIStrictToolSchema(model)
  const modeKey = `${isGemini ? "g" : ""}|${isOpenAIStrict ? "s" : ""}`
  return { isGemini, isOpenAIStrict, modeKey }
}

export function schema(model: ProviderModel, schema: JSONSchema.BaseSchema | JSONSchema7): JSONSchema7 {
  return transformSchema(schema, schemaMode(model))
}
