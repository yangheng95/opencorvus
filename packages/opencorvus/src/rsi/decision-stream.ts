import { isStepCount } from "ai"
import {
  activityFailureCause,
  chunkHeartbeatKind,
  chunkRequiresReplayProtection,
  NonReplayableLLMActivityPolicy,
  withLLMActivity,
  type CollectLLMTextInput,
} from "@/llm/activity"
import { RsiDomainError } from "./types"

export async function collectDecisionStream(
  input: Pick<CollectLLMTextInput, "context" | "external"> & {
    maxSteps: number
    start: (
      run: Parameters<CollectLLMTextInput["start"]>[0],
      stopWhen: ReturnType<typeof isStepCount>,
    ) => ReturnType<CollectLLMTextInput["start"]>
  },
) {
  try {
    return await withLLMActivity(
      input.context,
      NonReplayableLLMActivityPolicy,
      input.external,
      async (run) => {
        const stream = await input.start(run, isStepCount(input.maxSteps))
        let text = ""
        let finish: string | undefined
        let steps = 0
        for await (const chunk of stream.stream) {
          run.bump("first-byte")
          run.signal.throwIfAborted()
          if (chunk.type === "error") throw chunk.error
          if (chunk.type === "tool-error" && chunk.error instanceof RsiDomainError) throw chunk.error
          if (chunkRequiresReplayProtection(chunk)) run.markReplayUnsafe()
          const heartbeat = chunkHeartbeatKind(chunk)
          if (heartbeat) run.bump(heartbeat)
          if (chunk.type === "start-step") {
            if (++steps > input.maxSteps) throw new RsiDomainError("replay_step_limit")
            text = ""
            finish = undefined
          }
          if (chunk.type === "text-delta" && typeof chunk.text === "string") text += chunk.text
          if (chunk.type === "finish-step" && typeof chunk.finishReason === "string") finish = chunk.finishReason
        }
        if (finish === "tool-calls" && steps >= input.maxSteps) throw new RsiDomainError("replay_step_limit")
        if (!steps || finish !== "stop") throw new RsiDomainError("invalid_genome")
        return text
      },
      () => undefined,
    )
  } catch (error) {
    const cause = activityFailureCause(error)
    if (cause instanceof RsiDomainError) throw cause
    throw error
  }
}
