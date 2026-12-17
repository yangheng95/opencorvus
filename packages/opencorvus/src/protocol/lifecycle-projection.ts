import {
  executionIdentities,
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
