import { compareTimelineOrderKeys, timelineMessageOrderKey, timelineOrderKey } from "@/timeline/order"
import {
  conversationActivityWindow,
  conversationMessageDisplayStage,
  isConversationDisplayMessagePartType,
  parseConversationInteractiveArtifactMessagePart,
  projectConversationAgentActivityPart,
  type ConversationAgentActivityItem,
  type ConversationAgentActivityStatus,
} from "@opencorvus-ai/transport-protocol"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { isMissionCallerReceiptParticipant } from "@/mission/caller-participant"
import { HabitGuardReviewSchema, Message } from "@/session/message"
import type { Todo } from "@/session/todo"
import type { TodoStore } from "@/session/todo-store"

interface ConversationSessionView {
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
  messageIDs: string[]
  lastDisplayMessageID?: string
  firstMessageTime: number
  lastMessageTime: number
  firstObservedAt?: number
  lastObservedAt?: number
  status?: ConversationAgentActivityStatus
  activity: ConversationAgentActivityItem[]
  todos: Todo.Info[]
  todoUpdatedAt: number
  errorReason?: string
  inputPreview?: {
    text: string
    messageID: string
    observedAt: number
    source: "user_message"
  }
  placement: "top_level"
}

interface ConversationMessageView {
  messageID: string
  inputMessageID: string
  orderKey: string
  sessionID: string
  /** Canonical execution-session owner Agent Identifier (ID). */
  sessionAgentID: string
  /** Truthful participant Agent Identifier (ID) for this exact message. */
  agentID: string
  stage: string
  parentSessionID?: string
  time: number
  placement: ConversationSessionView["placement"]
}

/** Read both values synchronously, before enumerating sessions or reading messages.
 * A live write during hydration must still be eligible for replay. */
export function conversationLiveWatermark(taskID: string, store: Pick<typeof import("@/protocol/store").ProtocolStore,
  "currentTaskLiveEpoch" | "currentTaskLiveSequence">) {
  return { liveEpoch: store.currentTaskLiveEpoch(taskID), lastLiveSequence: store.currentTaskLiveSequence(taskID) }
}

export interface ConversationView {
  topLevelSessionIDs: string[]
  sessions: ConversationSessionView[]
  messages: ConversationMessageView[]
}

export interface ConversationAgentView {
  topLevelExecutionIDs: string[]
  sessions: ConversationSessionView[]
  messages: ConversationMessageView[]
}

export interface ConversationAgentSessionLedgerEntry {
  sessionID: string
  agentID: string
  memberName?: string
  memberResponsibility?: string
  memberBoundary?: string
  memberOwnedPaths?: string[]
  orderKey: string
  stage: string
  parentSessionID?: string
  timeCreated: number
  timeUpdated: number
  latestStatus?: {
    type: string
    reason?: string
    error?: string
  }
  latestStatusEmittedAt?: number
}

interface ConversationLifecycleEvent {
  type?: string
  emittedAt?: number
  timestamp?: number
  payload?: Record<string, unknown>
  properties?: Record<string, unknown>
}

interface ConversationPreparedExecution {
  inputMessageID: string
  sessionID: string
  agent: string
  kind: string
  preparedAt?: number
}

export function executionProjectionLifecycleEvents(projection: {
  occurrences: Array<{
    inputMessageID: string
    sessionID: string
    agent: string
    kind: string
    events: Array<{ eventID: string; sequence: number; status: unknown; emittedAt: number }>
  }>
}): ConversationLifecycleEvent[] {
  return projection.occurrences.flatMap((occurrence) =>
    occurrence.events.map((event) => ({
      type: "agent.execution.lifecycle",
      emittedAt: event.emittedAt,
      payload: {
        eventID: event.eventID,
        sequence: event.sequence,
        sessionID: occurrence.sessionID,
        inputMessageID: occurrence.inputMessageID,
        agentID: occurrence.agent,
        kind: occurrence.kind,
        status: event.status,
      },
    })),
  )
}

