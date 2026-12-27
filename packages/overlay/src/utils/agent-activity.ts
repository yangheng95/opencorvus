import type { ConversationAgentActivityItem, ConversationAgentActivityStatus, WorkLedgerChatRow } from "@opencorvus-ai/transport-protocol"
import type { TodoItem } from "./todos"

export type AgentActivityStatus = ConversationAgentActivityStatus

export function isAgentActivityTerminalStatus(status: AgentActivityStatus): boolean {
  return status === "completed" || status === "error" || status === "skipped"
}

/** The agent store orders occurrences chronologically. Delivery records have
 * no execution lifecycle and cannot start or displace a running input. */
export function runningConversationInputs(
  records: readonly Pick<AgentActivityRecord, "sessionID" | "inputMessageID" | "status" | "completedAt">[],
  ledger?: Pick<WorkLedgerChatRow, "sessionID" | "status" | "inputMessageID">,
) {
  const running = new Map<string, string>()
  for (const record of records) {
    if (!record.inputMessageID || record.status === "pending" || record.status === "unobserved") continue
    if (record.status === "running" && record.completedAt === undefined) {
      running.set(record.sessionID, record.inputMessageID)
    } else {
      running.delete(record.sessionID)
    }
  }
  if (ledger && (ledger.status !== "active" ||
    (ledger.inputMessageID && ledger.inputMessageID !== running.get(ledger.sessionID)))) {
    running.delete(ledger.sessionID)
  }
  return running
}

export interface AgentActivityRecord {
  id: string
  inputMessageID?: string
  messageIDs?: string[]
  sessionID: string
  parentSessionID: string
  agentID: string
  memberName?: string
  memberResponsibility?: string
  memberBoundary?: string
  memberOwnedPaths?: string[]
  stage: string
  rawStage?: string
  viewSource?: "hydrate" | "live"
  status: AgentActivityStatus
  orderKey?: string
  lifecycleOrderKey?: string
  lifecycleObservedAt?: number
  lifecycleSequence?: number
  startedAt: number
  lastObservedAt: number
  completedAt?: number
  attempts: number
  depth: number
  cardID?: string
  renderedCardID?: string
  targetMessageID?: string
  targetObservedAt?: number
  /** Latest persisted task protocol sequence that changed this session's transcript. */
  transcriptSequence?: number
  model?: string
  /** Bounded persisted/live activity facts for the progress card. Full
   * transcript content remains owned by the exact session route. */
  activity: ConversationAgentActivityItem[]
  /** Canonical persisted/live TODO snapshot for this exact execution session. */
  todos: TodoItem[]
  todoUpdatedAt: number
  errorReason?: string
  inputPreview?: {
    text: string
    messageID: string
    observedAt: number
    source: "user_message"
  }
}

export function groupAdjacentAgentActivityRecordsByIdentity(records: AgentActivityRecord[]): AgentActivityRecord[][] {
  const groups: AgentActivityRecord[][] = []
  for (const record of records) {
    const previous = groups[groups.length - 1]
    if (previous?.[0]?.agentID === record.agentID) {
      previous.push(record)
      continue
    }
    groups.push([record])
  }
  return groups
}
