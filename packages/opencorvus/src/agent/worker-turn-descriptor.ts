import z from "zod"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { Identifier } from "@/id/id"
import { SessionTable, WorkerTurnDescriptorTable } from "@/session/session.sql"
import { ProjectedAgentWorkScope } from "./projected-agent-work-scope"
import { materializeProjectedWorkerBinding, type ProjectedWorkerBinding } from "./projected-worker-binding"
import {
  findWorkerTurnDescriptorForDispatchInTransaction,
  parsePersistedWorkerTurnDescriptor,
  WorkerTurnDescriptorPayloadSchema,
  workerTurnDescriptorHash,
  workerTurnDescriptorInfoFromRow,
  type WorkerTurnDescriptorPayload,
} from "./worker-turn-descriptor-facts"

export namespace WorkerTurnDescriptor {
  export const Payload = WorkerTurnDescriptorPayloadSchema
  export type Payload = WorkerTurnDescriptorPayload

  export const Info = z
    .object({
      id: z.string(),
      sessionID: z.string(),
      hash: z.string(),
      payload: Payload,
      time: z.object({
        created: z.number(),
        updated: z.number(),
      }),
    })
    .strict()
  export type Info = z.infer<typeof Info>

  export function settlementEvidence(descriptor: Info) {
    return {
      descriptorID: descriptor.id,
      descriptorHash: descriptor.hash,
      inputMessageID: descriptor.payload.messageAuthority.user_message_id,
      currentDispatchID: descriptor.payload.dispatchTurn?.current_dispatch_id,
    }
  }

  export function hash(payload: Payload): string {
    return workerTurnDescriptorHash(payload)
  }

  export function parsePersisted(input: { id: string; agentIndex: string; hash: string; payload: unknown }): Payload {
    return parsePersistedWorkerTurnDescriptor(input)
  }

  function fromRow(row: typeof WorkerTurnDescriptorTable.$inferSelect): Info {
    return workerTurnDescriptorInfoFromRow(row)
  }

  export function prepare(input: { sessionID: string; payload: Payload }): Info {
    const now = Date.now()
    const parsed = Payload.parse(input.payload)
    return Info.parse({
      id: Identifier.ascending("worker_turn_descriptor"),
      sessionID: input.sessionID,
      hash: hash(parsed),
      payload: parsed,
      time: { created: now, updated: now },
    })
  }

  export function persistPrepared(input: { descriptor: Info; onPersisted?: (descriptor: Info) => void }): Info {
    const descriptor = Info.parse(input.descriptor)
    const parsed = Payload.parse(descriptor.payload)
    if (descriptor.hash !== hash(parsed)) {
      throw new Error(`Prepared worker turn descriptor ${descriptor.id} hash does not match its payload`)
    }
    Database.transaction((db) => {
      const session = db
        .select({ projectID: SessionTable.project_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, descriptor.sessionID))
        .get()
      if (!session)
        throw new Error(`Worker turn descriptor ${descriptor.id} Session ${descriptor.sessionID} is missing`)
      const row = {
        id: descriptor.id,
        task_id: parsed.lifecycle.taskID,
        project_id: session.projectID,
        session_id: descriptor.sessionID,
        hash: descriptor.hash,
        agent: parsed.identity.agentID,
        payload: parsed,
        time_created: descriptor.time.created,
        time_updated: descriptor.time.updated,
      } satisfies typeof WorkerTurnDescriptorTable.$inferInsert
      db.insert(WorkerTurnDescriptorTable).values(row).run()
      input.onPersisted?.(descriptor)
    })
    return descriptor
  }

  export function create(input: {
    sessionID: string
    payload: Payload
    onPersisted?: (descriptor: Info) => void
  }): Info {
    return persistPrepared({
      descriptor: prepare(input),
      onPersisted: input.onPersisted,
    })
  }

  export function latestForSession(sessionID: string): Info | undefined {
    return Database.use((db) => latestForSessionInDatabase(db, sessionID))
  }

  export function latestForSessionInDatabase(db: Database.TxOrDb, sessionID: string): Info | undefined {
    const row = db
      .select()
      .from(WorkerTurnDescriptorTable)
      .where(eq(WorkerTurnDescriptorTable.session_id, sessionID))
      .orderBy(desc(WorkerTurnDescriptorTable.time_created), desc(WorkerTurnDescriptorTable.id))
      .get()
    return row ? fromRow(row) : undefined
  }

