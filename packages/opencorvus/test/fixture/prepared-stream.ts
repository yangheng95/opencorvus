import type { LLM } from "../../src/session/llm"
import type { SessionProcessor } from "../../src/session/processor"
import { ProviderTransform } from "../../src/provider/transform"
import { ContextBudget } from "../../src/session/context-budget"
import { Config } from "../../src/config/config"

export type LocalStream = (input: LLM.StreamInput) => Promise<LLM.StreamResult>

function localPreparedRequest(input: LLM.StreamInput): LLM.PreparedRequest {
  const maxOutputTokens = ProviderTransform.maxOutputTokens(input.model, input.config)
  return {
    system: input.system,
    messages: input.messages,
    tools: input.tools,
    contextBudget: ContextBudget.forRequest({
      config: input.config ?? Config.Info.parse({}),
      model: input.model,
      effectiveOutputTokens: maxOutputTokens,
    }),
    maxOutputTokens,
  }
}

/** A local Tool/lifecycle substitute. Real preparation/hooks use the HTTP contracts. */
export function preparedStreamImplementation(stream: LocalStream) {
  return async (input: LLM.StreamInput): Promise<LLM.PreparedStream> => ({
    ...localPreparedRequest(input),
    start: () => stream(input),
  })
}

type ProcessorStep = ReturnType<typeof SessionProcessor.create>["process"]

/** Keeps hand-written Processor effects behind the same request decision as the production Processor. */
export function withPreparedProcessorStep(run: (input: LLM.StreamInput) => ReturnType<ProcessorStep>): ProcessorStep {
  return async (input, options) => {
    if (options && !(await options.beforeRequest(localPreparedRequest(input)))) return "deferred"
    input.abort.throwIfAborted()
    await options?.admit?.()
    return run(input)
  }
}
