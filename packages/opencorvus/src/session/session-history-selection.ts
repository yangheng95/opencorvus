import { Message } from "./message"
import { isSettledReplyToUserMessage } from "./completed-reply"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { CompactionHandoff } from "./compaction-handoff"

function compactionSummarizedSpan(
  msgs: readonly Message.WithParts[],
  summaryIndex: number,
  marker: Message.CompactionPart,
): readonly Message.WithParts[] | undefined {
  let startIndex = 0
  if (marker.anchor_id !== undefined) {
    const anchorIndex = msgs.findIndex((candidate) => candidate.info.id === marker.anchor_id)
    if (anchorIndex === -1 || anchorIndex >= summaryIndex) return undefined
    startIndex = anchorIndex + 1
  }
  let endIndex = summaryIndex
  if (marker.tail_start_id !== undefined) {
    const tailIndex = msgs.findIndex((candidate) => candidate.info.id === marker.tail_start_id)
    if (tailIndex === -1 || tailIndex < startIndex || tailIndex > summaryIndex) return undefined
    endIndex = tailIndex
  }
  return msgs.slice(startIndex, endIndex)
}

function closeSettledHelperDependencies(
  msgs: readonly Message.WithParts[],
  selectedIDs: Set<string>,
): Message.WithParts[] {
  // A checkpoint can be created after the owner Message that later completes.
  // Keep its original representation only when all local dependencies and every
  // summarized source message in its folded span are already inside the cut.
  for (let index = 0; index < msgs.length; index++) {
    const message = msgs[index]!
    if (
      selectedIDs.has(message.info.id) ||
      message.info.role !== "assistant" ||
      !HelperAgentRegistry.isID(message.info.agent) ||
      message.info.time.completed === undefined
    )
      continue
    const markers = message.parts.filter((part): part is Message.CompactionPart => part.type === "compaction")
    const isSummary = message.info.summary === true
    const settled = isSummary
      ? CompactionHandoff.isValidSummaryMessage(message.info) && markers.length > 0
      : isSettledReplyToUserMessage(message, message.info.parentID)
    if (!settled) continue
    if (isSummary) {
      const spansCovered = markers.every((marker) => {
        const span = compactionSummarizedSpan(msgs, index, marker)
        return span !== undefined && span.every((entry) => selectedIDs.has(entry.info.id))
      })
      if (!spansCovered) continue
    }
    const dependencies = [
      message.info.parentID,
      ...Message.acceptedInputMessageIDs(message.info),
      ...markers.flatMap((marker) =>
        [
          marker.anchor_id,
          marker.tail_start_id,
          ...(marker.covered_parts ?? []).map((entry) => entry.messageID),
        ].filter((id): id is string => id !== undefined),
      ),
    ]
    if (dependencies.every((id) => selectedIDs.has(id))) selectedIDs.add(message.info.id)
  }
  return msgs.filter((message) => selectedIDs.has(message.info.id))
}

export function selectSettledHistory(msgs: readonly Message.WithParts[]): Message.WithParts[] {
  // A live turn may contain unresolved Tool calls or an interleaved user input
  // queued while an earlier reply was still streaming. Select only through the
  // last completed non-helper assistant and keep user inputs that belong to the
  // settled assistants inside that cut.
  const lastComplete = msgs.findLastIndex(
    (message) =>
      message.info.role === "assistant" &&
      !HelperAgentRegistry.isID(message.info.agent) &&
      isSettledReplyToUserMessage(message, message.info.parentID),
  )
  if (lastComplete < 0) return []
  return historyThrough(msgs, lastComplete, { settledOnly: true })
}

export function historyThrough(
  msgs: readonly Message.WithParts[],
  end: number,
  options?: { settledOnly?: boolean },
) {
  if (end < 0) return []
  const prefix = msgs.slice(0, end + 1)
  const acceptedInputs = new Set(
    prefix.flatMap((msg) => {
      if (msg.info.role !== "assistant") return []
      return [msg.info.parentID, ...Message.acceptedInputMessageIDs(msg.info)]
    }),
  )
  const targetIsAssistant = msgs[end]?.info.role === "assistant"
  const excludeUnansweredInterleavedUser = options?.settledOnly === true || targetIsAssistant
  // A steering input can be created after the assistant Message starts
  // and still belong to its completed reply. Preserve that exact accepted
  // batch, rather than cutting it off at the assistant's creation order.
  // Conversely, when cutting at a completed assistant, omit interleaved user
  // inputs that were persisted earlier in wall-clock order but belong only to
  // a later, excluded assistant turn.
  const laterAcceptedInputs = excludeUnansweredInterleavedUser
    ? new Set(
        msgs.slice(end + 1).flatMap((msg) => {
          if (msg.info.role !== "assistant") return []
          return [msg.info.parentID, ...Message.acceptedInputMessageIDs(msg.info)]
        }),
      )
    : undefined
  const completedHistory = msgs.filter((msg, index) => {
    if (index > end) {
      return msg.info.role === "user" && acceptedInputs.has(msg.info.id)
    }
    if (msg.info.role === "user" && excludeUnansweredInterleavedUser) {
      if (options?.settledOnly === true) {
        return acceptedInputs.has(msg.info.id)
      }
      if (!acceptedInputs.has(msg.info.id) && laterAcceptedInputs?.has(msg.info.id)) {
        return false
      }
    }
    return true
  })
  return closeSettledHelperDependencies(
    msgs,
    new Set(completedHistory.map((message) => message.info.id)),
  )
}
