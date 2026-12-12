import type { ProviderModel } from "./model-schema"

export function requiresSerializedOpenAIToolCalls(model: ProviderModel, activeToolCount: number): boolean {
  return activeToolCount > 0 && (model.api.npm === "@ai-sdk/openai" || model.api.npm === "@ai-sdk/azure")
}
