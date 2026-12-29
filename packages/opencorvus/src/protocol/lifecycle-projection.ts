import {
  executionIdentities,
  executionIdentityForSession,
  readExecutionSession,
  sessionNotificationAgentID,
} from "@/agent/persisted-execution-identity"
import { MessageStore } from "@/session/message-store"
import { Database } from "@/storage/db"
import { timelineOrderKey } from "@/timeline/order"

function routingFields(session: { kind: string; parentID: string | null }, agentID: string) {
  return {
    channel: session.kind === "root" ? "main" : session.kind,
    agentID,
    ...(session.kind === "root" ? {} : { resolvedRole: agentID }),
    ...(session.parentID ? { parentSessionID: session.parentID } : {}),
  }
}

function errorInputMessageID(properties: Record<string, unknown>, sessionID: string) {
  const occurrence = properties.failureOccurrence
  const messageID = occurrence && typeof occurrence === "object" && "assistant_message_id" in occurrence
    ? occurrence.assistant_message_id
    : properties.messageID
  if (typeof messageID === "string" && messageID) {
    const message = MessageStore.info({ sessionID, messageID })
    return message.role === "assistant" ? message.parentID : message.id
  }
  if (typeof properties.inputMessageID === "string" && properties.inputMessageID) return properties.inputMessageID

  // A physical request can also be a helper call with its own non-message ID.
  const request = properties.streamRequest
  if (request && typeof request === "object" && "requestID" in request && typeof request.requestID === "string") {
    const id = request.requestID
    const row = Database.use(db => MessageStore.inputRowsByIDInTransaction(db, [id]).get(id))
    if (row?.sessionID === sessionID && row.data.role === "user") return id
  }
}

export function projectSessionErrorEvent(properties: Record<string, unknown>, sessionID: string) {
  const session = readExecutionSession(sessionID)
  if (!session) throw new Error(`Session error requires a persisted Session ${sessionID}`)
  const inputMessageID = errorInputMessageID(properties, sessionID)
  const agentID = inputMessageID
    ? executionIdentityForSession(session, inputMessageID).agentID
    : sessionNotificationAgentID(session)
  return {
    orderKey: timelineOrderKey({ domain: "session", time: session.timeCreated, id: sessionID }),
    payload: { ...properties, ...routingFields(session, agentID) },
  }
}

/** Derive routing and timeline position from the same persisted execution input. */
export function projectLifecycleEvent(properties: Record<string, unknown>, sessionID: string) {
  return projectLifecycleEvents([properties], sessionID)[0]!
}

export function projectLifecycleEvents(events: readonly Record<string, unknown>[], sessionID: string) {
  const inputs = events.map(({ inputMessageID }) => {
    if (typeof inputMessageID !== "string" || !inputMessageID) {
      throw new Error(`lifecycle projection: session ${sessionID} has no input message identity`)
    }
    return inputMessageID
  })
  return executionIdentities(sessionID, inputs).map((session, index) => {
    const orderKey = timelineOrderKey({ domain: "session", time: session.inputCreated, id: inputs[index]! })
    return {
      orderKey,
      payload: { ...events[index], ...routingFields(session, session.agentID), sessionID, orderKey },
    }
  })
}
