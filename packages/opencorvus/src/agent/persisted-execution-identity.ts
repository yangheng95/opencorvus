import { Database, eq } from "@/storage/db"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { persistedSessionAgentID } from "./persisted-session-identity"
import { WorkerTurnDescriptor } from "./worker-turn-descriptor"
import { RuntimeTemplateRegistry } from "./runtime-template-registry"

export function readExecutionSession(sessionID: string) {
  return Database.use((db) =>
    db
      .select({
        id: SessionTable.id,
        kind: SessionTable.kind,
        parentID: SessionTable.parent_id,
        metadata: SessionTable.metadata,
        timeCreated: SessionTable.time_created,
      })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID))
      .get(),
  )
}

/** Session-level notifications have no execution input. */
export function sessionNotificationAgentID(session: NonNullable<ReturnType<typeof readExecutionSession>>) {
  return persistedSessionAgentID({
    sessionID: session.id,
    sessionKind: session.kind,
    metadata: session.metadata,
    projectedIdentity: RuntimeTemplateRegistry.isWorkerSessionKind(session.kind)
      ? WorkerTurnDescriptor.latestForSession(session.id)?.payload.identity
      : undefined,
  })
}

/** Resolve an occurrence from its own persisted input, never the latest turn. */
export function persistedExecutionIdentity(input: { sessionID: string; inputMessageID: string }) {
  const session = readExecutionSession(input.sessionID)
  if (!session) throw new Error(`Execution identity ${input.sessionID} requires a persisted Session`)
  return executionIdentityForSession(session, input.inputMessageID)
}

export function executionIdentityForSession(session: NonNullable<ReturnType<typeof readExecutionSession>>, inputMessageID: string) {
  const input = { sessionID: session.id, inputMessageID }
  const message = Database.use((db) =>
    db
      .select({ sessionID: MessageTable.session_id, data: MessageTable.data, created: MessageTable.time_created })
      .from(MessageTable)
      .where(eq(MessageTable.id, input.inputMessageID))
      .get(),
  )
  if (!message || message.sessionID !== input.sessionID || message.data.role !== "user") {
    throw new Error(`Execution identity ${input.sessionID}/${input.inputMessageID} requires its durable user Message`)
  }
  const descriptor = WorkerTurnDescriptor.findForMessageAuthority(input)
  const agentID = persistedSessionAgentID({
    sessionID: input.sessionID,
    sessionKind: session.kind,
    metadata: session.metadata,
    projectedIdentity: descriptor?.payload.identity,
    inputAgentID: message.data.agent,
  })
  // A root Session is the control inbox; its user messages address another Agent.
  if (session.kind !== "root" && message.data.agent !== agentID) {
    throw new Error(
      `Execution identity ${input.sessionID}/${input.inputMessageID} target ${message.data.agent} differs from owner ${agentID}`,
    )
  }
  return {
    agentID,
    kind: session.kind,
    parentID: session.parentID,
    inputCreated: message.created,
    preparedAt: descriptor?.time.created,
  }
}
