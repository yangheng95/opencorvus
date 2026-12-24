import { AgentLoop, collectLoopState, currentUnacceptedInputBatch, type TurnCycleAdapter, type TurnStepAdapter } from "../../src/runtime/agent-loop"
import type { Message } from "../../src/session/message"
import { ProviderTransform } from "../../src/provider/transform"
import { ContextBudget } from "../../src/session/context-budget"

/** Supplies the final request boundary for local microkernel adapter contracts.
 * Real system/parameter hooks and transport are covered by the streaming contracts. */
export function withPreparedRequest<T extends TurnStepAdapter>(adapter: T): T {
  return {
    ...adapter,
    async beforeTurn(input) {
      const prepared = await adapter.beforeTurn(input)
      return {
        ...prepared,
        async executeProviderStep(request) {
          const maxOutputTokens = ProviderTransform.maxOutputTokens(input.turnConfig.model, input.turnConfig.config)
          const send = await request.beforeRequest({
            system: request.system,
            messages: request.modelMessages,
            tools: request.tools,
            contextBudget: ContextBudget.forRequest({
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

export function preparedCycle<TResult>(
  msgs: Message.WithParts[],
  adapter: TurnStepAdapter & Pick<TurnCycleAdapter<TResult>, "afterStep">,
): TurnCycleAdapter<TResult> {
  const prepared = withPreparedRequest(adapter)
  return {
    async beforeStep() {
      const { lastUser, lastFinished, lastFinishedRequestTokens } = collectLoopState(msgs)
      return { kind: "execute", msgs, lastUser, lastFinished, lastFinishedRequestTokens,
        acceptedInputMessageIDs: currentUnacceptedInputBatch(msgs, lastUser, []) }
    },
    executeStep: (input) => AgentLoop.executeStep(input, prepared),
    afterStep: adapter.afterStep,
  }
}
