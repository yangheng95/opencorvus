import { anthropicModelCapabilities } from "@ai-sdk/anthropic"
import { googleModelCapabilities } from "@ai-sdk/google"
import { openaiModelCapabilities } from "@ai-sdk/openai"
import { xaiModelCapabilities } from "@ai-sdk/xai"
import { isWorkflowModel } from "gitlab-ai-provider"
import { LanguageProtocol, type ResolvedProtocolCapabilities } from "./protocol"
import type { ProviderModel } from "./model-schema"

export class ProviderProtocolError extends Error {
  override readonly name = "ProviderProtocolError"
  constructor(
    readonly code: "PROVIDER_PROTOCOL_UNSUPPORTED" | "PROVIDER_PROTOCOL_AUTH_CONFLICT",
    detail: string,
  ) {
    super(detail.startsWith(code) ? detail : `${code}: ${detail}`)
  }
}

const sdkByProtocol: Record<LanguageProtocol, string> = {
  "openai-responses": "@ai-sdk/openai",
  "open-responses": "@ai-sdk/openai",
  "openai-chat": "@ai-sdk/openai-compatible",
  "anthropic-messages": "@ai-sdk/anthropic",
  "google-gemini": "@ai-sdk/google",
  "google-interactions": "@ai-sdk/google",
  "bedrock-converse": "@ai-sdk/amazon-bedrock",
  "gitlab-agentic": "gitlab-ai-provider",
  "gitlab-workflow": "gitlab-ai-provider",
}

const supported: Record<string, readonly LanguageProtocol[]> = {
  "@ai-sdk/openai": ["openai-responses", "openai-chat", "open-responses"],
  "@ai-sdk/openai-compatible": ["openai-chat", "open-responses", "openai-responses"],
  "@ai-sdk/azure": ["openai-responses", "openai-chat"],
  "@ai-sdk/xai": ["openai-responses"],
  "@ai-sdk/amazon-bedrock/mantle": ["openai-responses", "openai-chat"],
  "@ai-sdk/anthropic": ["anthropic-messages"],
  "@ai-sdk/google-vertex/anthropic": ["anthropic-messages"],
  "@ai-sdk/google": ["google-gemini", "google-interactions"],
  "@ai-sdk/google-vertex": ["google-gemini", "google-interactions"],
  "@ai-sdk/amazon-bedrock": ["bedrock-converse"],
  "gitlab-ai-provider": ["gitlab-agentic", "gitlab-workflow"],
}

const builtins: Record<string, string> = {
  openai: "@ai-sdk/openai",
  anthropic: "@ai-sdk/anthropic",
  azure: "@ai-sdk/azure",
  "azure-cognitive-services": "@ai-sdk/azure",
  xai: "@ai-sdk/xai",
  google: "@ai-sdk/google",
  "google-ai-plan": "@ai-sdk/google",
  "google-vertex": "@ai-sdk/google-vertex",
  "google-vertex-anthropic": "@ai-sdk/google-vertex/anthropic",
  "amazon-bedrock": "@ai-sdk/amazon-bedrock",
  gitlab: "gitlab-ai-provider",
}

export type ProtocolInput = {
  providerID: string
  modelID?: string
  modelProtocol?: LanguageProtocol
  protocol?: LanguageProtocol
  catalogProtocol?: LanguageProtocol
  endpoints?: readonly string[]
  npm?: string
  authProtocol?: LanguageProtocol
}

export function advertisedProtocols(endpoints: readonly string[]): LanguageProtocol[] {
  const protocols: LanguageProtocol[] = []
  if (endpoints.includes("/v1/messages")) protocols.push("anthropic-messages")
  if (endpoints.includes("/responses")) protocols.push("open-responses")
  if (endpoints.includes("/chat/completions")) protocols.push("openai-chat")
  return protocols
}

export function protocolSupportedBySdk(npm: string | undefined, protocol: LanguageProtocol): boolean {
  if (!npm) return false
  const normalized = npm === "@gitlab/gitlab-ai-provider" ? "gitlab-ai-provider" : npm
  return (Object.hasOwn(supported, normalized) ? supported[normalized] : ["openai-chat"]).includes(protocol)
}

