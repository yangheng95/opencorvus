import { ProtocolAggregate } from "./schema"
import { Database, and, asc, desc, eq, sql } from "@/storage/db"
import { ProtocolEventTable } from "./protocol.sql"

type EventRow = typeof ProtocolEventTable.$inferSelect

function compareTextBinary(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Indexed dual-branch reader for task-scoped events of a single type.
 * Avoids combining `protocolEventBelongsToTask(taskID)` (`OR`) with `type = ?`,
 * which forces SQLite onto a full `protocol_event_type_idx` scan across all tasks.
 */
export function listTaskScopedEventRowsByType(
  taskID: string,
  type: string,
  opts?: {
    order?: "emitted_asc" | "emitted_desc" | "seq_desc"
    limit?: number
    db?: Database.TxOrDb
  },
): EventRow[] {
  const order = opts?.order ?? "emitted_asc"
  const limit = typeof opts?.limit === "number" ? Math.max(1, opts.limit) : undefined
  const orderColumns =
    order === "emitted_desc"
      ? [desc(ProtocolEventTable.emitted_at), desc(ProtocolEventTable.id)]
      : order === "seq_desc"
        ? [desc(ProtocolEventTable.seq), desc(ProtocolEventTable.id)]
        : [asc(ProtocolEventTable.emitted_at), asc(ProtocolEventTable.seq), asc(ProtocolEventTable.id)]
  const query = (db: Database.TxOrDb) => {
    const aggregateQuery = db
      .select()
      .from(ProtocolEventTable)
      .where(
        and(
          eq(ProtocolEventTable.aggregate_type, "task"),
          eq(ProtocolEventTable.aggregate_id, taskID),
          eq(ProtocolEventTable.type, type),
        ),
      )
      .orderBy(...orderColumns)
    const taskOwnedQuery = db
      .select()
      .from(ProtocolEventTable)
      .where(and(eq(ProtocolEventTable.task_id, taskID), eq(ProtocolEventTable.type, type)))
      .orderBy(...orderColumns)
    const combined = [
      ...(limit !== undefined ? aggregateQuery.limit(limit).all() : aggregateQuery.all()),
      ...(limit !== undefined ? taskOwnedQuery.limit(limit).all() : taskOwnedQuery.all()),
    ]
    const deduped: EventRow[] = []
    const seen = new Set<string>()
    for (const row of combined) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      deduped.push(row)
    }
    deduped.sort((a, b) => {
      if (order === "emitted_desc") return b.emitted_at - a.emitted_at || compareTextBinary(b.id, a.id)
      if (order === "seq_desc") return b.seq - a.seq || compareTextBinary(b.id, a.id)
      return a.emitted_at - b.emitted_at || a.seq - b.seq || compareTextBinary(a.id, b.id)
    })
    return limit !== undefined ? deduped.slice(0, limit) : deduped
  }
  return opts?.db ? query(opts.db) : Database.use(query)
}

/**
 * Indexed dual-branch count for task-scoped events of a single type.
 * The two branches are disjoint under `protocol_event_task_identity_shape`.
 */
export function countTaskScopedEventsByType(taskID: string, type: string, db?: Database.TxOrDb): number {
  const query = (conn: Database.TxOrDb) => {
    const aggregateCount =
      conn
        .select({ count: sql<number>`count(*)` })
        .from(ProtocolEventTable)
        .where(
          and(
            eq(ProtocolEventTable.aggregate_type, "task"),
            eq(ProtocolEventTable.aggregate_id, taskID),
            eq(ProtocolEventTable.type, type),
          ),
        )
        .get()?.count ?? 0
    const taskOwnedCount =
      conn
        .select({ count: sql<number>`count(*)` })
        .from(ProtocolEventTable)
        .where(and(eq(ProtocolEventTable.task_id, taskID), eq(ProtocolEventTable.type, type)))
        .get()?.count ?? 0
    return aggregateCount + taskOwnedCount
  }
  return db ? query(db) : Database.use(query)
}

/**
 * Indexed dual-branch lookup for a single task-scoped event inside a transaction
 * (e.g. mailbox invocation idempotency via `protocol_event_mailbox_invocation_idx`
 * + `protocol_event_task_type_session_status_idx`).
 */
export function findTaskScopedEventRowInTransaction(
  db: Database.TxOrDb,
  input: {
    taskID: string
    type: string
    sessionID?: string
    correlationID?: string
  },
): EventRow | undefined {
  const extra = [
    input.sessionID === undefined ? undefined : eq(ProtocolEventTable.session_id, input.sessionID),
    input.correlationID === undefined ? undefined : eq(ProtocolEventTable.correlation_id, input.correlationID),
  ]
  const aggregateMatch = db
    .select()
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.type, input.type),
        eq(ProtocolEventTable.aggregate_type, "task"),
        eq(ProtocolEventTable.aggregate_id, input.taskID),
        ...extra,
      ),
    )
    .get()
  if (aggregateMatch) return aggregateMatch
  return db
    .select()
    .from(ProtocolEventTable)
    .where(and(eq(ProtocolEventTable.type, input.type), eq(ProtocolEventTable.task_id, input.taskID), ...extra))
    .get()
}

function compareEventRecencyDesc(
  a: Pick<EventRow, "seq" | "emitted_at" | "id">,
  b: Pick<EventRow, "seq" | "emitted_at" | "id">,
): number {
  return b.seq - a.seq || b.emitted_at - a.emitted_at || compareTextBinary(b.id, a.id)
}

/**
 * Returns the newest raw event that claims a Task through either envelope
 * identity. The cancellation read model validates both identities exactly;
 * querying only already-valid rows would hide a newer corrupted terminal
 * fact and silently project an older one.
 *
 * Split by canonical aggregate_type + task_id so SQLite uses
 * `protocol_event_aggregate_seq_idx` and `protocol_event_task_type_session_status_idx`
 * instead of falling back to a database-wide `protocol_event_type_idx` scan.
 */
export function latestTaskEventRow(taskID: string, type: string) {
  const row = Database.use((db) => {
    const candidates: EventRow[] = []
    for (const aggregate of ProtocolAggregate.options) {
      const match = db
        .select()
        .from(ProtocolEventTable)
        .where(
          and(
            eq(ProtocolEventTable.aggregate_type, aggregate),
            eq(ProtocolEventTable.aggregate_id, taskID),
            eq(ProtocolEventTable.type, type),
          ),
        )
        .orderBy(desc(ProtocolEventTable.seq), desc(ProtocolEventTable.emitted_at), desc(ProtocolEventTable.id))
        .limit(1)
        .get()
      if (match) candidates.push(match)
    }
    const taskOwned = db
      .select()
      .from(ProtocolEventTable)
      .where(and(eq(ProtocolEventTable.task_id, taskID), eq(ProtocolEventTable.type, type)))
      .orderBy(desc(ProtocolEventTable.seq), desc(ProtocolEventTable.emitted_at), desc(ProtocolEventTable.id))
      .limit(1)
      .get()
    if (taskOwned) candidates.push(taskOwned)
    candidates.sort(compareEventRecencyDesc)
    return candidates[0]
  })
  return row
}

