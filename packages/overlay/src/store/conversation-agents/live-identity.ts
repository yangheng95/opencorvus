import type { ConversationEvent } from "../../services/tree/event-identity"
import type { AgentActivityRecord } from "../../utils/agent-activity"
import { normalizeAgentRole } from "../../utils/message"
import { renderedConversationCardTargetForMessage } from "../../services/tree-writer"
import { compareTimelineOrderKeys } from "../../utils/timeline-order"
import { messagePartHasDisplayContent } from "../../utils/message-part"
import { sortAgentRecords, newerTodoSnapshot, applyDepth } from "./model"
import { agentRenderedTargetFromProjection } from "./projection"
import {
  conversationAgentStore, setConversationAgentStore, conversationAgentIndexForOccurrence,
  recordsForExecutionOccurrence, takePendingTodos,
} from "./state"

export function upsertLiveConversationAgentIdentity(
  sourceKey: string,
  input: {
    inputMessageID: string
    messageID: string
    sessionID: string
    parentSessionID: string
    agentID: string
    stage: string
    rawStage: string
    orderKey: string
    observedAt: number
  },
): void {
  if (conversationAgentStore.taskID !== sourceKey) return
  const currentRecords = recordsForExecutionOccurrence(sourceKey, input.sessionID)
  const index = conversationAgentIndexForOccurrence(currentRecords, {
    sessionID: input.sessionID,
    inputMessageID: input.inputMessageID,
  })
  const pendingTodos = takePendingTodos(sourceKey, input.sessionID)
  if (index === undefined) {
    const nextRecords = [...currentRecords]
    nextRecords.push({
      id: input.inputMessageID,
      inputMessageID: input.inputMessageID,
      messageIDs: [...new Set([input.inputMessageID, input.messageID])],
      sessionID: input.sessionID,
      parentSessionID: input.parentSessionID,
      agentID: input.agentID,
      stage: input.stage,
      rawStage: input.rawStage,
      viewSource: "live",
      status: "unobserved",
      orderKey: input.orderKey,
      startedAt: input.observedAt,
      lastObservedAt: input.observedAt,
      attempts: 1,
      depth: 0,
      activity: [],
      ...(pendingTodos ?? { todos: [], todoUpdatedAt: 0 }),
      targetMessageID: "",
    })
    setConversationAgentStore({
      taskID: sourceKey,
      records: applyDepth(sortAgentRecords(nextRecords)),
    })
    return
  }
  const existing = currentRecords[index]!
  if (existing.agentID !== input.agentID) {
    throw new Error(
      `conversation agent session ${input.sessionID} agentID drift: ${existing.agentID} -> ${input.agentID}`,
    )
  }
  const updated: AgentActivityRecord = {
    ...existing,
    messageIDs: [...new Set([...(existing.messageIDs ?? []), input.inputMessageID, input.messageID])],
    ...(pendingTodos
      ? newerTodoSnapshot({ todos: existing.todos, todoUpdatedAt: existing.todoUpdatedAt }, pendingTodos)
      : {}),
    parentSessionID: input.parentSessionID || existing.parentSessionID,
    stage: input.stage,
    rawStage: input.rawStage,
    viewSource: "live",
    orderKey:
      compareTimelineOrderKeys(existing.orderKey, input.orderKey, "conversation agent live identity") <= 0
        ? existing.orderKey
        : input.orderKey,
    startedAt: Math.min(existing.startedAt, input.observedAt),
    lastObservedAt: Math.max(existing.lastObservedAt, input.observedAt),
  }
  if (updated.orderKey === existing.orderKey && updated.parentSessionID === existing.parentSessionID) {
    setConversationAgentStore("records", index, updated)
    return
  }
  const nextRecords = [...currentRecords]
  nextRecords[index] = updated
  setConversationAgentStore({
    taskID: sourceKey,
    records: applyDepth(sortAgentRecords(nextRecords)),
  })
}

export function liveRawStageFromMessageInfo(info: { channel?: unknown; role?: unknown }): string | null {
  const channel = String(info?.channel || "").trim()
  if (!channel) {
    throw new Error(`conversation agent live view: message info is missing channel. info=${JSON.stringify(info)}`)
  }
  if (channel === "filtered") {
    throw new Error("conversation agent live view: retired hidden channel is invalid")
  }
  if (channel === "main") return null
  return normalizeAgentRole(channel) === "user" ? null : channel
}

export function liveEventObservedAt(event: ConversationEvent): number {
  const value = Number(event?.emittedAt || event?.emitted_at || event?.timestamp || event?.time?.emitted || 0)
  return Number.isFinite(value) && value > 0 ? value : 0
}

export function livePartHasDisplay(part: unknown): boolean {
  return messagePartHasDisplayContent(part)
}

export function liveMessageRecordTarget(
  sessionID: string,
  messageID: string,
): Pick<AgentActivityRecord, "cardID" | "renderedCardID"> | null {
  const target = renderedConversationCardTargetForMessage(messageID)
  void sessionID
  return target ? agentRenderedTargetFromProjection(target) : null
}