  export function listForTask(taskID: string): Info[] {
    return Database.use((db) =>
      db
        .select()
        .from(WorkerTurnDescriptorTable)
        .where(eq(WorkerTurnDescriptorTable.task_id, taskID))
        .orderBy(WorkerTurnDescriptorTable.time_created, WorkerTurnDescriptorTable.id)
        .all()
        .map(fromRow),
    )
  }

  export function findForDispatch(input: { sessionID: string; dispatchID: string }): Info | undefined {
    return Database.use((db) => findForDispatchInDatabase(db, input))
  }

  export function findForDispatchInDatabase(
    db: Database.TxOrDb,
    input: { sessionID: string; dispatchID: string },
  ): Info | undefined {
    return findWorkerTurnDescriptorForDispatchInTransaction(db, input)
  }

  export function findForMessageAuthority(input: { sessionID: string; inputMessageID: string }): Info | undefined {
    return forMessageAuthorities(input.sessionID, [input.inputMessageID]).get(input.inputMessageID)
  }

  export function forMessageAuthorities(sessionID: string, inputIDs: readonly string[]) {
    const rows = Database.use((db) =>
      db
        .select()
        .from(WorkerTurnDescriptorTable)
        .where(
          and(
            eq(WorkerTurnDescriptorTable.session_id, sessionID),
            sql`json_extract(${WorkerTurnDescriptorTable.payload}, '$.messageAuthority.user_message_id')
              IN (SELECT value FROM json_each(${JSON.stringify(inputIDs)}))`,
          ),
        )
        .all(),
    )
    const result = new Map<string, Info>()
    for (const [id, matches] of Map.groupBy(rows.map(fromRow), (row) => row.payload.messageAuthority.user_message_id)) {
      if (matches.length > 1) throw new Error(`Session ${sessionID} input message ${id} has ${matches.length} Worker Turn descriptors`)
      result.set(id, matches[0]!)
    }
    return result
  }

  export function latestProjectedBindingForSession(input: {
    sessionID: string
    taskID: string
    sessionKind: string
  }): { descriptor: Info; binding: ProjectedWorkerBinding } | undefined {
    return Database.use((db) => latestProjectedBindingForSessionInDatabase(db, input))
  }

  export function latestProjectedBindingForSessionInDatabase(
    db: Database.TxOrDb,
    input: { sessionID: string; taskID: string; sessionKind: string },
  ): { descriptor: Info; binding: ProjectedWorkerBinding } | undefined {
    const descriptor = latestForSessionInDatabase(db, input.sessionID)
    if (!descriptor) return undefined
    if (descriptor.payload.lifecycle.taskID !== input.taskID) {
      throw new Error(
        `Worker turn descriptor ${descriptor.id} task mismatch for ${input.sessionID}: expected ${input.taskID}, found ${descriptor.payload.lifecycle.taskID}`,
      )
    }
    if (descriptor.payload.identity.sessionKind !== input.sessionKind) {
      throw new Error(
        `Worker turn descriptor ${descriptor.id} session kind mismatch for ${input.sessionID}: expected ${input.sessionKind}, found ${descriptor.payload.identity.sessionKind}`,
      )
    }
    return {
      descriptor,
      binding: materializeProjectedWorkerBinding({
        identity: descriptor.payload.identity,
        expertSquadID: descriptor.payload.expertSquadID,
        workerTurnDescriptorID: descriptor.id,
        workerTurnDescriptorHash: descriptor.hash,
      }),
    }
  }

  export function get(input: { id: string; sessionID: string }): Info | undefined {
    return Database.use((db) => getInDatabase(db, input))
  }

  export function getInDatabase(
    db: Database.TxOrDb,
    input: { id: string; sessionID: string },
  ): Info | undefined {
    const row = db
      .select()
      .from(WorkerTurnDescriptorTable)
      .where(
        and(
          eq(WorkerTurnDescriptorTable.id, input.id),
          eq(WorkerTurnDescriptorTable.session_id, input.sessionID),
        ),
      )
      .get()
    return row ? fromRow(row) : undefined
  }
}
