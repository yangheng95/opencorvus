import type { TurnCycleHooks, TurnStepAdapter } from "../../src/runtime/agent-loop"
import { ProviderTransform } from "../../src/provider/transform"
import { ContextBudget } from "../../src/session/context-budget"

/** Supplies the final request boundary for local microkernel adapter contracts.
 * Real system/parameter hooks and transport are covered by the streaming contracts. */
export function withPreparedRequest<T extends TurnStepAdapter & TurnCycleHooks<any>>(adapter: T): T {
  return {
    ...adapter,
    async beforeTurn(input) {
      const prepared = await adapter.beforeTurn(input)
      return {
        ...prepared,
        async executeProviderStep(request) {
          const maxOutputTokens = ProviderTransform.maxOutputTokens(input.turnConfig.model)
          const send = await request.beforeRequest({
            system: request.system,
            messages: request.modelMessages,
            tools: request.tools,
            capacityTokens: ContextBudget.usable({
              config: input.turnConfig.config,
              model: input.turnConfig.model,
              effectiveOutputTokens: maxOutputTokens,
            }),
            maxOutputTokens,
          })
          return send ? prepared.executeProviderStep(request) : { disposition: "deferred" as const }
        },
      }
    },
  }
}