export function resolveProtocol(input: ProtocolInput) {
  const npm =
    input.npm === "@gitlab/gitlab-ai-provider"
      ? "gitlab-ai-provider"
      : (input.npm ?? (Object.hasOwn(builtins, input.providerID) ? builtins[input.providerID] : undefined))
  const methods = npm && Object.hasOwn(supported, npm) ? supported[npm] : undefined
  const endpoints = input.endpoints
  const advertised = endpoints ? advertisedProtocols(endpoints) : []
  const explicit = input.modelProtocol ?? input.protocol
  const protocol =
    explicit ??
    input.authProtocol ??
    input.catalogProtocol ??
    advertised[0] ??
    (input.providerID === "google-ai-plan" ? "google-interactions" : undefined) ??
    (npm === "gitlab-ai-provider" && input.modelID && isWorkflowModel(input.modelID)
      ? "gitlab-workflow"
      : methods?.[0]) ??
    "openai-chat"
  if (input.authProtocol && protocol !== input.authProtocol) {
    throw new ProviderProtocolError(
      "PROVIDER_PROTOCOL_AUTH_CONFLICT",
      `${input.providerID} requires ${input.authProtocol}`,
    )
  }
  if (
    !LanguageProtocol.safeParse(protocol).success ||
    (endpoints && !advertised.includes(protocol)) ||
    (npm && !(methods ?? ["openai-chat"]).includes(protocol))
  ) {
    throw new ProviderProtocolError("PROVIDER_PROTOCOL_UNSUPPORTED", `${input.providerID} cannot use ${protocol}`)
  }
  return {
    protocol,
    npm: !npm || (npm === "@ai-sdk/openai-compatible" && protocol !== "openai-chat") ? sdkByProtocol[protocol] : npm,
  }
}

export function isResponses(protocol: LanguageProtocol) {
  return protocol === "openai-responses" || protocol === "open-responses"
}

export function supportsOpenAICompatibleMultiPartToolImages(
  model: Pick<ProviderModel, "providerID" | "api"> & Partial<Pick<ProviderModel, "options">>,
  resolvedBaseURL?: unknown,
): boolean {
  if (model.api.protocol !== "openai-chat" || model.api.npm !== "@ai-sdk/openai-compatible") return false
  const configured = model.options?.supportsMultiPartToolContent
  if (typeof configured === "boolean") return configured
  const raw = resolvedBaseURL ?? model.api.url
  if (model.providerID !== "deepseek" || typeof raw !== "string" || !URL.canParse(raw)) return false
  const url = new URL(raw)
  return ["https:", "http:"].includes(url.protocol) && url.hostname === "api.deepseek.com"
}

function imageTransport(model: ProviderModel): ResolvedProtocolCapabilities["toolResults"]["imageTransport"] {
  switch (model.api.protocol) {
    case "openai-responses":
    case "open-responses":
      return "openai-responses"
    case "anthropic-messages":
      return "anthropic-content"
    case "google-gemini":
      return "gemini-function-response"
    case "google-interactions":
      return "gemini-inline-media"
    case "bedrock-converse":
      return "bedrock-content"
    case "openai-chat":
      if (supportsOpenAICompatibleMultiPartToolImages(model)) return "chat-multipart"
      if (["@ai-sdk/gateway", "@openrouter/ai-sdk-provider"].includes(model.api.npm)) return "native"
      return "reference-only"
    case "gitlab-agentic":
    case "gitlab-workflow":
      return "reference-only"
  }
}

// The SDK exposes general tool use and vision, but not the Responses model
// catalog's Computer use column. Only include verified model IDs and snapshots.
const computerModels = new Set([
  "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-pro", "gpt-5.5", "gpt-5.6-terra",
  "gpt-6-astra", "gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.3-astra",
])

export function supportsExplicitPromptCaching(model: ProviderModel): boolean {
  if (model.api.protocol === "anthropic-messages") return true
  const lowerID = model.api.id.toLowerCase()
  if (model.api.protocol === "bedrock-converse") {
    // AWS Bedrock explicit cachePoint support covers Claude 3.5/3.7/4+ and Nova Pro/Lite/Micro/2-Lite.
    return /(?:claude-(?:3-[57]|3\.5|3\.7|[4-9]|(?:sonnet|opus|haiku)-[4-9])|nova-(?:pro|lite|micro|2-lite)\b)/.test(lowerID)
  }
  if (model.api.npm === "@openrouter/ai-sdk-provider" || model.providerID === "openrouter") {
    return /anthropic|claude/.test(lowerID)
  }
  return false
}

