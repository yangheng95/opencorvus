import type { LanguageModel } from "ai"
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock"
import { createBedrockMantle } from "@ai-sdk/amazon-bedrock/mantle"
import { createAlibaba } from "@ai-sdk/alibaba"
import { createAnthropic } from "@ai-sdk/anthropic"
import { createAzure } from "@ai-sdk/azure"
import { createCerebras } from "@ai-sdk/cerebras"
import { createCohere } from "@ai-sdk/cohere"
import { createDeepInfra } from "@ai-sdk/deepinfra"
import { createGateway } from "@ai-sdk/gateway"
import { createGoogleGenerativeAI } from "@ai-sdk/google"
import { createVertex } from "@ai-sdk/google-vertex"
import { createVertexAnthropic } from "@ai-sdk/google-vertex/anthropic"
import { createGroq } from "@ai-sdk/groq"
import { createMistral } from "@ai-sdk/mistral"
import { createOpenAI } from "@ai-sdk/openai"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { createPerplexity } from "@ai-sdk/perplexity"
import { createTogetherAI } from "@ai-sdk/togetherai"
import { createVercel } from "@ai-sdk/vercel"
import { createXai } from "@ai-sdk/xai"
import { createGitLab } from "gitlab-ai-provider"
import { createOpenRouter } from "@openrouter/ai-sdk-provider"
import { createVenice } from "venice-ai-sdk-provider"

import type { LanguageModelProvider } from "./provider-declarations"
import type { LanguageProtocol } from "./protocol"
import { ProviderProtocolError } from "./protocol-resolver"

export const BUNDLED_PROVIDERS: Record<
  string,
  (
    options: Record<string, unknown> & {
      name: string
      apiKey?: string
      baseURL?: string
      headers?: Record<string, string>
    },
  ) => LanguageModelProvider
> = {
  "@ai-sdk/amazon-bedrock": createAmazonBedrock,
  "@ai-sdk/amazon-bedrock/mantle": createBedrockMantle,
  "@ai-sdk/anthropic": createAnthropic,
  "@ai-sdk/azure": createAzure,
  "@ai-sdk/google": createGoogleGenerativeAI,
  "@ai-sdk/google-vertex": createVertex,
  "@ai-sdk/google-vertex/anthropic": createVertexAnthropic,
  "@ai-sdk/openai": createOpenAI,
  "@ai-sdk/openai-compatible": (options) => {
    if (typeof options.baseURL !== "string") throw new TypeError("OpenAI-compatible provider requires baseURL")
    return createOpenAICompatible({ ...options, baseURL: options.baseURL })
  },
  "@openrouter/ai-sdk-provider": createOpenRouter,
  "@ai-sdk/xai": createXai,
  "@ai-sdk/mistral": createMistral,
  "@ai-sdk/groq": createGroq,
  "@ai-sdk/deepinfra": createDeepInfra,
  "@ai-sdk/cerebras": createCerebras,
  "@ai-sdk/cohere": createCohere,
  "@ai-sdk/gateway": createGateway,
  "@ai-sdk/togetherai": createTogetherAI,
  "@ai-sdk/perplexity": createPerplexity,
  "@ai-sdk/vercel": createVercel,
  "@ai-sdk/alibaba": createAlibaba,
  "gitlab-ai-provider": createGitLab,
  "venice-ai-sdk-provider": createVenice,
}

/** Route once, before the request. A missing SDK method is a configuration error. */
export function createProtocolModel(
  sdk: LanguageModelProvider,
  protocol: LanguageProtocol,
  modelID: string,
  npm: string,
): LanguageModel {
  const method = (() => {
    switch (protocol) {
      case "open-responses":
      case "openai-responses":
        return "responses"
      case "openai-chat":
        if (npm === "@ai-sdk/openai-compatible") return "chatModel"
        if (["@ai-sdk/openai", "@ai-sdk/azure", "@ai-sdk/amazon-bedrock/mantle"].includes(npm)) return "chat"
        return "languageModel"
      case "anthropic-messages":
        return "messages"
      case "google-interactions":
        return "interactions"
      case "gitlab-agentic":
        return "agenticChat"
      case "gitlab-workflow":
        return "workflowChat"
      case "google-gemini":
      case "bedrock-converse":
        return "languageModel"
    }
  })()
  const factory = (sdk as Partial<Record<typeof method, (id: string) => LanguageModel>>)[method]
  if (typeof factory !== "function")
    throw new ProviderProtocolError("PROVIDER_PROTOCOL_UNSUPPORTED", `${npm} requires ${method}`)
  return factory.call(sdk, modelID)
}
