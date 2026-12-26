import type { ModelMessage } from "ai"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { configuredDefaultModelRef } from "@/agent/model"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { EffectiveConfig } from "@/config/effective"
import { collectLLMText } from "@/llm/activity"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"

export { EffectiveConfig }

/** Bind the memory helper and the selected model to the same configuration read. */
export async function memoryOrganizer(config: Awaited<ReturnType<typeof EffectiveConfig.effective>>) {
  const helper = await HelperAgentRegistry.get("memory", { config })
  const modelRef = configuredDefaultModelRef(config)
  const model = await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
  return {
    model,
    stream(input: {
      sessionID: string
      requestID: string
      prompt: string
      messages: ModelMessage[]
      abort?: AbortSignal
      usagePurpose?: import("@/usage/usage.sql").UsagePurpose
      omitSessionAttribution?: boolean
    }) {
      return collectLLMText({
        context: { sessionID: input.sessionID, provider: model.providerID, model: model.id },
        external: input.abort ?? new AbortController().signal,
        start: (run) =>
          LLM.stream({
            activity: { id: run.id, attempt: run.attempt },
            agentID: "memory",
            agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: input.prompt }),
            requestID: input.requestID,
            system: [],
            small: true,
            tools: {},
            model,
            abort: run.signal,
            sessionID: input.sessionID,
            config,
            messages: input.messages,
            toolChoice: "none",
            usagePurpose: input.usagePurpose,
            omitSessionAttribution: input.omitSessionAttribution,
          }),
      })
    },
  }
}