type ProjectionFields = ReturnType<typeof import("@/protocol/message-identity").overlayMeta> & { originSource: string }
type TranscriptMessage = (Message.WithParts | Message.VisibleWithParts) & { info: Partial<ProjectionFields> }
type Transcript = readonly TranscriptMessage[]

export function conversationTranscriptMessageOrder(left: TranscriptMessage, right: TranscriptMessage): number {
  return compareTimelineOrderKeys(timelineMessageOrderKey(left), timelineMessageOrderKey(right))
}

function stageFromMessageInfo(info: TranscriptMessage["info"]): string {
  if (typeof info?.originSource !== "string") {
    throw new Error(`projectConversationView: message ${String(info?.id || "<unknown>")} missing info.originSource`)
  }
  return conversationMessageDisplayStage({
    role: String(info?.role || ""),
    author: String(info?.author || ""),
    channel: String(info?.channel || ""),
    source: info.originSource,
  })
}

function messageActorsFromInfo(info: TranscriptMessage["info"]) {
  const agentID = String(info?.agentID || "").trim()
  if (!agentID)
    throw new Error(`projectConversationView: message ${String(info?.id || "<unknown>")} missing info.agentID`)
  const declaredOwner = String(info?.sessionAgentID || "").trim()
  return { agentID, declaredOwner, sessionAgentID: declaredOwner || agentID }
}

function placementOf(): ConversationSessionView["placement"] {
  return "top_level"
}

function stageFromLedgerStage(stage: unknown): string {
  const value = String(stage || "").trim()
  if (!value) throw new Error("projectConversationAgentView: ledger session missing stage")
  if (value === "filtered") throw new Error("projectConversationAgentView: retired hidden session stage is invalid")
  if (value === "root") return "user"
  return value
}

function shouldIncludeAgentStage(stage: string): boolean {
  return stage !== "user" && stage !== "system"
}

function applyObservedStatus(session: ConversationSessionView, status: unknown, observedAt: number): void {
  const value =
    status && typeof status === "object" && !Array.isArray(status) ? (status as Record<string, unknown>) : {}
  const type = value.type
  const reason = value.reason
  if (type === "streaming" || type === "retry") session.status = "running"
  else if (type === "idle") session.status = "idle"
  else if (type === "terminal" && reason === "error") session.status = "error"
  else if (type === "terminal" && (reason === "completed" || reason === "coordinated")) session.status = "completed"
  else if (type === "terminal" && reason === "aborted") session.status = "skipped"
  else throw new Error(`projectConversationAgentView: unknown lifecycle status ${JSON.stringify(status)}`)
  session.errorReason = String(value.error || "").trim() || undefined
  session.firstObservedAt = Math.min(session.firstObservedAt ?? session.firstMessageTime, observedAt)
  session.lastObservedAt = Math.max(session.lastObservedAt ?? session.lastMessageTime, observedAt)
}

function lifecyclePayload(event: ConversationLifecycleEvent): Record<string, unknown> {
  if (event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)) return event.payload
  throw new Error(`projectConversationAgentView: lifecycle event ${event.type || "<missing>"} missing payload`)
}

function lifecycleObservedAt(event: ConversationLifecycleEvent): number {
  if (typeof event.emittedAt === "number" && event.emittedAt > 0) return event.emittedAt
  throw new Error(`projectConversationAgentView: lifecycle event ${event.type || "<missing>"} missing emittedAt`)
}

