import type { LLM } from "../../src/session/llm"
import { ProviderTransform } from "../../src/provider/transform"
import { ContextBudget } from "../../src/session/context-budget"
import { Config } from "../../src/config/config"

export type LocalStream = (input: LLM.StreamInput) => Promise<LLM.StreamResult>

/** A local Tool/lifecycle substitute. Real preparation/hooks use the HTTP contracts. */
export function preparedStreamImplementation(stream: LocalStream) {
  return async (input: LLM.StreamInput): Promise<LLM.PreparedStream> => {
    const maxOutputTokens = ProviderTransform.maxOutputTokens(input.model)
    return {
      system: input.system,
      messages: input.messages,
      tools: input.tools,
      capacityTokens: ContextBudget.usable({
        config: input.config ?? Config.Info.parse({}),
        model: input.model,
        effectiveOutputTokens: maxOutputTokens,
      }),
      maxOutputTokens,
      start: () => stream(input),
    }
  }
}
