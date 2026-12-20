import { normalizeAgentRole } from "../../utils/message"
import { type SessionTerminalReason, type CardStatus, type CardNode } from "../../store/card-tree"
import { type TerminalCardProjection } from "./contracts"
import {
  messagePartHasDisplayContent,
  isCardBodyMessagePart,
  conversationMessageHasDisplayContent,
} from "../../utils/message-part"
import { stageAccent } from "../../utils/card-color"
import { type MessageOrigin, conversationMessageDisplayStage } from "../../utils/message-origin"

/** Raw i18n key for a role/stage, normalized so that backend variants
 *  ("frontend_design", "frontend_design", "frontend-design") all resolve
 *  to the same canonical key (`chat.role.frontend-design`). The key is
 *  stored on the card; CardHeader calls `t()` at render time, keeping
 *  titles reactive to locale switches. */
export function roleTitleKey(name: string): string {
  return `chat.role.${normalizeAgentRole(name)}`
}

// ── Internal indices ──

export function finitePositiveNumber(value: unknown): number {
  const n = Number(value ?? 0)
  return Number.isFinite(n) && n > 0 ? n : 0
}

const terminalCardProjectionByReason = {
  completed: { cardStatus: "completed", terminalReason: "completed" },
  coordinated: { cardStatus: "completed", terminalReason: "coordinated" },
  error: { cardStatus: "error", terminalReason: "error" },
  aborted: { cardStatus: "completed", terminalReason: "aborted" },
} satisfies Record<SessionTerminalReason, TerminalCardProjection>

// ── Helpers ──

export function propsOf(event: any): Record<string, any> {
  const p = event?.properties
  const base =
    p && typeof p === "object" && !Array.isArray(p)
      ? p
      : event?.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
        ? event.payload
        : {}
  // Protocol envelopes own Task and Session identity: EngineProtocol.emit
  // moves `taskID`/`sessionID` out of the payload into the aggregate tuple,
  // which reaches the overlay as `task_id`/`session_id`. Republish both under
  // their payload names so handlers read one identity, not two shapes.
  const envelopeTaskID = typeof event?.task_id === "string" ? event.task_id : ""
  const envelopeSessionID = typeof event?.session_id === "string" ? event.session_id : ""
  if (!envelopeTaskID && !envelopeSessionID) return base
  const normalized = { ...base }
  if (envelopeTaskID) {
    const payloadTaskID = typeof base.taskID === "string" ? base.taskID : ""
    if (payloadTaskID && payloadTaskID !== envelopeTaskID) {
      throw new Error(`protocol event task identity conflict: envelope=${envelopeTaskID} payload=${payloadTaskID}`)
    }
    normalized.taskID = envelopeTaskID
  }
  if (envelopeSessionID) {
    const payloadSessionID = typeof base.sessionID === "string" ? base.sessionID : ""
    if (payloadSessionID && payloadSessionID !== envelopeSessionID) {
      throw new Error(
        `protocol event session identity conflict: envelope=${envelopeSessionID} payload=${payloadSessionID}`,
      )
    }
    normalized.sessionID = envelopeSessionID
  }
  return normalized
}

/** Dedicated, message-turn-less card id. Only the integrity review uses
 *  this form: integrity is a real session but its reasoning/verdict reach
 *  the overlay through `integrity.review.*` events (NOT `message.updated`),
 *  so there is no durable messageID to scope a turn card by. The card is
 *  single per integrity session, which is the desired display anyway. */
export function sessionCardID(stage: string, sid: string): string {
  return `${stage}:session:${sid}`
}

/** Stable top-level message segment card id. A runtime session can produce
 *  many real `message.updated` rows; adjacent compatible rows share the
 *  first message's card identity, while non-adjacent rows get their own
 *  segment card. Sorting is by backend `CardNode.orderKey`, never by id. */
export function messageTurnCardID(stage: string, sid: string, messageID: string): string {
  return `${stage}:session:${sid}:message:${messageID}`
}

export function occurrenceCardID(stage: string, sid: string, inputMessageID: string): string {
  return `${stage}:session:${sid}:occurrence:${inputMessageID}`
}

export function isUserStage(stage: string): boolean {
  return normalizeAgentRole(stage) === "user"
}

export function initialSessionCardStatus(stage: string): CardStatus {
  return isUserStage(stage) ? "completed" : "running"
}

export function conversationPartHasDisplay(part: any): boolean {
  return messagePartHasDisplayContent(part)
}

export function conversationPartIsProjectable(part: any): boolean {
  return isCardBodyMessagePart(part)
}

export const transcriptMessageHasDisplay = conversationMessageHasDisplayContent