function applyLedgerSession(
  bySession: Map<string, ConversationSessionView>,
  ledger: ConversationAgentSessionLedgerEntry,
): void {
  const sessionID = String(ledger?.sessionID || "")
  if (!sessionID) throw new Error("projectConversationAgentView: ledger session missing sessionID")
  const stage = stageFromLedgerStage(ledger.stage)
  const agentID = String(ledger.agentID || "").trim()
  if (!agentID) throw new Error(`projectConversationAgentView: ledger session ${sessionID} missing agentID`)
  if (!shouldIncludeAgentStage(stage)) return
  const observedAt = Number(ledger.timeCreated || 0)
  if (!(observedAt > 0))
    throw new Error(`projectConversationAgentView: ledger session ${sessionID} missing timeCreated`)
  if (typeof ledger.orderKey !== "string" || !ledger.orderKey) {
    throw new Error(`projectConversationAgentView: ledger session ${sessionID} missing orderKey`)
  }
  const lastObservedAt = Math.max(observedAt, Number(ledger.timeUpdated || 0))
  const parentSessionID = String(ledger.parentSessionID || "")
  const placement = placementOf()
  const existing = bySession.get(sessionID)
  if (!existing) {
    const created: ConversationSessionView = {
      sessionID,
      agentID,
      ...(ledger.memberName ? { memberName: ledger.memberName } : {}),
      ...(ledger.memberResponsibility ? { memberResponsibility: ledger.memberResponsibility } : {}),
      ...(ledger.memberBoundary ? { memberBoundary: ledger.memberBoundary } : {}),
      ...(ledger.memberOwnedPaths && ledger.memberOwnedPaths.length > 0
        ? { memberOwnedPaths: ledger.memberOwnedPaths }
        : {}),
      orderKey: ledger.orderKey,
      stage,
      parentSessionID: parentSessionID || undefined,
      messageIDs: [],
      firstMessageTime: observedAt,
      lastMessageTime: lastObservedAt,
      firstObservedAt: observedAt,
      lastObservedAt,
      status: "unobserved",
      activity: [],
      todos: [],
      todoUpdatedAt: 0,
      placement,
    }
    applyLedgerLatestStatus(created, ledger)
    bySession.set(sessionID, created)
    return
  }
  existing.firstObservedAt = Math.min(existing.firstObservedAt ?? existing.firstMessageTime, observedAt)
  existing.lastObservedAt = Math.max(existing.lastObservedAt ?? existing.lastMessageTime, lastObservedAt)
  existing.status = existing.status || "unobserved"
  if (!existing.parentSessionID && parentSessionID) existing.parentSessionID = parentSessionID
  if (!existing.memberName && ledger.memberName) existing.memberName = ledger.memberName
  if (!existing.memberResponsibility && ledger.memberResponsibility) {
    existing.memberResponsibility = ledger.memberResponsibility
  }
  if (!existing.memberBoundary && ledger.memberBoundary) existing.memberBoundary = ledger.memberBoundary
  if (!existing.memberOwnedPaths && ledger.memberOwnedPaths?.length) {
    existing.memberOwnedPaths = ledger.memberOwnedPaths
  }
  applyLedgerLatestStatus(existing, ledger)
}

function applyLedgerLatestStatus(session: ConversationSessionView, ledger: ConversationAgentSessionLedgerEntry): void {
  if (!ledger.latestStatus) {
    if (ledger.latestStatusEmittedAt != null) {
      throw new Error(`projectConversationAgentView: ledger session ${ledger.sessionID} status missing payload`)
    }
    return
  }
  const observedAt = Number(ledger.latestStatusEmittedAt || 0)
  if (!(observedAt > 0)) {
    throw new Error(`projectConversationAgentView: ledger session ${ledger.sessionID} status missing emitted time`)
  }
  applyObservedStatus(session, ledger.latestStatus, observedAt)
}

export function conversationPartHasDisplay(part: { type: string; text?: string | null; artifactID?: string | null }): boolean {
  const type = String(part?.type || "")
  if (!type || !isConversationDisplayMessagePartType(type)) return false
  if (type === "interactive-artifact") {
    parseConversationInteractiveArtifactMessagePart(part)
    return true
  }
  if (type === "reasoning") return !!String(part?.text || "").replace(/[\[\]\s]/g, "")
  if (type === "text") {
    return !!String(part?.text || "").trim()
  }
  return true
}

export function assistantHasDisplay(info: { error?: unknown; structured?: unknown; habitGuard?: unknown }): boolean {
  if (info.error || info.structured !== undefined) return true
  const verdict = info.habitGuard && HabitGuardReviewSchema.safeParse(info.habitGuard).data?.verdict
  return verdict === "advisory" || verdict === "exhausted"
}

