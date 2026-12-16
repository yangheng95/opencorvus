import {
  persistedExecutionIdentity,
  readExecutionSession,
  sessionNotificationAgentID,
} from "@/agent/persisted-execution-identity"

function routingFields(session: { kind: string; parentID: string | null }, agentID: string) {
  return {
    channel: session.kind === "root" ? "main" : session.kind,
    agentID,
    ...(session.kind === "root" ? {} : { resolvedRole: agentID }),
    ...(session.parentID ? { parentSessionID: session.parentID } : {}),
  }
}

export function projectSessionErrorProperties(properties: Record<string, unknown>, sessionID: string) {
  const session = readExecutionSession(sessionID)
  if (!session) throw new Error(`Session error requires a persisted Session ${sessionID}`)
  return { ...properties, ...routingFields(session, sessionNotificationAgentID(session)) }
}

/** The sole read-time projection for one persisted execution occurrence.
 * Durable protocol payloads retain only occurrence facts; Session routing is
 * derived from the envelope and the descriptor for this exact input Message. */
export function projectLifecycleProperties(
  properties: Record<string, unknown>,
  sessionID: string,
  input: { orderKey: string },
): Record<string, unknown> {
  const inputMessageID = typeof properties.inputMessageID === "string" ? properties.inputMessageID.trim() : ""
  if (!inputMessageID) throw new Error(`lifecycle projection: session ${sessionID} has no input message identity`)
  const session = persistedExecutionIdentity({ sessionID, inputMessageID })
  const providedOrderKey = typeof properties.orderKey === "string" ? properties.orderKey.trim() : ""
  if (providedOrderKey && providedOrderKey !== input.orderKey) {
    throw new Error(`lifecycle projection: session ${sessionID} orderKey drift between payload and envelope`)
  }
  return {
    ...properties,
    ...routingFields(session, session.agentID),
    sessionID,
    orderKey: input.orderKey,
  }
}
