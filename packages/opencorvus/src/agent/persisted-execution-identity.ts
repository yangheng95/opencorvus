import { Database, eq } from "@/storage/db"
import { MessageStore } from "@/session/message-store"
import { SessionTable } from "@/session/session.sql"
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
  return executionIdentities(input.sessionID, [input.inputMessageID])[0]!
}

export function executionIdentityForSession(session: NonNullable<ReturnType<typeof readExecutionSession>>, inputMessageID: string) {
  return executionIdentities(session, [inputMessageID])[0]!
}

export function executionIdentities(
  owner: string | NonNullable<ReturnType<typeof readExecutionSession>>,
  inputs: readonly string[],
) {
  const session = typeof owner === "string" ? readExecutionSession(owner) : owner
  if (!session) throw new Error(`Execution identity ${owner} requires a persisted Session`)
  const byID = Database.use(db => MessageStore.inputRowsByIDInTransaction(db, inputs))
  const descriptors = WorkerTurnDescriptor.forMessageAuthorities(session.id, inputs)
  return inputs.map(id => {
    const message = byID.get(id)
    if (!message || message.sessionID !== session.id || message.data.role !== "user") {
      throw new Error(`Execution identity ${session.id}/${id} requires its durable user Message`)
    }
    const descriptor = descriptors.get(id)
    const agentID = persistedSessionAgentID({
      sessionID: session.id,
      sessionKind: session.kind,
      metadata: session.metadata,
      projectedIdentity: descriptor?.payload.identity,
      inputAgentID: message.data.agent,
    })
    // A root Session is the control inbox. Its user messages address another Agent.
    if (session.kind !== "root" && message.data.agent !== agentID) {
      throw new Error(`Execution identity ${session.id}/${id} target ${message.data.agent} differs from owner ${agentID}`)
    }
    return {
      agentID,
      kind: session.kind,
      parentID: session.parentID,
      inputCreated: message.timeCreated,
      preparedAt: descriptor?.time.created,
    }
  })
}
