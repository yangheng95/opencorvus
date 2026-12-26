import { thinkingBudget, reasoningBudgetCeiling } from "./transform-options"
import { isResponses, protocolCapabilities } from "./protocol-resolver"
import type { ProviderModel } from "./model-schema"
import { GLM_EVALUATION_TEMPERATURE, THINKING_MODEL_TOP_P } from "./sampling"

export function temperature(model: ProviderModel) {
  if (model.transform?.sampling && "temperature" in model.transform.sampling) {
    return model.transform.sampling.temperature
  }
  const id = model.id.toLowerCase()
  if (id.includes("qwen")) return 0.55
  if (id.includes("claude")) return undefined
  if (id.includes("gemini")) return 1.0
  if (id.includes("glm-4.6")) return GLM_EVALUATION_TEMPERATURE
  if (id.includes("glm-4.7")) return GLM_EVALUATION_TEMPERATURE
  if (id.includes("minimax-m2")) return 1.0
  if (id.includes("kimi-k2")) {
    // kimi-k2-thinking & kimi-k2.5 && kimi-k2p5 && kimi-k2-5
    if (["thinking", "k2.", "k2p", "k2-5"].some((s) => id.includes(s))) {
      return 1.0
    }
    return 0.6
  }
  return undefined
}

export function topP(model: ProviderModel) {
  if (model.transform?.sampling && "topP" in model.transform.sampling) {
    return model.transform.sampling.topP
  }
  const id = model.id.toLowerCase()
  if (id.includes("qwen")) return 1
  if (["minimax-m2", "gemini", "kimi-k2.5", "kimi-k2p5", "kimi-k2-5"].some((s) => id.includes(s))) {
    return THINKING_MODEL_TOP_P
  }
  return undefined
}

export function topK(model: ProviderModel) {
  if (model.transform?.sampling && "topK" in model.transform.sampling) {
    return model.transform.sampling.topK
  }
  const id = model.id.toLowerCase()
  if (id.includes("minimax-m2")) {
    if (["m2.", "m25", "m21"].some((s) => id.includes(s))) return 40
    return 20
  }
  if (id.includes("gemini")) return 64
  return undefined
}

const WIDELY_SUPPORTED_EFFORTS = ["low", "medium", "high"]
const OPENAI_EFFORTS = ["none", "minimal", ...WIDELY_SUPPORTED_EFFORTS, "xhigh"]