export function protocolCapabilities(model: ProviderModel): ResolvedProtocolCapabilities {
  const { protocol, npm, id } = model.api
  const responses = isResponses(protocol)
  const chat = protocol === "openai-chat"
  const anthropic = protocol === "anthropic-messages"
  const google = protocol === "google-gemini" || protocol === "google-interactions"
  const compatible = npm === "@ai-sdk/openai-compatible"
  const openai = npm === "@ai-sdk/openai" || npm === "@ai-sdk/azure"
  const interleaved = model.capabilities?.interleaved ?? false
  const reasoning = model.capabilities?.reasoning ?? false
  const claude =
    reasoning && (anthropic || protocol === "bedrock-converse" || npm === "@ai-sdk/gateway")
      ? anthropicModelCapabilities(
          id.replace(/^(?:anthropic\/|(?:[a-z]+\.)?anthropic\.)/, "").replace(/-4\.(\d+)/, "-4-$1"),
        )?.endpoints.messages?.capabilities.reasoning
      : undefined
  const adaptive = reasoning && Boolean(model.options?.adaptiveThinking ?? claude?.adaptive)
  const native = !reasoning
    ? undefined
    : openai
      ? openaiModelCapabilities(id)?.endpoints[chat ? "chat" : "responses"]?.capabilities.reasoning
      : npm === "@ai-sdk/xai"
        ? xaiModelCapabilities(id)?.endpoints.responses?.capabilities.reasoning
        : google
          ? googleModelCapabilities(id)?.endpoints.generateContent?.capabilities.reasoning
          : claude
  const supportedEfforts = native === undefined && reasoning && openai && !/-chat/i.test(id)
    ? /^gpt-5\.\d+-codex/i.test(id) ? ["low", "medium", "high", "xhigh"] : ["low", "medium", "high"]
    : native?.efforts ?? []
  const reasoningContent =
    compatible &&
    (interleaved ||
      (reasoning &&
        (model.providerID === "deepseek" || model.providerID.startsWith("moonshotai") || id.startsWith("qwen3"))))
  const field = typeof interleaved === "object" ? interleaved.field : reasoningContent ? "reasoning_content" : undefined
  return {
    toolResults: {
      imageTransport: imageTransport(model),
      fileTransport: responses && openai ? "openai-responses" : "reference-only",
    },
    tools: {
      strictSchema:
        model.options?.strictSchema ??
        (openai ||
          (chat &&
            compatible &&
            /(^|[\/\s])(?:chatgpt-[\w.-]+|gpt-[\w.-]+|o\d(?:[-.\s]|$))/.test(`${model.id} ${id}`.toLowerCase()))),
      nativeComputer: protocol === "openai-responses" && npm === "@ai-sdk/openai" && model.providerID === "openai" &&
        model.capabilities?.toolcall === true && model.capabilities?.input?.image === true &&
        computerModels.has(id.replace(/-\d{4}-\d{2}-\d{2}$/, "")),
      streamingInput: anthropic && model.providerID !== "github-copilot",
    },
    reasoning: {
      adaptive,
      supportedEfforts,
      representation:
        chat && field
          ? field === "reasoning_details"
            ? "reasoning-details"
            : "reasoning-content"
          : !reasoning
            ? "none"
            : responses
              ? "encrypted"
              : google
                ? "thought-signature"
                : "native",
    },
    usage: { includeStreamUsage: chat && model.options?.includeUsage !== false },
    // Anthropic excludes Claude 4.5, 4.6, and 4.7 from mid-conversation system
    // messages (`mid-conversation-system-2026-04-07`); keep Anthropic system
    // blocks leading so applyCaching anchors 1h/5m cache_control breakpoints.
    supportsTrailingSystemMessage: openai,
    supportsPromptCacheKey: openai || model.providerID.startsWith("opencorvus"),
  }
}