export function createSessionCardNode(
  cardID: string,
  stage: string,
  agentID: string | undefined,
  orderKey: string,
  time: number,
  sessionID: string,
  messageID: string,
  parts: any[] = [],
  childIDs: string[] = [],
  parentSessionID = "",
  author?: string,
): CardNode {
  const userStage = isUserStage(stage)
  const exactAgentID = agentID?.trim()
  if (!userStage && !exactAgentID) {
    throw new Error(`agent session card ${cardID} missing exact agentID`)
  }
  return {
    id: cardID,
    kind: userStage ? "message" : "agent",
    role: userStage ? "user" : undefined,
    sessionID,
    author,
    parentSessionID: parentSessionID || undefined,
    ...(!userStage ? { agentID: exactAgentID } : {}),
    ...(messageID ? { messageID } : {}),
    stage,
    accent: !userStage && stage ? stageAccent(stage) : undefined,
    status: initialSessionCardStatus(stage),
    title: userStage ? roleTitleKey("user") : stage ? roleTitleKey(stage) : "chat.role.assistant",
    round: userStage ? undefined : 0,
    parts,
    childIDs,
    orderKey,
    time,
  }
}

export function interactionCardID(messageID: string): string {
  return `interaction-card:${messageID}`
}

export function requirePositiveNumber(value: unknown, label: string): number {
  const number = Number(value)
  if (Number.isFinite(number) && number > 0) return number
  throw new Error(`${label} must be positive`)
}

/** Map a SessionStatus.Info bus payload onto a CardStatus.
 *  streaming / retry → running (spinner ON, the card is actively working)
 *  idle              → idle (no spinner, "between turns / awaiting input")
 *  terminal.completed → completed
 *  terminal.error → error
 *  terminal.aborted  → completed + terminalReason=aborted (badge renders as
 *                      cancelled, while the card is still non-error terminal) */
export function terminalCardProjection(status: any): TerminalCardProjection {
  const reason = String(status?.reason || "")
  if (!Object.prototype.hasOwnProperty.call(terminalCardProjectionByReason, reason)) {
    throw new Error(`agent.execution.lifecycle unknown terminal reason: ${JSON.stringify(status)}`)
  }
  return terminalCardProjectionByReason[reason as SessionTerminalReason]
}

export function mapSessionStatusToCardStatus(status: any): CardStatus | undefined {
  const t = String(status?.type || "")
  if (t === "streaming" || t === "retry") return "running"
  if (t === "idle") return "idle"
  if (t === "terminal") return terminalCardProjection(status).cardStatus
  return undefined
}

export function eventEmittedAt(event: any, context?: string): number {
  const emittedAt = Number(event?.emittedAt || event?.emitted_at || event?.timestamp || 0)
  if (Number.isFinite(emittedAt) && emittedAt > 0) return emittedAt
  const eventType = context || String(event?.type || "event")
  throw new Error(`${eventType} missing emittedAt/timestamp; server emitter is the single source of truth`)
}

// ── Session & part bookkeeping ──

export function deriveRuntimeSessionStage(channelInput: unknown): string {
  const channel = String(channelInput || "").trim()
  if (!channel) throw new Error("tree-writer: message is missing channel")
  if (channel === "main") return "user"
  if (channel === "filtered") throw new Error("tree-writer: retired hidden message channel is invalid")
  return channel
}

export function deriveSessionStage(origin: MessageOrigin): string {
  // Bridge channel owns the receiving Session; persisted author owns the
  // participant. The shared projection keeps main input and human authors
  // user-owned while agent-authored handoffs retain the receiving channel.
  return conversationMessageDisplayStage(origin)
}

export function requireCanonicalMessageAgentID(
  value: unknown,
  origin: { role: string; author: string },
  messageID: string,
): string {
  const agentID = String(value || "").trim()
  if (!agentID) {
    throw new Error(`tree-writer: message ${messageID} missing canonical agentID`)
  }
  if (origin.role !== "user" && origin.author !== agentID) {
    throw new Error(
      `tree-writer: message ${messageID} author ${origin.author} does not match canonical agentID ${agentID}`,
    )
  }
  return agentID
}

export function requireMessageOrigin(
  info: any,
  messageID: string,
): {
  role: string
  author: string
  channel: string
  source: string
} {
  const role = String(info?.role || "").trim()
  const author = String(info?.author || "").trim()
  const channel = String(info?.channel || "").trim()
  if (!role || !author || !channel) {
    throw new Error(
      `tree-writer: message ${messageID} missing role/author/channel; backend bridge must preserve persisted origin`,
    )
  }
  if (typeof info?.originSource !== "string") {
    throw new Error(
      `tree-writer: message ${messageID} missing originSource; backend bridge must normalize persisted source`,
    )
  }
  const source = info.originSource.trim()
  const persistedSource = info?.extra?.source
  if (persistedSource !== undefined && String(persistedSource).trim() !== source) {
    throw new Error(`tree-writer: message ${messageID} originSource conflicts with persisted extra.source`)
  }
  return { role, author, channel, source }
}

export function displayRoleForResolvedRole(resolvedRole: string): string {
  return resolvedRole
}
