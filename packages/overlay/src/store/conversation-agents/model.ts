import { type AgentActivityRecord, type AgentActivityStatus } from "../../utils/agent-activity"
import { type BoardSource } from "../board"
import { compareTimelineOrderKeys } from "../../utils/timeline-order"
import { conversationActivityWindow, type ConversationAgentActivityItem } from "@opencorvus-ai/transport-protocol"
import { canonicalTodos, type TodoItem } from "../../utils/todos"

export interface ConversationAgentSessionView {
  executionID?: string
  inputMessageID?: string
  sessionID: string
  agentID: string
  memberName?: string
  memberResponsibility?: string
  memberBoundary?: string
  memberOwnedPaths?: string[]
  orderKey: string
  stage: string
  parentSessionID?: string
  messageIDs?: string[]
  lastDisplayMessageID?: string
  firstMessageTime: number
  lastMessageTime: number
  firstObservedAt?: number
  lastObservedAt?: number
  status?: AgentActivityStatus
  activity: ConversationAgentActivityItem[]
  todos?: TodoItem[]
  todoUpdatedAt?: number
  errorReason?: string
  inputPreview?: AgentActivityRecord["inputPreview"]
  placement?: "top_level"
}

export interface ConversationAgentMessageView {
  messageID: string
  inputMessageID: string
  orderKey: string
  sessionID: string
  sessionAgentID: string
  agentID: string
  stage: string
  parentSessionID?: string
  time: number
  placement?: "top_level"
}

export interface ConversationAgentView {
  topLevelExecutionIDs: string[]
  sessions?: ConversationAgentSessionView[]
  messages?: ConversationAgentMessageView[]
}

export interface ConversationAgentStore {
  taskID: string
  records: AgentActivityRecord[]
}

export type ConversationAgentTargetRecord = Pick<
  AgentActivityRecord,
  | "sessionID"
  | "parentSessionID"
  | "agentID"
  | "stage"
  | "rawStage"
  | "viewSource"
  | "orderKey"
  | "startedAt"
  | "lastObservedAt"
  | "targetMessageID"
  | "targetObservedAt"
  | "cardID"
  | "renderedCardID"
> & { inputMessageID: string }

export type AgentTodoSnapshot = Pick<AgentActivityRecord, "todos" | "todoUpdatedAt">
export type AgentRenderedTarget = Pick<AgentActivityRecord, "cardID" | "renderedCardID">
export type AgentProjectedRecordTarget = {
  orderKey: string
  targetMessageID: string
  target: AgentRenderedTarget
}

export function conversationAgentSourceKey(source: BoardSource | null): string {
  return source ? `${source.kind}:${source.id}` : ""
}

export function mergeConversationAgentActivity(
  left: ConversationAgentActivityItem[],
  right: ConversationAgentActivityItem[],
): ConversationAgentActivityItem[] {
  const byID = new Map<string, ConversationAgentActivityItem>()
  for (const item of [...left, ...right]) byID.set(item.id, item)
  return conversationActivityWindow(
    [...byID.values()].sort((first, second) =>
      compareTimelineOrderKeys(first.orderKey, second.orderKey, "conversation agent activity"),
    ),
  )
}

export function sortAgentRecords(records: AgentActivityRecord[]): AgentActivityRecord[] {
  return records.sort((left, right) =>
    compareTimelineOrderKeys(left.orderKey, right.orderKey, "conversation agent record"),
  )
}

export function requireTodoList(value: unknown, label: string): TodoItem[] {
  if (!Array.isArray(value)) throw new Error(`${label} missing todos`)
  const todos = canonicalTodos(value)
  if (!todos) throw new Error(`${label} has invalid todos`)
  return todos
}

export function newerTodoSnapshot(left: AgentTodoSnapshot, right: AgentTodoSnapshot): AgentTodoSnapshot {
  return right.todoUpdatedAt >= left.todoUpdatedAt ? right : left
}

export function newerInputPreview(
  left: AgentActivityRecord["inputPreview"],
  right: AgentActivityRecord["inputPreview"],
): AgentActivityRecord["inputPreview"] {
  if (!left) return right
  if (!right) return left
  return right.observedAt >= left.observedAt ? right : left
}

export function applyDepth(records: AgentActivityRecord[]): AgentActivityRecord[] {
  const byID = new Map(records.map((record) => [record.sessionID, record]))
  const visiting = new Set<string>()
  const memo = new Map<string, number>()
  const depthOf = (sessionID: string): number => {
    if (memo.has(sessionID)) return memo.get(sessionID)!
    if (visiting.has(sessionID)) return 0
    visiting.add(sessionID)
    const parent = byID.get(sessionID)?.parentSessionID || ""
    const depth = parent && byID.has(parent) ? depthOf(parent) + 1 : 0
    visiting.delete(sessionID)
    memo.set(sessionID, depth)
    return depth
  }
  return records.map((record) => ({ ...record, depth: depthOf(record.sessionID) }))
}