export function conversationMessageHasDisplay(message: TranscriptMessage): boolean {
  const info = message.info
  if (info.role === "assistant" && assistantHasDisplay(info)) return true
  if (info?.role === "user" && info.author === "hook" &&
      HabitGuardReviewSchema.safeParse(info.extra?.habit_guard).data?.verdict === "intercepted") return true
  return Array.isArray(message?.parts) && message.parts.some(conversationPartHasDisplay)
}

const CANONICAL_DISPATCH_PREVIEW_HEADINGS: readonly RegExp[] = [
  /^#{1,3}\s+Current(?:\s+\w+)*\s+guidance\s*$/i,
  /^#{1,3}\s+Delegated instruction\s*$/i,
  /^#{1,3}\s+Why this was dispatched\s*$/i,
  /^#{1,3}\s+Request\s*$/i,
]

function slicePreviewForAuthoredObjective(text: string): string {
  const lines = text.split(/\r?\n/)
  for (const headingPattern of CANONICAL_DISPATCH_PREVIEW_HEADINGS) {
    const idx = lines.findIndex((line) => headingPattern.test(line.trim()))
    if (idx >= 0) {
      const sliced = lines.slice(idx).join("\n").trim()
      if (sliced) return sliced
    }
  }
  return text
}

function userMessageInputPreview(message: TranscriptMessage): ConversationSessionView["inputPreview"] | undefined {
  if (String(message?.info?.role || "") !== "user") return undefined
  const messageID = String(message?.info?.id || "")
  const observedAt = Number(message?.info?.time?.created || 0)
  const text = message.parts
    .flatMap(part => part.type === "text" ? [part.text.trim()] : [])
    .filter(Boolean)
    .join("\n\n")
  if (!text) return undefined
  const previewSource = slicePreviewForAuthoredObjective(text)
  return { text: Array.from(previewSource.slice(0, 720)).slice(0, 360).join(""), messageID, observedAt, source: "user_message" }
}

export function projectConversationView(input: {
  transcript: Transcript
  ledgerSessions?: ConversationAgentSessionLedgerEntry[]
}): ConversationView {
  return projectOrderedConversation(orderedTranscript(input.transcript), input.ledgerSessions)
}

function orderedTranscript(transcript: Transcript) {
  return [...transcript].sort(conversationTranscriptMessageOrder)
}

