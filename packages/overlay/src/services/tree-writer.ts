// Sole public entry for live events, hydrated snapshots and conversation mutations.
import {
  queuePartDelta,
  flushBufferedPartDeltas,
  handlePartUpdated,
  handlePartRemoved,
  projectPersistedConversationPart,
} from "./tree/deltas"
import {
  handleTaskChanged,
  handleInteraction,
  handleStandaloneQuestion,
  handleStandalonePermission,
  rebuildBoardDerivedCards,
} from "./tree/interactions"
import { applyVisibleCardTreeEvent, messages, pendingPartFirstMessages, movedMessageSources } from "./tree/indexes"
import { isTreeWriterNoopEventType, isTreeWriterPassThroughEventType } from "./event-policy"
import {
  handleMessageMoved,
  handleMessageUpdated,
  handleMessageRemoved,
  retireIncomingFullMessage,
} from "./tree/commit"
import { acknowledgeChatRequestMessage } from "../store/messages"
import { propsOf, transcriptMessageHasDisplay, conversationPartIsProjectable } from "./tree/identity"
import { handleReviewStreamStarted, handleReviewStreamProgress, handleReviewStreamChunk } from "./tree/reviews"
import { handleSessionStatus, prepareSessionStatus } from "./tree/lifecycle"
import { validateIncomingFullMessage, replaceActualPartFacts } from "./tree/message-facts"
import { batch } from "solid-js"
import { recordSessionSettledThroughput } from "./tree/throughput"
import { setBoardProjectionHandler, boardStore } from "../store/board"

export {
  composerReplySource,
  hasSettledSessionReply,
  projectedConversationMessageFacts,
  projectedConversationPartSnapshot,
} from "./tree/message-facts"
export {
  type ProjectedMessageFacts,
  type ProjectedStepPartFacts,
  type ProjectedToolPartFacts,
  type LiveSessionThroughputSnapshot,
  type SettledSessionThroughputSnapshot,
  type SessionThroughputRuntimeState,
  type ProjectionPrerequisiteEntity,
  type RenderedConversationCardTarget,
  type HydrateMessageMeta,
  type PreparedConversationView,
} from "./tree/contracts"
export { conversationFactsVersion, ProjectionPrerequisiteError, isProjectionPrerequisiteError } from "./tree/indexes"
export { sessionThroughputState } from "./tree/throughput"
export {
  deferConversationTreeProjection,
  resetWriter,
  rewindConversationTree,
  commitPreparedConversationView,
  applyConversationTurnArtifacts,
  hydrateConversationView,
} from "./tree/commit"
export { flushBufferedPartDeltas } from "./tree/deltas"
export {
  commitStandaloneQuestionInteractions,
  commitStandalonePermissionInteractions,
  replaceStandaloneInteractions,
  validateConversationBoardInteractions,
} from "./tree/interactions"
export { renderedConversationCardTargetForMessage, conversationUserInputTextForMessage } from "./tree/timeline"
export { prepareConversationView } from "./tree/hydration"

/** Top-level dispatcher. Unknown event types throw by design (rule 1:
 *  let-it-crash). Keeping the branches close together makes coverage
 *  auditable — every event type the overlay processes lives here. */