export function variants(model: ProviderModel): Record<string, Record<string, unknown>> {
  if (!model.capabilities.reasoning) return {}

  const id = model.api.id.toLowerCase()
  const { adaptive: isAnthropicAdaptive, supportedEfforts } = protocolCapabilities(model).reasoning
  const protocol = model.api.protocol
  if (model.api.npm === "@ai-sdk/xai") {
    return Object.fromEntries(supportedEfforts.map((reasoningEffort) => [reasoningEffort, { reasoningEffort }]))
  }
  if (protocol === "google-interactions") {
    return Object.fromEntries(
      ["low", "medium", "high"].map((thinkingLevel) => [thinkingLevel, { thinkingLevel, thinkingSummaries: "auto" }]),
    )
  }
  if (protocol === "openai-chat" && model.api.npm === "@ai-sdk/openai-compatible") {
    if (model.providerID === "deepseek" || model.providerID.startsWith("moonshotai")) {
      return { none: { thinking: { type: "disabled" } }, high: { thinking: { type: "enabled" } } }
    }
    if (["zai", "zhipuai"].includes(model.providerID)) {
      return { none: { thinking: { type: "disabled" } }, high: { thinking: { type: "enabled", clear_thinking: false } } }
    }
    if ((id.startsWith("qwen3") || model.api.url?.includes("dashscope")) && !id.includes("kimi-k2-thinking")) {
      return { none: { enable_thinking: false }, high: { enable_thinking: true } }
    }
  }
  if (["@ai-sdk/openai", "@ai-sdk/azure"].includes(model.api.npm)) {
    return Object.fromEntries(
      supportedEfforts.map((reasoningEffort) => [
        reasoningEffort,
        {
          reasoningEffort,
          ...(isResponses(protocol) && reasoningEffort !== "none"
            ? { reasoningSummary: "auto", include: ["reasoning.encrypted_content"] }
            : {}),
        },
      ]),
    )
  }
  const adaptiveEfforts = supportedEfforts.length ? supportedEfforts : ["low", "medium", "high", "max"]
  if (
    id.includes("deepseek") ||
    id.includes("minimax") ||
    id.includes("glm") ||
    id.includes("mistral") ||
    id.includes("kimi") ||
    // models.dev currently ships the Kimi K2.5 release as "k2p5" (the
    // dot is escaped because the registry uses dots as path separators).
    // Match both forms so the family detection works regardless of which
    // ID the upstream catalog returns this week.
    id.includes("k2p5")
  )
    return {}

  // see: https://docs.x.ai/docs/guides/reasoning#control-how-hard-the-model-thinks
  if (id.includes("grok") && id.includes("grok-3-mini")) {
    if (model.api.npm === "@openrouter/ai-sdk-provider") {
      return {
        low: { reasoning: { effort: "low" } },
        high: { reasoning: { effort: "high" } },
      }
    }
    return {
      low: { reasoningEffort: "low" },
      high: { reasoningEffort: "high" },
    }
  }
  if (id.includes("grok")) return {}

  switch (model.api.npm) {
    case "@openrouter/ai-sdk-provider":
      if (!model.id.includes("gpt") && !model.id.includes("gemini-3") && !model.id.includes("claude")) return {}
      return Object.fromEntries(OPENAI_EFFORTS.map((effort) => [effort, { reasoning: { effort } }]))

    case "@ai-sdk/gateway":
      if (model.id.includes("anthropic")) {
        if (isAnthropicAdaptive) {
          return Object.fromEntries(
            adaptiveEfforts.map((effort) => [
              effort,
              {
                thinking: {
                  type: "adaptive",
                },
                effort,
              },
            ]),
          )
        }
        return {
          high: {
            thinking: {
              type: "enabled",
              budgetTokens: 16000,
            },
          },
          max: {
            thinking: {
              type: "enabled",
              budgetTokens: 31999,
            },
          },
        }
      }
      if (model.id.includes("google")) {
        if (id.includes("2.5")) {
          return {
            high: {
              thinkingConfig: {
                includeThoughts: true,
                thinkingBudget: 16000,
              },
            },
            max: {
              thinkingConfig: {
                includeThoughts: true,
                thinkingBudget: 24576,
              },
            },
          }
        }
        return Object.fromEntries(
          ["low", "high"].map((effort) => [
            effort,
            {
              includeThoughts: true,
              thinkingLevel: effort,
            },
          ]),
        )
      }
      return Object.fromEntries(OPENAI_EFFORTS.map((effort) => [effort, { reasoningEffort: effort }]))

    case "@ai-sdk/cerebras":
    // https://v5.ai-sdk.dev/providers/ai-sdk-providers/cerebras
    case "@ai-sdk/togetherai":
    // https://v5.ai-sdk.dev/providers/ai-sdk-providers/togetherai
    case "@ai-sdk/deepinfra":
    // https://v5.ai-sdk.dev/providers/ai-sdk-providers/deepinfra
    case "venice-ai-sdk-provider":
    // https://docs.venice.ai/overview/guides/reasoning-models#reasoning-effort
    case "@ai-sdk/openai-compatible":
      return Object.fromEntries(WIDELY_SUPPORTED_EFFORTS.map((effort) => [effort, { reasoningEffort: effort }]))

    case "@ai-sdk/anthropic":
    // https://v5.ai-sdk.dev/providers/ai-sdk-providers/anthropic
    case "@ai-sdk/google-vertex/anthropic":
      // https://v5.ai-sdk.dev/providers/ai-sdk-providers/google-vertex#anthropic-provider

      if (isAnthropicAdaptive) {
        return Object.fromEntries(
          adaptiveEfforts.map((effort) => [
            effort,
            {
              thinking: {
                type: "adaptive",
              },
              effort,
            },
          ]),
        )
      }

      if (reasoningBudgetCeiling(model) < 1024) return {}
      return {
        high: {
          thinking: {
            type: "enabled",
            budgetTokens: thinkingBudget(model, "high"),
          },
        },
        max: {
          thinking: {
            type: "enabled",
            budgetTokens: thinkingBudget(model, "max"),
          },
        },
      }

    case "@ai-sdk/amazon-bedrock":
      // https://v5.ai-sdk.dev/providers/ai-sdk-providers/amazon-bedrock
      if (isAnthropicAdaptive) {
        return Object.fromEntries(
          adaptiveEfforts.map((effort) => [
            effort,
            {
              reasoningConfig: {
                type: "adaptive",
                maxReasoningEffort: effort,
              },
            },
          ]),
        )
      }
      // For Anthropic models on Bedrock, use reasoningConfig with budgetTokens
      // bounded against the model's declared output limit (matching direct Anthropic).
      if (model.api.id.includes("anthropic")) {
        if (reasoningBudgetCeiling(model) < 1024) return {}
        return {
          high: {
            reasoningConfig: {
              type: "enabled",
              budgetTokens: thinkingBudget(model, "high"),
            },
          },
          max: {
            reasoningConfig: {
              type: "enabled",
              budgetTokens: thinkingBudget(model, "max"),
            },
          },
        }
      }

      // For Amazon Nova models, use reasoningConfig with maxReasoningEffort
      return Object.fromEntries(
        WIDELY_SUPPORTED_EFFORTS.map((effort) => [
          effort,
          {
            reasoningConfig: {
              type: "enabled",
              maxReasoningEffort: effort,
            },
          },
        ]),
      )

    case "@ai-sdk/google-vertex":
    // https://v5.ai-sdk.dev/providers/ai-sdk-providers/google-vertex
    case "@ai-sdk/google":
      // https://v5.ai-sdk.dev/providers/ai-sdk-providers/google-generative-ai
      if (id.includes("2.5")) {
        return {
          high: {
            thinkingConfig: {
              includeThoughts: true,
              thinkingBudget: Math.min(16_000, reasoningBudgetCeiling(model)),
            },
          },
          max: {
            thinkingConfig: {
              includeThoughts: true,
              thinkingBudget: Math.min(24_576, reasoningBudgetCeiling(model)),
            },
          },
        }
      }
      const levels = supportedEfforts.length ? supportedEfforts : ["low", "high"]
      return Object.fromEntries(
        levels.map((effort) => [
          effort,
          {
            thinkingConfig: {
              includeThoughts: true,
              thinkingLevel: effort,
            },
          },
        ]),
      )

    case "@ai-sdk/mistral":
      // https://v5.ai-sdk.dev/providers/ai-sdk-providers/mistral
      return {}

    case "@ai-sdk/cohere":
      // https://v5.ai-sdk.dev/providers/ai-sdk-providers/cohere
      return {}

    case "@ai-sdk/groq":
      // https://v5.ai-sdk.dev/providers/ai-sdk-providers/groq
      const groqEffort = ["none", ...WIDELY_SUPPORTED_EFFORTS]
      return Object.fromEntries(
        groqEffort.map((effort) => [
          effort,
          {
            reasoningEffort: effort,
          },
        ]),
      )

    case "@ai-sdk/perplexity":
      // https://v5.ai-sdk.dev/providers/ai-sdk-providers/perplexity
      return {}

    case "@mymediset/sap-ai-provider":
    case "@jerome-benoit/sap-ai-provider-v2":
      if (model.api.id.includes("anthropic")) {
        return {
          high: {
            thinking: {
              type: "enabled",
              budgetTokens: 16000,
            },
          },
          max: {
            thinking: {
              type: "enabled",
              budgetTokens: 31999,
            },
          },
        }
      }
      return Object.fromEntries(WIDELY_SUPPORTED_EFFORTS.map((effort) => [effort, { reasoningEffort: effort }]))
  }
  return {}
}