function projectOrderedConversation(
  sorted: Transcript,
  ledgerSessions: ConversationAgentSessionLedgerEntry[] = [],
): ConversationView {
  const ledgerBySession = new Map<string, ConversationAgentSessionLedgerEntry>()
  for (const ledger of ledgerSessions) {
    // Root/system rows are control-plane sessions, not callable agent
    // invocations. Their persisted agentID names the session kind and must
    // not overwrite the truthful participant projected from root messages.
    if (ledger?.stage === "root" || ledger?.stage === "system") continue
    const sessionID = String(ledger?.sessionID || "")
    const agentID = String(ledger?.agentID || "").trim()
    if (!sessionID || !agentID) continue
    const existing = ledgerBySession.get(sessionID)
    if (existing && existing.agentID !== agentID) {
      throw new Error(
        `projectConversationView: ledger session ${sessionID} agentID drift: ${existing.agentID} -> ${agentID}`,
      )
    }
    ledgerBySession.set(sessionID, ledger)
  }

  const bySession = new Map<string, ConversationSessionView>()
  const messages: ConversationMessageView[] = []
  for (const message of sorted) {
    const info = message?.info
    const messageID = String(info?.id || "")
    const sessionID = String(info?.sessionID || "")
    const created = Number(info?.time?.created)
    if (!messageID || !sessionID) {
      throw new Error("projectConversationView: transcript message missing id/sessionID")
    }
    if (!(created > 0)) {
      throw new Error(`projectConversationView: message ${messageID} missing info.time.created`)
    }
    const role = String(info?.role || "").trim()
    if (!role) throw new Error(`projectConversationView: message ${messageID} missing info.role`)
    const author = String(info?.author || "").trim()
    if (!author) throw new Error(`projectConversationView: message ${messageID} missing info.author`)
    const stage = stageFromMessageInfo(info)
    const { agentID, declaredOwner, sessionAgentID } = messageActorsFromInfo(info)
    if (role !== "user" && author !== agentID) {
      throw new Error(
        `projectConversationView: message ${messageID} author ${author} does not match agentID ${agentID}`,
      )
    }
    const helperParticipant = HelperAgentRegistry.isID(agentID)
    const missionCallerReceiptParticipant = isMissionCallerReceiptParticipant(info?.participantEvidence, {
      participantAgentID: agentID,
      ownerSessionID: sessionID,
      ownerAgentID: declaredOwner,
      messageID,
      parentMessageID: String(("parentID" in info ? info.parentID : undefined) || "").trim(),
    })
    if (info?.participantEvidence !== undefined && !missionCallerReceiptParticipant) {
      throw new Error(`projectConversationView: message ${messageID} has invalid participant evidence`)
    }
    const ledger = ledgerBySession.get(sessionID)
    if (missionCallerReceiptParticipant && !declaredOwner) {
      throw new Error(`projectConversationView: message ${messageID} missing evidenced sessionAgentID`)
    }
    if (sessionAgentID !== agentID && !helperParticipant && !missionCallerReceiptParticipant) {
      throw new Error(
        `projectConversationView: message ${messageID} owner ${sessionAgentID} does not match participant ${agentID}`,
      )
    }
    const parentSessionID = String(info?.parentSessionID || "")
    const occurrenceInputMessageID = role === "user" ? messageID : String(("parentID" in info ? info.parentID : undefined) || "").trim()
    if (!occurrenceInputMessageID) {
      throw new Error(`projectConversationView: message ${messageID} missing execution input message identity`)
    }
    const displayMessageID = conversationMessageHasDisplay(message) ? messageID : ""
    const inputPreview = displayMessageID ? userMessageInputPreview(message) : undefined
    const placement = placementOf()
    if (displayMessageID) {
      const orderKey = timelineMessageOrderKey(message)
      messages.push({
        messageID,
        inputMessageID: occurrenceInputMessageID,
        orderKey,
        sessionID,
        sessionAgentID,
        agentID,
        stage,
        parentSessionID: parentSessionID || undefined,
        time: created,
        placement,
      })
    }
    const existing = bySession.get(sessionID)
    if (existing) {
      existing.agentID = sessionAgentID
      existing.stage = ledger ? stageFromLedgerStage(ledger.stage) : stage
      existing.messageIDs.push(messageID)
      if (displayMessageID) existing.lastDisplayMessageID = displayMessageID
      if (inputPreview) existing.inputPreview = inputPreview
      existing.lastMessageTime = created
      if (!existing.parentSessionID && parentSessionID) existing.parentSessionID = parentSessionID
      continue
    }
    bySession.set(sessionID, {
      sessionID,
      agentID: sessionAgentID,
      ...(ledger?.memberName ? { memberName: ledger.memberName } : {}),
      ...(ledger?.memberResponsibility ? { memberResponsibility: ledger.memberResponsibility } : {}),
      ...(ledger?.memberBoundary ? { memberBoundary: ledger.memberBoundary } : {}),
      ...(ledger?.memberOwnedPaths && ledger.memberOwnedPaths.length > 0
        ? { memberOwnedPaths: ledger.memberOwnedPaths }
        : {}),
      orderKey: timelineOrderKey({
        domain: "session",
        time: created,
        id: sessionID,
      }),
      stage: ledger ? stageFromLedgerStage(ledger.stage) : stage,
      parentSessionID: parentSessionID || undefined,
      messageIDs: [messageID],
      lastDisplayMessageID: displayMessageID || undefined,
      firstMessageTime: created,
      lastMessageTime: created,
      firstObservedAt: created,
      lastObservedAt: created,
      activity: [],
      todos: [],
      todoUpdatedAt: 0,
      ...(inputPreview ? { inputPreview } : {}),
      placement,
    })
  }
  const sessions = [...bySession.values()].sort((left, right) => {
    return compareTimelineOrderKeys(left.orderKey, right.orderKey)
  })
  const topLevelSessionIDs = sessions
    .filter((session) => session.placement === "top_level" && session.messageIDs.length > 0)
    .map((session) => session.sessionID)

  return {
    topLevelSessionIDs,
    sessions,
    messages,
  }
}

