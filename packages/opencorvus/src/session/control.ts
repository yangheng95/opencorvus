import z from "zod"
import { alias } from "drizzle-orm/sqlite-core"
import { Database, and, asc, desc, eq, getColumns, inArray, isNull, sql, type SQL } from "@/storage/db"
import { Identifier } from "@/id/id"
import { SessionEventLog } from "./event-log"
import { sessionControlKinds, SessionControlEventTable as Receipt, SessionControlRecordTable as Request } from "./session.sql"
import { isDeepStrictEqual } from "node:util"
import { assertControlLeaseInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"

export namespace SessionControl {
  const PersistedPayload = z.record(z.string(), z.json())

  export const Kind = z.enum(sessionControlKinds)
  export type Kind = z.infer<typeof Kind>

  export const Status = z.enum(["pending", "consumed", "failed"])
  export type Status = z.infer<typeof Status>

  export const Record = z.object({
    id: z.string(),
    sessionID: z.string(),
    kind: Kind,
    status: Status,
    owner: z.string().optional(),
    payload: PersistedPayload,
    time: z.object({ created: z.number(), updated: z.number(), consumed: z.number().optional() }),
  })
  export type Record = z.infer<typeof Record>

  export const CreateInput = z.object({
    id: Identifier.schema("session_control").optional(),
    sessionID: Identifier.schema("session"),
    kind: Kind,
    payload: Record.shape.payload,
    owner: z.string().optional(),
    status: Status.optional(),
  })
  export type CreateInput = z.infer<typeof CreateInput>

  function fromRequest(row: typeof Request.$inferSelect): Record {
    return {
      id: row.id,
      sessionID: row.session_id,
      kind: row.kind,
      status: "pending",
      owner: row.source ?? undefined,
      payload: PersistedPayload.parse(row.payload),
      time: { created: row.time_created, updated: row.time_created },
    }
  }

  function applyTerminal(record: Record, event: typeof Receipt.$inferSelect) {
    record.time.updated = event.time_created
    record.status = Status.parse(event.kind)
    if (event.kind === "consumed") record.time.consumed = event.time_created
    else record.payload = { ...record.payload, ...PersistedPayload.parse(event.payload) }
  }

  const terminalJoin = and(eq(Receipt.control_id, Request.id), sql`${Receipt.kind} IN ('consumed', 'failed')`)
  const pendingReceipt = isNull(Receipt.id)
  const Revision = alias(Receipt, "revision")
  const Candidate = alias(Receipt, "candidate")

  function read(db: Database.TxOrDb, scope: SQL, ...conditions: SQL[]): Record[] {
    // A consumed result and its amendment share a timestamp. Earlier request
    // revisions may sort beyond it after a clock rollback.
    const revision = db.select({ id: Candidate.id }).from(Candidate).where(and(
      eq(Candidate.control_id, Request.id), eq(Candidate.kind, "amended"),
      sql`(${Receipt.kind} IS NOT 'consumed' OR ${Candidate.time_created} <= ${Receipt.time_created})`,
    )).orderBy(desc(Candidate.time_created), desc(Candidate.id)).limit(1)
    const query = db.select({
      request: {
        ...getColumns(Request),
        payload: sql`coalesce(${Revision.payload}, ${Request.payload})`.mapWith(Request.payload),
      },
      revisedAt: Revision.time_created,
      receipt: Receipt,
    }).from(Request)
      .leftJoin(Receipt, terminalJoin)
      .leftJoin(Revision, eq(Revision.id, revision))
      .where(and(scope, ...conditions))
      .orderBy(asc(Request.time_created), asc(Request.id))
    return query.all().map(({ request, revisedAt, receipt }) => {
      const record = fromRequest(request)
      if (revisedAt !== null) record.time.updated = revisedAt
      if (receipt) applyTerminal(record, receipt)
      return record
    })
  }

  export function createInTransaction(db: Database.TxOrDb, rawInput: CreateInput): Record {
    const input = CreateInput.parse(rawInput)
    const failedError = input.status === "failed" ? input.payload.error : undefined
    if (input.status === "failed" && typeof failedError !== "string") {
      throw new Error("Failed Session control creation requires an exact error receipt")
    }
    const requestPayload =
      input.status === "failed"
        ? Object.fromEntries(Object.entries(input.payload).filter(([key]) => key !== "error"))
        : input.payload
    const now = Date.now()
    const id = input.id ?? Identifier.ascending("session_control")
    const created = db.insert(Request)
      .values({
        id,
        session_id: input.sessionID,
        kind: input.kind,
        source: input.owner,
        payload: requestPayload,
        time_created: now,
      })
      .onConflictDoNothing()
      .returning()
      .get()
    if (!created) {
      const persisted = db.select().from(Request).where(eq(Request.id, id)).get()
      if (!persisted) throw new Error(`Session control ${id} was not persisted`)
      const current = read(db, eq(Request.id, id))[0]!
      if (
        persisted.session_id !== input.sessionID ||
        persisted.kind !== input.kind ||
        (persisted.source ?? undefined) !== input.owner ||
        !isDeepStrictEqual(persisted.payload, requestPayload) ||
        (input.status === "consumed" && current.status !== "consumed") ||
        (input.status === "failed" && (current.status !== "failed" || current.payload.error !== failedError))
      ) {
        throw new Error(`Session control identity ${id} belongs to different persisted semantics`)
      }
      return current
    }
    const record = fromRequest(created)
    if (input.status && input.status !== "pending") {
      const terminal = db.insert(Receipt)
        .values({
          id: Identifier.deterministic("session_control", `terminal\0${id}`),
          control_id: id,
          kind: input.status,
          payload: input.status === "failed" ? { error: failedError } : null,
          time_created: now,
        })
        .returning()
        .get()
      applyTerminal(record, terminal)
    }
    SessionEventLog.appendInTransaction(db, {
      sessionID: input.sessionID,
      kind: "session_control",
      refID: id,
      payload: {
        control_id: id,
        control_kind: input.kind,
        action: input.status && input.status !== "pending" ? input.status : "created",
      },
      timeCreated: now,
    })
    return record
  }

  export function create(input: CreateInput): Record {
    // This is a cross-process find-or-create writer. Reserve SQLite's writer
    // before reading the persisted identity so a peer winner is replayed
    // instead of making a deferred transaction fail its read-to-write upgrade.
    return Database.immediateTransaction((db) => createInTransaction(db, input))
  }

  export function pending(sessionID: string): Record[] {
    return Database.use(db => read(db, eq(Request.session_id, sessionID), pendingReceipt))
  }

  export function hasPending(sessionID: string, match: { id: string } | { kinds: readonly Kind[] }): boolean {
    const filter = "id" in match ? eq(Request.id, match.id) : inArray(Request.kind, [...match.kinds])
    return Database.use(db => db.select({ id: Request.id }).from(Request).leftJoin(Receipt, terminalJoin)
      .where(and(eq(Request.session_id, sessionID), pendingReceipt, filter)).limit(1).get() !== undefined)
  }

  export function get(id: string): Record | undefined {
    return Database.use((db) => read(db, eq(Request.id, id))[0])
  }

  export function list(sessionID: string): Record[] {
    return Database.use((db) => read(db, eq(Request.session_id, sessionID)))
  }

  type SettlementLease = { leaseID: string; ownerOccurrenceID: string; now: number }

  export function consume(input: {
    id: string
    sessionID: string
    payload?: z.input<typeof PersistedPayload>
    lease?: SettlementLease
  }): Record | undefined {
    return settle({ ...input, kind: "consumed" })
  }

  export function fail(input: {
    id: string
    sessionID: string
    error: string
    payload?: z.input<typeof PersistedPayload>
    lease?: SettlementLease
  }): Record | undefined {
    return settle({
      ...input,
      kind: "failed",
      payload: { ...(input.payload ? PersistedPayload.parse(input.payload) : {}), error: input.error },
    })
  }

  function settle(input: {
    id: string
    sessionID: string
    kind: "consumed" | "failed"
    payload?: { [key: string]: unknown }
    lease?: SettlementLease
  }): Record | undefined {
    return Database.immediateTransaction((db) => {
      const current = read(db, eq(Request.id, input.id), eq(Request.session_id, input.sessionID))[0]
      if (current?.status !== "pending") {
        // Somebody else already settled this control. This caller is no longer
        // its executor and must not keep holding the lease while it reports the
        // conflict.
        if (input.lease)
          releaseControlLeaseInTransaction(db, {
            target: "session_control",
            targetID: input.id,
            leaseID: input.lease.leaseID,
            ownerOccurrenceID: input.lease.ownerOccurrenceID,
            now: input.lease.now,
          })
        return undefined
      }
      if (input.lease)
        assertControlLeaseInTransaction(db, {
          target: "session_control",
          targetID: input.id,
          leaseID: input.lease.leaseID,
          ownerOccurrenceID: input.lease.ownerOccurrenceID,
          now: input.lease.now,
        })
      const now = Math.max(Date.now(), current.time.created + 1, current.time.updated + 1)
      if (input.kind === "consumed" && input.payload !== undefined) {
        db.insert(Receipt)
          .values({
            id: Identifier.ascending("session_control"),
            control_id: input.id,
            kind: "amended",
            payload: PersistedPayload.parse(input.payload),
            time_created: now,
          })
          .run()
      }
      const payload = input.kind === "failed" ? (input.payload ?? {}) : null
      db.insert(Receipt)
        .values({
          id: Identifier.deterministic("session_control", `terminal\0${input.id}`),
          control_id: input.id,
          kind: input.kind,
          payload,
          time_created: now,
        })
        .run()
      // Terminal is terminal: this control never runs again, so its execution
      // owner ends with the event that settled it.
      if (input.lease)
        releaseControlLeaseInTransaction(db, {
          target: "session_control",
          targetID: input.id,
          leaseID: input.lease.leaseID,
          ownerOccurrenceID: input.lease.ownerOccurrenceID,
          now: input.lease.now,
        })
      SessionEventLog.appendInTransaction(db, {
        sessionID: input.sessionID,
        kind: "session_control",
        refID: input.id,
        payload: {
          control_id: input.id,
          control_kind: current.kind,
          action: input.kind,
        },
        timeCreated: now,
      })
      return read(db, eq(Request.id, input.id))[0]
    })
  }
}
