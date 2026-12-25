import z from "zod"

export const LanguageProtocol = z.enum([
  "openai-responses",
  "open-responses",
  "openai-chat",
  "anthropic-messages",
  "google-gemini",
  "google-interactions",
  "bedrock-converse",
  "gitlab-agentic",
  "gitlab-workflow",
])
export type LanguageProtocol = z.infer<typeof LanguageProtocol>

export const DEFAULT_HEADER_TIMEOUT_MS = 300_000
const phaseTimeout = z.union([z.number().int().nonnegative(), z.literal(false)]).optional()
export const ProviderTransportOptions = z.object({
  timeout: z.union([z.number().int().min(DEFAULT_HEADER_TIMEOUT_MS), z.literal(false)]).optional(),
  headerTimeout: phaseTimeout,
  chunkTimeout: phaseTimeout,
  encoding: z.enum(["none", "gzip", "zstd"]).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.record(z.string(), z.unknown()).optional(),
})
export type ProviderTransportOptions = z.infer<typeof ProviderTransportOptions>

export type ResolvedProtocolCapabilities = {
  toolResults: {
    imageTransport:
      | "openai-responses"
      | "chat-multipart"
      | "anthropic-content"
      | "gemini-function-response"
      | "gemini-inline-media"
      | "bedrock-content"
      | "native"
      | "reference-only"
    fileTransport: "openai-responses" | "reference-only"
  }
  tools: {
    strictSchema: boolean
    /** Responses computer_call with ordered actions, distinct from computer-use-preview. */
    nativeComputer: boolean
    streamingInput: boolean
  }
  reasoning: {
    representation: "native" | "reasoning-content" | "reasoning-details" | "encrypted" | "thought-signature" | "none"
    adaptive: boolean
    supportedEfforts: readonly string[]
  }
  usage: { includeStreamUsage: boolean }
  supportsTrailingSystemMessage: boolean
  supportsPromptCacheKey: boolean
}

export function transportTimeouts(
  providerID: string,
  options: ProviderTransportOptions = {},
  protocol?: LanguageProtocol,
) {
  const ultra = providerID === "google-ai-plan"
  const slow =
    providerID === "deepseek" ||
    providerID === "google" ||
    providerID === "google-vertex" ||
    protocol === "google-gemini" ||
    protocol === "google-interactions"
  const legacy = options.timeout
  const duration = (phase: number | false | undefined, defaultMs: number) => {
    const value =
      phase ?? (typeof legacy === "number" ? Math.max(DEFAULT_HEADER_TIMEOUT_MS, legacy) : legacy) ?? defaultMs
    if (value === false) return 0
    return providerID === "alibaba-coding-plan-cn" ? Math.min(60_000, value) : value
  }
  return {
    headerMs: duration(options.headerTimeout, ultra ? 3_600_000 : slow ? 600_000 : DEFAULT_HEADER_TIMEOUT_MS),
    chunkMs: duration(options.chunkTimeout, ultra ? 3_600_000 : 900_000),
  }
}