export function projectConversationAgentView(
  transcript: Transcript,
  lifecycleEvents: ConversationLifecycleEvent[] = [],
  ledgerSessions: ConversationAgentSessionLedgerEntry[] = [],
  persistedActivityByExecution: ReadonlyMap<string, ConversationAgentActivityItem[]> = new Map(),
  todoSnapshotsBySession: ReadonlyMap<string, TodoStore.Snapshot> = new Map(),
  preparedExecutions: ConversationPreparedExecution[] = [],
): ConversationAgentView {
  const sorted = orderedTranscript(transcript)
  const view = projectOrderedConversation(sorted, ledgerSessions)
  const bySession = new Map<string, ConversationSessionView>()
  const projectedSessions = new Map(view.sessions.map((session) => [session.sessionID, session]))
  for (const session of ledgerSessions) {
    const projected = projectedSessions.get(session.sessionID)
    const agentID = projected ? projected.agentID : session.agentID
    applyLedgerSession(bySession, agentID === session.agentID ? session : { ...session, agentID })
  }
  for (const session of view.sessions) {
    const existing = bySession.get(session.sessionID)
    if (!existing) continue
    if (existing.agentID !== session.agentID) {
      throw new Error(
        `projectConversationAgentView: session ${session.sessionID} agentID drift: ${existing.agentID} -> ${session.agentID}`,
      )
    }
    existing.messageIDs = session.messageIDs
    existing.lastDisplayMessageID = session.lastDisplayMessageID
    existing.firstMessageTime = Math.min(existing.firstMessageTime, session.firstMessageTime)
    existing.lastMessageTime = Math.max(existing.lastMessageTime, session.lastMessageTime)
    existing.firstObservedAt = Math.min(existing.firstObservedAt ?? existing.firstMessageTime, session.firstMessageTime)
    existing.lastObservedAt = Math.max(existing.lastObservedAt ?? existing.lastMessageTime, session.lastMessageTime)
    if (
      session.inputPreview &&
      (!existing.inputPreview || session.inputPreview.observedAt >= existing.inputPreview.observedAt)
    ) {
      existing.inputPreview = session.inputPreview
    }
    if (!existing.parentSessionID && session.parentSessionID) existing.parentSessionID = session.parentSessionID
  }
  const transcriptByMessageID = new Map<string, Message.WithParts>()
  const transcriptExecutions = new Map<string, { agentID: string; messageIDs: Set<string> }>()
  const acceptingExecutionByInput = new Map<string, { sessionID: string; inputMessageID: string }>()
  for (const message of sorted) {
    const info = message.info
    transcriptByMessageID.set(info.id, message)
    const executionID = info.role === "assistant" ? info.parentID : info.id
    let execution = transcriptExecutions.get(executionID)
    if (!execution) {
      execution = { agentID: messageActorsFromInfo(info).sessionAgentID, messageIDs: new Set() }
      transcriptExecutions.set(executionID, execution)
    }
    execution.messageIDs.add(info.id)
    if (info.role !== "assistant") continue
    for (const id of Message.acceptedInputMessageIDs(info)) {
      execution.messageIDs.add(id)
      // The first actual reply owns an input's initial acceptance. Later Tool
      // steps and retries can carry the same immutable batch again.
      if (!acceptingExecutionByInput.has(id)) {
        acceptingExecutionByInput.set(id, { sessionID: info.sessionID, inputMessageID: info.parentID })
      }
    }
  }
  const executionSessions = new Map<string, ConversationSessionView>()
  const sessionsWithExecutions = new Set<string>()
  const ensureExecution = (
    input: ConversationPreparedExecution,
    initialStatus: ConversationAgentActivityStatus = "pending",
  ): ConversationSessionView | undefined => {
    const sessionID = String(input.sessionID || "")
    const inputMessageID = String(input.inputMessageID || "")
    const agentID = String(input.agent || "")
    const kind = String(input.kind || "")
    if (!sessionID || !inputMessageID || !agentID || !kind) {
      throw new Error("projectConversationAgentView: prepared execution has incomplete identity")
    }
    const base = bySession.get(sessionID)
    if (!base) return undefined
    sessionsWithExecutions.add(sessionID)
    const existing = executionSessions.get(inputMessageID)
    if (existing) {
      if (existing.sessionID !== sessionID) {
        throw new Error(`projectConversationAgentView: input message ${inputMessageID} belongs to multiple Sessions`)
      }
      if (existing.agentID !== agentID || existing.stage !== kind) {
        throw new Error(`projectConversationAgentView: execution ${inputMessageID} identity changed`)
      }
      return existing
    }
    const inputMessage = transcriptByMessageID.get(inputMessageID)
    const scopedMessageIDs = [...(transcriptExecutions.get(inputMessageID)?.messageIDs ?? [])]
      .map((id) => transcriptByMessageID.get(id))
      .filter((message): message is Message.WithParts => message?.info.sessionID === sessionID)
      .sort(conversationTranscriptMessageOrder)
      .map((message) => String(message.info.id))
    const observedAt = inputMessage
      ? Number(inputMessage.info?.time?.created || 0)
      : Number(input.preparedAt || base.firstMessageTime || 0)
    const execution: ConversationSessionView = {
      ...base,
      agentID,
      stage: kind,
      executionID: inputMessageID,
      inputMessageID,
      orderKey: inputMessage
        ? timelineMessageOrderKey(inputMessage)
        : timelineOrderKey({ domain: "message", time: observedAt, id: inputMessageID }),
      messageIDs: scopedMessageIDs,
      lastDisplayMessageID: scopedMessageIDs.includes(String(base.lastDisplayMessageID || ""))
        ? base.lastDisplayMessageID
        : scopedMessageIDs.at(-1),
      firstMessageTime: observedAt,
      lastMessageTime: observedAt,
      firstObservedAt: observedAt,
      lastObservedAt: observedAt,
      status: initialStatus,
      errorReason: undefined,
      inputPreview: inputMessage ? userMessageInputPreview(inputMessage) : undefined,
      activity: [],
    }
    executionSessions.set(inputMessageID, execution)
    return execution
  }
  for (const prepared of preparedExecutions) ensureExecution(prepared)
  // The task ledger is already in publication order. The session reader
  // appends the selected occurrence receipt after any historical task events.
  for (const event of lifecycleEvents) {
    if (event.type !== "agent.execution.lifecycle") continue
    const payload = lifecyclePayload(event)
    const sessionID = String(payload.sessionID || "")
    const inputMessageID = String(payload.inputMessageID || "")
    if (!sessionID || !inputMessageID) {
      throw new Error("projectConversationAgentView: execution lifecycle missing sessionID/inputMessageID")
    }
    const owner = bySession.get(sessionID)
    if (!owner) continue
    const observedAt = lifecycleObservedAt(event)
    const execution = ensureExecution({
      sessionID,
      inputMessageID,
      agent: String(payload.agentID || ""),
      kind: executionSessions.get(inputMessageID)?.stage ?? owner.stage,
      preparedAt: observedAt,
    })
    if (!execution || !shouldIncludeAgentStage(execution.stage)) continue
    applyObservedStatus(execution, payload.status, observedAt)
    if (!execution.parentSessionID && payload.parentSessionID) execution.parentSessionID = String(payload.parentSessionID)
  }
  // Prepared/lifecycle occurrences remain authoritative, including an earlier
  // failed execution whose input was accepted again. Only transcript-only
  // inputs resolve through their actual reply's acceptance batch.
  const messages = view.messages.map((message) => {
    if (executionSessions.has(message.inputMessageID)) return message
    const accepted = acceptingExecutionByInput.get(message.inputMessageID)
    return accepted?.sessionID === message.sessionID ? { ...message, inputMessageID: accepted.inputMessageID } : message
  })
  for (const message of messages) {
    if (executionSessions.has(message.inputMessageID)) continue
    const owner = bySession.get(message.sessionID)
    if (!owner) continue
    const input = transcriptByMessageID.get(message.inputMessageID)
    ensureExecution(
      {
        sessionID: message.sessionID,
        inputMessageID: message.inputMessageID,
        agent: transcriptExecutions.get(message.inputMessageID)!.agentID,
        kind: owner.stage,
        preparedAt: message.time,
      },
      input?.info?.role === "user" && input.info.pendingDelivery === true ? "pending" : "unobserved",
    )
  }
  for (const [sessionID, session] of bySession) {
    if (!sessionsWithExecutions.has(sessionID)) executionSessions.set(`precommit:${sessionID}`, session)
  }
  const transcriptActivityByMessageID = new Map<string, ConversationAgentActivityItem[]>()
  for (const message of sorted) {
    // Input is already represented by inputPreview and the complete transcript.
    // Activity has the same assistant-output ownership as live Part updates.
    if (message?.info?.role !== "assistant") continue
    const sessionID = String(message?.info?.sessionID || "")
    if (!sessionID) continue
    const activity = (Array.isArray(message?.parts) ? message.parts : [])
      .map(projectConversationAgentActivityPart)
      .filter((item): item is ConversationAgentActivityItem => !!item)
    if (activity.length === 0) continue
    transcriptActivityByMessageID.set(String(message.info.id), activity)
  }
  const latestExecutionBySession = new Map<string, ConversationSessionView>()
  for (const session of executionSessions.values()) {
    const current = latestExecutionBySession.get(session.sessionID)
    if (!current || compareTimelineOrderKeys(session.orderKey, current.orderKey) > 0) {
      latestExecutionBySession.set(session.sessionID, session)
    }
  }
  for (const session of executionSessions.values()) {
    const exactTranscriptActivity = session.messageIDs.flatMap(
      (messageID) => transcriptActivityByMessageID.get(messageID) ?? [],
    )
    const isLatestExecution = latestExecutionBySession.get(session.sessionID)?.executionID === session.executionID
    const activityExecutionID = session.executionID ?? `precommit:${session.sessionID}`
    const source = persistedActivityByExecution.get(activityExecutionID) ?? exactTranscriptActivity
    const byID = new Map(source.map((item) => [item.id, item]))
    session.activity = conversationActivityWindow([...byID.values()]
      .sort((left, right) => compareTimelineOrderKeys(left.orderKey, right.orderKey))
    )
    const todoSnapshot = isLatestExecution ? todoSnapshotsBySession.get(session.sessionID) : undefined
    session.todos = todoSnapshot?.todos ?? []
    session.todoUpdatedAt = todoSnapshot?.updatedAt ?? 0
  }
  const sessions = [...executionSessions.values()].sort((left, right) => {
    return compareTimelineOrderKeys(left.orderKey, right.orderKey)
  })
  const sessionIDs = new Set(sessions.map((session) => session.sessionID))
  return {
    topLevelExecutionIDs: sessions
      .filter(
        (session): session is ConversationSessionView & { executionID: string } =>
          session.placement === "top_level" && Boolean(session.executionID),
      )
      .map((session) => session.executionID),
    sessions,
    messages: messages.filter((message) => sessionIDs.has(message.sessionID)),
  }
}

/** A history page supplies occurrence identities only for the requested slice.
 * Session-wide Todos and unrelated precommit rows belong to the current tail. */
export function projectHistoryAgentView(
  transcript: Transcript,
  events: ConversationLifecycleEvent[],
  sessions: ConversationAgentSessionLedgerEntry[],
) {
  const owners = new Set(transcript.map(message => message.info.sessionID))
  const agents = projectConversationAgentView(transcript, events, sessions.filter(row => owners.has(row.sessionID)))
  return { ...agents, sessions: agents.sessions.filter(row => !!row.executionID) }
}
