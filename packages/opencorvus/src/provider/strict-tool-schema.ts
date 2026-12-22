import { protocolCapabilities } from "./protocol-resolver"
import type { ProviderModel } from "./model-schema"

export function requiresOpenAIStrictToolSchema(model: ProviderModel): boolean {
  return protocolCapabilities(model).tools.strictSchema
}
