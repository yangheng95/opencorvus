import type { ProviderModel } from "@/provider/model-schema"
import { resolveProtocol } from "@/provider/protocol-resolver"

export function toolSchemaModel(id: string, providerID = "openai", npm = "@ai-sdk/openai"): ProviderModel {
  const modalities = { text: true, audio: false, video: false, image: false, pdf: false }
  return {
    id, name: id, providerID, status: "active", options: {}, headers: {}, release_date: "",
    api: { id, ...resolveProtocol({ providerID, modelID: id, npm }) },
    capabilities: {
      temperature: false, reasoning: false, interleaved: false, attachment: false, toolcall: true,
      input: { ...modalities }, output: { ...modalities },
    },
    limit: { context: 100000, output: 4096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
  }
}
