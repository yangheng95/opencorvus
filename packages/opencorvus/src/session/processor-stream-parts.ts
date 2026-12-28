import type { Message } from "./message"
import type { createProcessorToolState } from "./processor-tool-state"
import { Session } from "./index"
import { log, createPartPublisher } from "./processor-parts"
import { reasoningDeltaHasSemanticContent } from "@/llm/activity"

export type StreamedPart = Message.TextPart | Message.ReasoningPart

export function createProcessorStreamParts(input: { assistantMessage: Message.Assistant }, tools: ReturnType<typeof createProcessorToolState>) {
  const { processorSession, withToolPartLock, activeToolParts, publishToolInputDraft } = tools
  const textParts = new Map<string, StreamedPart>()
  const reasoningParts = new Map<string, StreamedPart>()
  const pendingReasoning = new Map<Message.ReasoningPart, number>()
  const dirtyDrafts = new Set<Message.TextPart | Message.ReasoningPart | Message.ToolPart>()
  const flushStreamedParts = async (signal: AbortSignal) => {
    signal.throwIfAborted()
    const drafts = [...dirtyDrafts]
    dirtyDrafts.clear()
    for (const part of drafts) {
      if (part.type === "text" || part.type === "reasoning") {
        await processorSession.updatePartWithSignal(signal, part)
        continue
      }
      await withToolPartLock(part.callID, async () => {
        if (activeToolParts.get(part.callID) === part && part.state.status === "pending")
          await publishToolInputDraft(part, signal)
      })
    }
  }
  const draftPublisher = createPartPublisher(flushStreamedParts)
  const settleStreamedPartFlush = async () => {
    dirtyDrafts.clear()
    await draftPublisher.settle()
  }
  const flushReasoningDeltas = async (signal?: AbortSignal, ending?: Message.ReasoningPart | "all") => {
    signal?.throwIfAborted()
    const batch: Parameters<typeof Session.updatePartDelta>[0][] = []
    for (const [part, start] of pendingReasoning) {
      const delta = part.text.slice(start)
      // Framing cannot renew idle on its own. Keep it for the next content or this Part's end.
      if (ending !== "all" && ending !== part && !reasoningDeltaHasSemanticContent(delta)) continue
      pendingReasoning.delete(part)
      batch.push({
        sessionID: part.sessionID,
        messageID: part.messageID,
        partID: part.id,
        partType: part.type,
        field: "text",
        delta,
        value: part.text,
      })
    }
    for (const update of batch) {
      signal?.throwIfAborted()
      if (signal) await Session.updatePartDeltaWithSignal(signal, update)
      else await Session.updatePartDelta(update)
    }
    signal?.throwIfAborted()
  }
  const reasoningPublisher = createPartPublisher(flushReasoningDeltas, (error) => {
    log.warn("reasoning delta flush failed", {
      sessionID: input.assistantMessage.sessionID,
      messageID: input.assistantMessage.id,
      error: error instanceof Error ? error.message : String(error),
    })
  })
  const settleReasoningFlush = async (ending: Message.ReasoningPart | "all", signal?: AbortSignal) => {
    await reasoningPublisher.settle()
    await flushReasoningDeltas(signal, ending)
  }
  const closeStreamedPart = async (part: StreamedPart, signal?: AbortSignal) => {
    if (!part.time) throw new Error(`Streaming ${part.type} Part ${part.id} has no start time`)
    part.time = { ...part.time, end: Date.now() }
    if (signal) await processorSession.updatePartWithSignal(signal, part)
    else await processorSession.updatePart(part)
  }
  const closeOpenParts = async (signal?: AbortSignal) => {
    await settleReasoningFlush("all", signal)
    for (const parts of [reasoningParts, textParts]) {
      for (const [streamID, part] of parts) {
        await closeStreamedPart(part, signal)
        parts.delete(streamID)
      }
    }
  }
  return { textParts, reasoningParts, pendingReasoning, dirtyDrafts, draftPublisher, settleStreamedPartFlush, reasoningPublisher, settleReasoningFlush, closeStreamedPart, closeOpenParts }
}
