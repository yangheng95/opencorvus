import {
  persistedExecutionIdentity,
  readExecutionSession,
  sessionNotificationAgentID,
} from "@/agent/persisted-execution-identity"
import { timelineOrderKey } from "@/timeline/order"

function routingFields(session: { kind: string; parentID: string | null }, agentID: string) {
  return {
    channel: session.kind === "root" ? "main" : session.kind,
    agentID,
    ...(session.kind === "root" ? {} : { resolvedRole: agentID }),
    ...(session.parentID ? { parentSessionID: session.parentID } : {}),
  }
}

export function projectSessionErrorEvent(properties: Record<string, unknown>, sessionID: string) {
  const session = readExecutionSession(sessionID)
  if (!session) throw new Error(`Session error requires a persisted Session ${sessionID}`)
  return {
    orderKey: timelineOrderKey({ domain: "session", time: session.timeCreated, id: sessionID }),
    payload: { ...properties, ...routingFields(session, sessionNotificationAgentID(session)) },
  }
}

/** Derive routing and timeline position from the same persisted execution input. */
export function projectLifecycleEvent(properties: Record<string, unknown>, sessionID: string) {
  const inputMessageID = properties.inputMessageID
  if (typeof inputMessageID !== "string" || !inputMessageID) {
    throw new Error(`lifecycle projection: session ${sessionID} has no input message identity`)
  }
  const session = persistedExecutionIdentity({ sessionID, inputMessageID })
  const orderKey = timelineOrderKey({ domain: "session", time: session.inputCreated, id: inputMessageID })
  return {
    orderKey,
    payload: { ...properties, ...routingFields(session, session.agentID), sessionID, orderKey },
  }
}
