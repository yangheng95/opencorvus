import type { Message } from "./message"
import type { createProcessorToolState } from "./processor-tool-state"
import { Identifier } from "@/id/id"
import type { AttemptWriteScope, AssistantMessageSnapshot } from "./processor-parts"

export function createProcessorAttempts(input: { assistantMessage: Message.Assistant }, tools: ReturnType<typeof createProcessorToolState>) {
  const { processorSession } = tools
  const attemptScopes = new Map<number, AttemptWriteScope>()
  const cloneTokens = (): Message.Assistant["tokens"] => ({
    ...input.assistantMessage.tokens,
    cache: { ...input.assistantMessage.tokens.cache },
  })
  const scopeForAttempt = (attempt: number): AttemptWriteScope => {
    let scope = attemptScopes.get(attempt)
    if (scope) return scope
    scope = {
      createdPartIDs: new Set(),
      toolCallIDs: new Set(),
      toolExecutionStarted: false,
      messageSnapshot: {
        cost: input.assistantMessage.cost,
        tokens: cloneTokens(),
        billing: input.assistantMessage.billing,
        finish: input.assistantMessage.finish,
        error: input.assistantMessage.error,
      },
    }
    attemptScopes.set(attempt, scope)
    return scope
  }
  const trackCreatedPart = (attempt: number, partID: string) => {
    scopeForAttempt(attempt).createdPartIDs.add(partID)
  }
  // Register a newly allocated identity before persistence can await a
  // subscriber. Publication may reject after its row already committed.
  const allocateAttemptPartID = (attempt: number) => {
    const id = Identifier.ascending("part")
    trackCreatedPart(attempt, id)
    return id
  }
  const trackToolCall = (attempt: number, toolCallID: string) => {
    scopeForAttempt(attempt).toolCallIDs.add(toolCallID)
  }
  const markToolExecutionStarted = (attempt: number) => {
    scopeForAttempt(attempt).toolExecutionStarted = true
  }
  const restoreAssistantMessage = async (snapshot: AssistantMessageSnapshot) => {
    input.assistantMessage.cost = snapshot.cost
    input.assistantMessage.tokens = {
      ...snapshot.tokens,
      cache: { ...snapshot.tokens.cache },
    }
    input.assistantMessage.billing = snapshot.billing
    input.assistantMessage.finish = snapshot.finish
    input.assistantMessage.error = snapshot.error
    await processorSession.updateMessage(input.assistantMessage)
  }
  return { attemptScopes, trackCreatedPart, allocateAttemptPartID, trackToolCall, markToolExecutionStarted, restoreAssistantMessage }
}
