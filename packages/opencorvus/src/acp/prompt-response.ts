import { RequestError, type PromptResponse, type StopReason } from "@agentclientprotocol/sdk"
import type { SessionMessageResponse } from "@opencorvus-ai/sdk"
import { buildHardErrorFromFinalMessage } from "@/runtime/run-error"
import { isSettledReplyToUserMessage } from "@/session/completed-reply"
import { Message } from "@/session/message"
import { mapAcpInvalidParamsError } from "./session"

export type CancellationDisposition = "cancelled" | "pending" | "already_settled"

export function cancellationDisposition(accepted: boolean, settled: boolean): CancellationDisposition {
  return accepted ? "cancelled" : settled ? "already_settled" : "pending"
}

export function acpCompactionResponse(input: {
  sessionID: string
  response: { data?: boolean; error?: unknown; response?: { status?: number } }
  cancellation?: CancellationDisposition
}): PromptResponse {
  if (input.cancellation === "cancelled" && input.response.data !== true) {
    return { stopReason: "cancelled", _meta: {} }
  }
  if (input.response.error !== undefined) {
    const mappedInvalid = mapAcpInvalidParamsError(
      input.response.error,
      { sessionID: input.sessionID, error: input.response.error },
      input.response.response?.status,
    )
    if (mappedInvalid) throw mappedInvalid
    throw RequestError.internalError(
      { sessionID: input.sessionID, error: input.response.error },
      "OpenCorvus session compaction request failed",
    )
  }
  if (input.response.data !== true) {
    throw RequestError.internalError({ sessionID: input.sessionID }, "OpenCorvus session compaction did not complete")
  }
  return { stopReason: "end_turn", _meta: {} }
}

export function acpPromptResponse(input: {
  sessionID: string
  inputMessageID: string
  response: { data?: SessionMessageResponse; error?: unknown; response?: { status?: number } }
}): PromptResponse {
  const identity = { sessionID: input.sessionID, inputMessageID: input.inputMessageID }
  if (input.response.error !== undefined) {
    const mappedInvalid = mapAcpInvalidParamsError(
      input.response.error,
      { ...identity, error: input.response.error },
      input.response.response?.status,
    )
    if (mappedInvalid) throw mappedInvalid
    throw RequestError.internalError({ ...identity, error: input.response.error }, "OpenCorvus prompt request failed")
  }
  const parsed = Message.WithParts.safeParse(input.response.data)
  const reply = parsed.success ? parsed.data : undefined
  if (!reply || reply.info.sessionID !== input.sessionID || !isSettledReplyToUserMessage(reply, input.inputMessageID)) {
    throw RequestError.internalError(identity, "OpenCorvus returned no settled assistant reply for this input")
  }
  const msg = reply.info
  const diagnostic = { ...identity, finalMessageID: msg.id, error: msg.error }
  let stopReason: StopReason
  if (msg.error && Message.AbortedError.isInstance(msg.error)) {
    stopReason = "cancelled"
  } else if (msg.error ? Message.OutputLengthError.isInstance(msg.error) : msg.finish === "length") {
    stopReason = "max_tokens"
  } else if (!msg.error && msg.finish === "content-filter") {
    stopReason = "refusal"
  } else {
    // Preserve hard failures even if the stream also reported a stop reason.
    const hardError = buildHardErrorFromFinalMessage({ kind: "assistant", agentName: msg.agent, finalMessage: reply })
    if (hardError) throw RequestError.internalError(diagnostic, hardError.message)
    stopReason = "end_turn"
  }
  return {
    stopReason,
    usage: {
      totalTokens: msg.tokens.total,
      inputTokens: msg.tokens.input,
      outputTokens: msg.tokens.output,
      thoughtTokens: msg.tokens.reasoning || undefined,
      cachedReadTokens: msg.tokens.cache.read || undefined,
      cachedWriteTokens: msg.tokens.cache.write || undefined,
    },
    _meta: {},
  }
}