export function applyEvent(event: any): void | false {
  const type: string = String(event?.type || "")
  if (!type) throw new Error("tree-writer: event missing type")
  if (type === "message.part.delta") return queuePartDelta(event)
  if (type === "agent.execution.lifecycle") {
    // Retired occurrences consume their sequence without publishing facts,
    // flushing a newer delta or triggering side effects in other projections.
    const accepted = prepareSessionStatus(event)
    if (!accepted) return false
    flushBufferedPartDeltas()
    return applyVisibleCardTreeEvent(() => handleSessionStatus(event, accepted))
  }

  // Exact board/interaction events must be handled before prefix pass-through
  // checks. Prefixes such as `task.`, `goal.`, and `interaction.` cover many
  // router-level events, but these concrete event types mutate the visible
  // tree and would otherwise be swallowed.
  if (type === "task.created" || type === "task.updated" || type === "task.settled" || type === "task.stop.settled") {
    flushBufferedPartDeltas()
    return handleTaskChanged(event)
  }
  if (type === "interaction.requested" || type === "interaction.resolved") {
    flushBufferedPartDeltas()
    return handleInteraction(event)
  }
  if (
    type === "question.asked" ||
    type === "question.replied" ||
    type === "question.rejected" ||
    type === "question.expired" ||
    type === "question.abandoned"
  ) {
    flushBufferedPartDeltas()
    return applyVisibleCardTreeEvent(() => handleStandaloneQuestion(event))
  }
  if (type === "permission.asked" || type === "permission.replied" || type === "permission.terminated") {
    flushBufferedPartDeltas()
    return applyVisibleCardTreeEvent(() => handleStandalonePermission(event))
  }

  if (isTreeWriterNoopEventType(type) || isTreeWriterPassThroughEventType(type)) {
    return
  }
  flushBufferedPartDeltas()

  // ── Message stream ──
  if (type === "message.moved") return applyVisibleCardTreeEvent(() => handleMessageMoved(event))
  if (type === "message.updated")
    return applyVisibleCardTreeEvent(() => {
      handleMessageUpdated(event)
      acknowledgeChatRequestMessage(propsOf(event).info)
    })
  if (type === "message.part.updated") return applyVisibleCardTreeEvent(() => handlePartUpdated(event))
  if (type === "message.removed") return applyVisibleCardTreeEvent(() => handleMessageRemoved(event))
  if (type === "message.part.removed") return applyVisibleCardTreeEvent(() => handlePartRemoved(event))

  if (type === "review.stream.started") {
    return applyVisibleCardTreeEvent(() => handleReviewStreamStarted(event))
  }
  if (type === "review.stream.progress") {
    return applyVisibleCardTreeEvent(() => handleReviewStreamProgress(event))
  }
  if (type === "review.stream.chunk") {
    return applyVisibleCardTreeEvent(() => handleReviewStreamChunk(event))
  }

  throw new Error(`tree-writer: unhandled event type "${type}"`)
}

export function ingestPersistedConversationMessage(input: { info: any; parts: any[] }): void {
  if (!input?.info?.id) {
    throw new Error("ingestPersistedConversationMessage: persisted message missing info.id")
  }
  if (!Array.isArray(input.parts)) {
    throw new Error(`ingestPersistedConversationMessage: message ${input.info.id} missing parts array`)
  }
  const messageID = String(input.info.id)
  const incomingSessionID = String(input.info.sessionID || "")
  const existing = messages.get(messageID) ?? pendingPartFirstMessages.get(messageID)
  const moved = movedMessageSources.get(messageID)
  if (
    existing &&
    incomingSessionID &&
    existing.sessionID !== incomingSessionID &&
    moved &&
    moved.sourceSessionID === incomingSessionID &&
    moved.targetSessionID === existing.sessionID
  ) {
    // The SSE stream already projected the authoritative server move from
    // sourceSessionID -> targetSessionID before the HTTP POST response landed.
    return
  }
  validateIncomingFullMessage(input.info, input.parts)
  batch(() => {
    flushBufferedPartDeltas()
    retireIncomingFullMessage(input.info)
    applyVisibleCardTreeEvent(() =>
      handleMessageUpdated(
        {
          type: "message.updated",
          orderKey: input.info.orderKey,
          properties: { info: input.info },
        },
        { metadataOnly: !transcriptMessageHasDisplay(input) },
      ),
    )
    const owner = messages.get(String(input.info.id))
    if (!owner) throw new Error(`ingestPersistedConversationMessage: message ${input.info.id} missing canonical owner`)
    replaceActualPartFacts(owner, input.parts)
    if (input.info?.summary !== true) {
      for (const part of input.parts) {
        if (part?.type === "step-finish") {
          recordSessionSettledThroughput(owner.sessionID, owner.id, part, "hydrated", owner)
        }
      }
    }
    for (const part of input.parts) {
      if (!conversationPartIsProjectable(part)) continue
      projectPersistedConversationPart(input.info, part)
    }
  })
}

// ── Board projection hook ──
//
// `loadBoard()` applies board snapshots via fine-grained `setBoardStore`
// writes (`setBoardStore("board", key, value)`). A detached effect that reads
// only `boardStore.board` does not reliably rerun for those nested writes, so
// request / interaction cards can stay stale until an unrelated task event
// happens to force a rebuild. Register an explicit post-delta hook at the
// store boundary instead: every successful board apply triggers exactly one
// re-projection with the fully-updated snapshot.
setBoardProjectionHandler(() => {
  rebuildBoardDerivedCards()
})

if (boardStore.board) rebuildBoardDerivedCards()
