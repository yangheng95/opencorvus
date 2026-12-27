import z from "zod"
import { alias } from "drizzle-orm/sqlite-core"
import { Database, and, asc, desc, eq, getColumns, inArray, isNull, sql, type SQL } from "@/storage/db"
import { Identifier } from "@/id/id"
import { assertSessionExecutionNotArchivedInTransaction } from "./archive-target"
import { SessionEventLog } from "./event-log"
import { sessionControlKinds, SessionControlEventTable as Receipt, SessionControlRecordTable as Request } from "./session.sql"
import { isDeepStrictEqual } from "node:util"
import {
  activeControlLeaseInTransaction,
  assertControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
} from "@/engine/control-lease"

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

  function writeTerminal(
    db: Database.TxOrDb,
    record: Record,
    kind: "consumed" | "failed",
    now: number,
    payload: { [key: string]: unknown } | null,
  ) {
    const receipt = db.insert(Receipt).values({
      id: Identifier.deterministic("session_control", `terminal\0${record.id}`),
      control_id: record.id,
      kind,
      payload,
      time_created: now,
    }).returning().get()
    applyTerminal(record, receipt)
  }

  function publishTransition(db: Database.TxOrDb, record: Record) {
    SessionEventLog.appendInTransaction(db, {
      sessionID: record.sessionID,
      kind: "session_control",
      refID: record.id,
      payload: {
        control_id: record.id,
        control_kind: record.kind,
        action: record.status === "pending" ? "created" : record.status,
      },
      timeCreated: record.time.updated,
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
    if (
      (input.status ?? "pending") === "pending" &&
      (input.kind === "manual_summarize" || input.kind === "compaction_request") &&
      (!input.id || !db.select({ id: Request.id }).from(Request).where(eq(Request.id, id)).get())
    ) {
      assertSessionExecutionNotArchivedInTransaction(db, input.sessionID, id)
    }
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
      writeTerminal(db, record, input.status, now, input.status === "failed" ? { error: failedError } : null)
    }
    publishTransition(db, record)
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

  type SettlementLease = { leaseID: string; ownerOccurrenceID: string }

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
      const current = read(db, eq(Request.id, input.id), eq(Request.session_id, input.sessionID), pendingReceipt)[0]
      // A lease can expire while the writer is queued. Validate at the actual settlement boundary.
      const checkedAt = Date.now()
      const lease = input.lease && { ...input.lease, target: "session_control" as const, targetID: input.id, now: checkedAt }
      if (!current) {
        // A competing settlement still retires this caller's attempt.
        if (lease) releaseControlLeaseInTransaction(db, lease)
        return undefined
      }
      if (lease) assertControlLeaseInTransaction(db, lease)
      const now = Math.max(checkedAt, current.time.created + 1, current.time.updated + 1)
      if (input.kind === "consumed" && input.payload !== undefined) {
        const revision = db.insert(Receipt).values({
          id: Identifier.ascending("session_control"),
          control_id: input.id,
          kind: "amended",
          payload: PersistedPayload.parse(input.payload),
          time_created: now,
        }).returning({ payload: Receipt.payload }).get()
        current.payload = PersistedPayload.parse(revision.payload)
      }
      writeTerminal(db, current, input.kind, now, input.kind === "failed" ? (input.payload ?? {}) : null)
      if (lease) releaseControlLeaseInTransaction(db, lease)
      publishTransition(db, current)
      return current
    })
  }

  /** Atomically fail matching pending controls that do not hold an active control lease. */
  export function cancelPendingUnleasedInTransaction(
    db: Database.TxOrDb,
    input: {
      sessionID: string
      controlIDs?: readonly string[]
      kinds?: readonly Kind[]
      error: string
      payload?: z.input<typeof PersistedPayload>
    },
  ): Record[] {
    Database.requireActiveTransaction("SessionControl.cancelPendingUnleasedInTransaction")
    const ids = input.controlIDs ? [...new Set(input.controlIDs.filter(Boolean))] : []
    const kinds = input.kinds ? [...new Set(input.kinds)] : []
    if (ids.length === 0 && kinds.length === 0) return []
    const pendingRows = read(db, eq(Request.session_id, input.sessionID), pendingReceipt).filter(
      (record) =>
        (ids.length > 0 && ids.includes(record.id)) ||
        (kinds.length > 0 && kinds.includes(record.kind)),
    )
    if (pendingRows.length === 0) return []
    const checkedAt = Date.now()
    const basePayload = input.payload ? PersistedPayload.parse(input.payload) : {}
    const settled: Record[] = []
    for (const current of pendingRows) {
      if (activeControlLeaseInTransaction(db, "session_control", current.id, checkedAt)) continue
      const now = Math.max(checkedAt, current.time.created + 1, current.time.updated + 1)
      const failurePayload: { [key: string]: unknown } = { ...basePayload, error: input.error }
      if (
        failurePayload.error_data &&
        typeof failurePayload.error_data === "object" &&
        !Array.isArray(failurePayload.error_data)
      ) {
        failurePayload.error_data = {
          ...(failurePayload.error_data as { [key: string]: unknown }),
          controlID: current.id,
        }
      }
      writeTerminal(db, current, "failed", now, failurePayload)
      publishTransition(db, current)
      settled.push(current)
    }
    return settled
  }

  export function cancelPendingUnleased(input: {
    sessionID: string
    controlIDs?: readonly string[]
    kinds?: readonly Kind[]
    error: string
    payload?: z.input<typeof PersistedPayload>
  }): Record[] {
    return Database.immediateTransaction((db) => cancelPendingUnleasedInTransaction(db, input))
  }
}
