import { Database, and, eq, sql } from "@/storage/db"
import { MessageStore } from "@/session/message-store"
import { Message } from "@/session/message"
import { MessageTable, SessionTable, WorkerTurnDescriptorTable } from "@/session/session.sql"
import { workerTurnDescriptorInfoFromRow } from "./worker-turn-descriptor-facts"
import { persistedSessionAgentID } from "./persisted-session-identity"
import { WorkerTurnDescriptor } from "./worker-turn-descriptor"
import { RuntimeTemplateRegistry } from "./runtime-template-registry"

type Reply = Pick<Message.Assistant, "sessionID" | "parentID" | "acceptedInputMessageIDs">
type ReplyBinding =
  | { descriptor: WorkerTurnDescriptor.Info }
  | { reason: "assistant_parent_missing" | "assistant_input_missing" | "worker_descriptor_reference_missing" }
  | { reason: "worker_descriptor_invalid" | "worker_descriptor_ambiguous"; error: string; descriptorID?: string }

/** The dispatch may precede the tail input. Verify its message-bound reference once per input. */
export function workerReplyBindings(replies: readonly Reply[]): ReplyBinding[] {
  if (!replies.length) return []
  const batches = replies.map(Message.acceptedInputMessageIDs)
  const ids = [...new Set(batches.flat())]
  const ref = sql`json_extract(${MessageTable.data}, '$.extra.workerTurnDescriptor.id')`
  const rows = Database.use(db => db.select({
    id: MessageTable.id,
    sessionID: MessageTable.session_id,
    hasRef: sql<number>`json_type(${MessageTable.data}, '$.extra.workerTurnDescriptor') IS NOT NULL`,
    descriptorID: ref,
    hash: sql`json_extract(${MessageTable.data}, '$.extra.workerTurnDescriptor.hash')`,
    descriptor: WorkerTurnDescriptorTable,
  }).from(MessageTable)
    .leftJoin(WorkerTurnDescriptorTable, and(
      eq(WorkerTurnDescriptorTable.id, ref),
      eq(WorkerTurnDescriptorTable.session_id, MessageTable.session_id),
    ))
    .where(and(
      sql`${MessageTable.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
      sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
    )).all())
  type Input = { sessionID: string; binding?: ReplyBinding }
  const inputs = new Map<string, Input>()
  for (const row of rows) {
    const input: Input = { sessionID: row.sessionID }
    inputs.set(row.id, input)
    if (!row.hasRef) continue
    const descriptorID = typeof row.descriptorID === "string" ? row.descriptorID : undefined
    try {
      if (!descriptorID || !row.descriptor) throw new Error(`Missing worker descriptor for input ${row.id}`)
      const descriptor = workerTurnDescriptorInfoFromRow(row.descriptor)
      if (descriptor.hash !== row.hash) throw new Error(`descriptor ${descriptor.id} hash does not match input ${row.id}`)
      if (descriptor.payload.messageAuthority.user_message_id !== row.id) {
        throw new Error(`descriptor ${descriptor.id} does not belong to input ${row.id}`)
      }
      input.binding = { descriptor }
    } catch (error) {
      input.binding = {
        reason: "worker_descriptor_invalid",
        descriptorID,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
  return batches.map((batch, index) => {
    const reply = replies[index]!
    let binding: ReplyBinding | undefined
    for (const id of batch) {
      const input = inputs.get(id)
      if (input?.sessionID !== reply.sessionID) {
        return { reason: id === reply.parentID ? "assistant_parent_missing" : "assistant_input_missing" }
      }
      if (!input.binding) continue
      if (binding) return { reason: "worker_descriptor_ambiguous", error: "Multiple accepted inputs carry worker descriptors" }
      binding = input.binding
    }
    return binding ?? { reason: "worker_descriptor_reference_missing" }
  })
}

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
    return executionIdentityFromFacts(session, id, message, descriptors.get(id))
  })
}

/** Both single-session reads and task-wide joins verify the same durable input. */
export function executionIdentityFromFacts(
  session: { id: string; kind: typeof SessionTable.$inferSelect.kind; parentID?: string | null; metadata?: unknown },
  id: string,
  message: { sessionID: string; timeCreated: number; data: { role: string; agent: string } } | undefined,
  descriptor: WorkerTurnDescriptor.Info | undefined,
) {
  if (!message || message.sessionID !== session.id || message.data.role !== "user") {
    throw new Error(`Execution identity ${session.id}/${id} requires its durable user Message`)
  }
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
    parentID: session.parentID ?? null,
    inputCreated: message.timeCreated,
    preparedAt: descriptor?.time.created,
  }
}
