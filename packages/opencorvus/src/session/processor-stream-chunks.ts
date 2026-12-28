import { parsePartialJson } from "ai"
import type { createStepTimingTracker } from "@opencorvus-ai/util/token-throughput"
import { Identifier } from "@/id/id"
import { reasoningDeltaHasSemanticContent, type LLMActivityRun } from "@/llm/activity"
import { Plugin } from "@/plugin"
import type { createLLMStreamObservation } from "@/util/llm-stream-observation"
import { Session } from "."
import type { LLM } from "./llm"
import { Message } from "./message"
import type { StreamContext } from "./processor-stream-context"
import type { StreamedPart } from "./processor-stream-parts"

type StreamChunk = LLM.StreamResult["stream"] extends AsyncIterable<infer Chunk> ? Chunk : never

export async function handleStreamPartChunk(
  value: StreamChunk,
  ctx: StreamContext,
  run: LLMActivityRun,
  observation: ReturnType<typeof createLLMStreamObservation>,
  stepTimer: ReturnType<typeof createStepTimingTracker>,
): Promise<boolean | undefined> {
  const { input, stagedCalls } = ctx
  const {
    processorSession,
    activeToolParts,
    mcpAppToolLifecycles,
    mcpAppCalls,
    withToolPartLock,
    publishToolInputDraft,
    priorToolPart,
  } = ctx.toolState
  const { trackCreatedPart, allocateAttemptPartID, trackToolCall } = ctx.attempts
  const {
    textParts,
    reasoningParts,
    pendingReasoning,
    dirtyDrafts,
    draftPublisher,
    reasoningPublisher,
    settleReasoningFlush,
    closeStreamedPart,
  } = ctx.streamParts

  let semanticChunkAccepted = false
  switch (value.type) {
    case "text-start":
    case "reasoning-start": {
      const type = value.type === "text-start" ? "text" : "reasoning"
      const parts = type === "text" ? textParts : reasoningParts
      if (parts.has(value.id)) {
        observation.reject("duplicate_start")
        break
      }
      const part: StreamedPart = {
        id: allocateAttemptPartID(run.attempt),
        messageID: input.assistantMessage.id,
        sessionID: input.assistantMessage.sessionID,
        type,
        text: "",
        time: { start: Date.now() },
        metadata: value.providerMetadata,
      }
      parts.set(value.id, part)
      await processorSession.updatePartWithSignal(run.signal, part)
      semanticChunkAccepted = true
      break
    }

    case "text-delta":
    case "reasoning-delta": {
      const parts = value.type === "text-delta" ? textParts : reasoningParts
      const part = parts.get(value.id)
      if (!part) {
        observation.reject("stream_mismatch")
        break
      }
      const start = part.text.length
      part.text += value.text
      if (value.text.length > 0) {
        if (part.type === "reasoning") stepTimer.markReasoningOutput(value.text)
        else stepTimer.markOutput()
      }
      if (value.providerMetadata) part.metadata = value.providerMetadata
      if (part.type === "reasoning") {
        dirtyDrafts.add(part)
        draftPublisher.schedule(run.signal)
        if (value.text && !pendingReasoning.has(part)) pendingReasoning.set(part, start)
        if (reasoningDeltaHasSemanticContent(value.text)) reasoningPublisher.schedule(run.signal)
      } else {
        dirtyDrafts.add(part)
        draftPublisher.schedule(run.signal)
        await Session.updatePartDeltaWithSignal(run.signal, {
          sessionID: part.sessionID,
          messageID: part.messageID,
          partID: part.id,
          partType: part.type,
          field: "text",
          delta: value.text,
          value: part.text,
        })
      }
      semanticChunkAccepted = true
      break
    }

    case "text-end":
    case "reasoning-end": {
      const parts = value.type === "text-end" ? textParts : reasoningParts
      const part = parts.get(value.id)
      if (!part) {
        observation.reject("stream_mismatch")
        break
      }
      if (part.type === "reasoning") {
        dirtyDrafts.delete(part)
        await draftPublisher.join()
        await settleReasoningFlush(part, run.signal)
      } else {
        // A sibling text stream or Tool input can still own a pending snapshot.
        dirtyDrafts.delete(part)
        await draftPublisher.join()
        const output = await Plugin.trigger(
          "experimental.text.complete",
          { sessionID: part.sessionID, messageID: part.messageID, partID: part.id },
          { text: part.text },
        )
        part.text = output.text
      }
      if (value.providerMetadata) part.metadata = value.providerMetadata
      await closeStreamedPart(part, run.signal)
      parts.delete(value.id)
      semanticChunkAccepted = true
      break
    }

    case "tool-input-start": {
      const { id: toolCallID, toolName } = value
      if (!toolCallID) {
        observation.reject("missing_id")
        break
      }
      semanticChunkAccepted = await withToolPartLock(toolCallID, async () => {
        // A repeated start cannot replace an existing prefix or reopen a durable/staged call.
        if (priorToolPart(toolCallID) || stagedCalls.has(toolCallID)) {
          observation.reject("duplicate_start")
          return false
        }
        const lifecycle = mcpAppToolLifecycles.get(toolName)
        if (lifecycle) {
          await lifecycle.start(toolCallID)
          mcpAppCalls.set(toolCallID, lifecycle)
        }
        const part: Message.ToolPart = {
          id: Identifier.ascending("part"),
          messageID: input.assistantMessage.id,
          sessionID: input.assistantMessage.sessionID,
          type: "tool",
          tool: toolName,
          callID: toolCallID,
          state: { status: "pending", input: {}, raw: "", time: { start: Date.now() } },
        }
        await processorSession.updatePartWithSignal(run.signal, part)
        trackToolCall(run.attempt, toolCallID)
        activeToolParts.set(toolCallID, part)
        await publishToolInputDraft(part, run.signal)
        return true
      })
      break
    }

    case "tool-input-delta": {
      const { id: toolCallID, delta } = value
      if (!toolCallID || !delta) {
        observation.reject(!toolCallID ? "missing_id" : "empty_delta")
        break
      }
      const match = activeToolParts.get(toolCallID)
      if (match && match.state.status === "pending") {
        stepTimer.markOutput()
        match.state.raw += delta
        dirtyDrafts.add(match)
        draftPublisher.schedule(run.signal)
        const lifecycle = mcpAppCalls.get(toolCallID)
        if (lifecycle) {
          const partial = await parsePartialJson(match.state.raw)
          if (partial.value && typeof partial.value === "object" && !Array.isArray(partial.value)) {
            await lifecycle.partial(toolCallID, partial.value as Record<string, unknown>)
          }
        }
        semanticChunkAccepted = true
      } else {
        observation.reject(match || stagedCalls.has(toolCallID) ? "not_pending" : "unknown_tool")
      }
      break
    }

    case "tool-input-end":
      observation.reject("control")
      break

    case "source": {
      observation.reject("nonsemantic")
      const source =
        value.sourceType === "url"
          ? Message.SourceUrlPayload.parse({
              type: "source-url",
              sourceId: value.id,
              url: value.url,
              title: value.title,
              provider: input.assistantMessage.providerID,
              providerMetadata: value.providerMetadata,
            })
          : Message.SourceDocumentPayload.parse({
              type: "source-document",
              sourceId: value.id,
              mediaType: value.mediaType,
              title: value.title,
              filename: value.filename,
              provider: input.assistantMessage.providerID,
              providerMetadata: value.providerMetadata,
            })
      const persisted = await processorSession.persistMessageSources({
        sessionID: input.assistantMessage.sessionID,
        messageID: input.assistantMessage.id,
        sources: [source],
      })
      for (const part of persisted) trackCreatedPart(run.attempt, part.id)
      break
    }

    default:
      return undefined
  }
  return semanticChunkAccepted
}
