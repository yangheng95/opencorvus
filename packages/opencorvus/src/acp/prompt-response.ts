import { RequestError, type PromptResponse, type StopReason } from "@agentclientprotocol/sdk"
import type { SessionMessageResponse } from "@opencorvus-ai/sdk"
import { buildHardErrorFromFinalMessage } from "@/runtime/run-error"
import { isSettledReplyToUserMessage } from "@/session/completed-reply"
import { summarizeSettledTurnUsage } from "@/session/turn-usage"
import { Message } from "@/session/message"
import { mapAcpInvalidParamsError } from "./session"

export type CancellationDisposition = "cancelled" | "pending" | "already_settled"

export type CancellationOutcome = {
  disposition: CancellationDisposition
  error?: unknown
  status?: number
}

export function cancellationDisposition(accepted: boolean, settled: boolean): CancellationDisposition {
  return accepted ? "cancelled" : settled ? "already_settled" : "pending"
}

function normalizeCancellation(
  cancellation: CancellationDisposition | CancellationOutcome | undefined,
): CancellationOutcome | undefined {
  if (!cancellation) return undefined
  return typeof cancellation === "string" ? { disposition: cancellation } : cancellation
}

export function acpCompactionResponse(input: {
  sessionID: string
  response: { data?: boolean; error?: unknown; response?: { status?: number } }
  cancellation?: CancellationDisposition | CancellationOutcome
}): PromptResponse {
  const cancellation = normalizeCancellation(input.cancellation)
  if (cancellation?.disposition === "cancelled" && input.response.data !== true) {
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
      {
        sessionID: input.sessionID,
        error: input.response.error,
        ...(cancellation?.error !== undefined ? { cancellationError: cancellation.error } : {}),
        ...(cancellation?.status !== undefined ? { abortStatus: cancellation.status } : {}),
      },
      "OpenCorvus session compaction request failed",
    )
  }
  if (input.response.data !== true) {
    throw RequestError.internalError(
      {
        sessionID: input.sessionID,
        ...(cancellation?.error !== undefined ? { cancellationError: cancellation.error } : {}),
        ...(cancellation?.status !== undefined ? { abortStatus: cancellation.status } : {}),
      },
      "OpenCorvus session compaction did not complete",
    )
  }
  return { stopReason: "end_turn", _meta: {} }
}

function settledAbortedReplyForInput(
  sessionID: string,
  inputMessageID: string,
  messages: readonly SessionMessageResponse[] | undefined,
): Message.WithParts | undefined {
  if (!messages?.length) return undefined
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const parsed = Message.WithParts.safeParse(messages[i])
    if (!parsed.success) continue
    const candidate = parsed.data
    if (
      candidate.info.sessionID === sessionID &&
      isSettledReplyToUserMessage(candidate, inputMessageID) &&
      candidate.info.role === "assistant" &&
      candidate.info.error &&
      Message.AbortedError.isInstance(candidate.info.error)
    ) {
      return candidate
    }
  }
  return undefined
}

function settledFailedReplyForInput(
  sessionID: string,
  inputMessageID: string,
  messages: readonly SessionMessageResponse[] | undefined,
  error: unknown,
): Message.WithParts | undefined {
  if (!messages?.length) return undefined
  const errorName =
    error && typeof error === "object" && "name" in error && typeof (error as { name?: unknown }).name === "string"
      ? (error as { name: string }).name
      : undefined
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const parsed = Message.WithParts.safeParse(messages[i])
    if (!parsed.success) continue
    const candidate = parsed.data
    if (
      candidate.info.sessionID === sessionID &&
      isSettledReplyToUserMessage(candidate, inputMessageID) &&
      candidate.info.role === "assistant" &&
      candidate.info.error &&
      (errorName === undefined || candidate.info.error.name === errorName)
    ) {
      return candidate
    }
  }
  return undefined
}

export function acpPromptResponse(input: {
  sessionID: string
  inputMessageID: string
  response: { data?: SessionMessageResponse; error?: unknown; response?: { status?: number } }
  messages?: readonly SessionMessageResponse[]
  cancellation?: CancellationDisposition | CancellationOutcome
}): PromptResponse {
  const cancellation = normalizeCancellation(input.cancellation)
  const identity = { sessionID: input.sessionID, inputMessageID: input.inputMessageID }
  let reply: Message.WithParts | undefined
  if (input.response.error !== undefined) {
    // Even if the prompt or abort HTTP call errored (e.g. cancellation wait timeout
    // or HTTP 502 upstream API failure), consult the canonical settled reply for
    // this exact input before failing so finalMessageID and persisted error stay linked.
    const abortedReply = cancellation
      ? settledAbortedReplyForInput(input.sessionID, input.inputMessageID, input.messages)
      : undefined
    if (abortedReply) {
      reply = abortedReply
    } else {
      const mappedInvalid = mapAcpInvalidParamsError(
        input.response.error,
        { ...identity, error: input.response.error },
        input.response.response?.status,
      )
      if (mappedInvalid) throw mappedInvalid
      const failedReply = settledFailedReplyForInput(
        input.sessionID,
        input.inputMessageID,
        input.messages,
        input.response.error,
      )
      if (failedReply) {
        reply = failedReply
      } else {
        throw RequestError.internalError(
          {
            ...identity,
            error: input.response.error,
            ...(cancellation?.error !== undefined ? { cancellationError: cancellation.error } : {}),
            ...(cancellation?.status !== undefined ? { abortStatus: cancellation.status } : {}),
          },
          "OpenCorvus prompt request failed",
        )
      }
    }
  } else {
    const parsed = Message.WithParts.safeParse(input.response.data)
    reply = parsed.success ? parsed.data : undefined
    if (!reply || reply.info.sessionID !== input.sessionID || !isSettledReplyToUserMessage(reply, input.inputMessageID)) {
      const abortedReply = cancellation
        ? settledAbortedReplyForInput(input.sessionID, input.inputMessageID, input.messages)
        : undefined
      if (abortedReply) {
        reply = abortedReply
      } else {
        throw RequestError.internalError(
          {
            ...identity,
            ...(cancellation?.error !== undefined ? { cancellationError: cancellation.error } : {}),
            ...(cancellation?.status !== undefined ? { abortStatus: cancellation.status } : {}),
          },
          "OpenCorvus returned no settled assistant reply for this input",
        )
      }
    }
  }
  const msg = reply.info
  if (msg.role !== "assistant") {
    throw RequestError.internalError(identity, "OpenCorvus returned no settled assistant reply for this input")
  }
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
  const summary = summarizeSettledTurnUsage(input.messages ?? [reply], input.inputMessageID, msg)
  return {
    stopReason,
    usage: {
      totalTokens: summary.tokens.total,
      inputTokens: summary.tokens.input,
      outputTokens: summary.tokens.output,
      thoughtTokens: summary.tokens.reasoning || undefined,
      cachedReadTokens: summary.tokens.cacheRead || undefined,
      cachedWriteTokens: summary.tokens.cacheWrite || undefined,
    },
    _meta: {},
  }
}
