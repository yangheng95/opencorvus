import type { ModelMessage } from "ai"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { configuredDefaultModelRef } from "@/agent/model"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { collectLLMText, type LLMActivityPolicy } from "@/llm/activity"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"

export { EffectiveConfig }

/** Bind the memory helper and the selected model to the same configuration read. */
export async function memoryOrganizer(projectConfig: Config.Info | undefined, scope: "global" | "project" = "project") {
  const globalScope = scope === "global"
  const config = globalScope ? await Config.getGlobal() : projectConfig
  if (!config) throw new Error("Project memory organization requires its effective configuration")
  const helper = await HelperAgentRegistry.get("memory", { config })
  const modelRef = configuredDefaultModelRef(config)
  const model = globalScope
    ? await Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config)
    : await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
  return {
    config,
    model,
    stream(input: {
      sessionID: string
      requestID: string
      prompt: string
      messages: ModelMessage[]
      abort?: AbortSignal
      policy?: LLMActivityPolicy
      usagePurpose?: import("@/usage/usage.sql").UsagePurpose
      omitSessionAttribution?: boolean
    }) {
      return collectLLMText({
        policy: input.policy,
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
            globalScope,
            messages: input.messages,
            toolChoice: "none",
            usagePurpose: input.usagePurpose,
            omitSessionAttribution: input.omitSessionAttribution,
          }),
      })
    },
  }
}
