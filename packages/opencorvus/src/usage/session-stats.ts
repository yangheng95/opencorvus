import { MessageTable, SessionTable, ToolPartRequestTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Database, and, asc, count, eq, gte, inArray, lte, sql } from "@/storage/db"
import { UsageStats } from "./index"
import { ProviderUnmeasuredAttemptTable, ProviderUsageEventTable as usage } from "./usage.sql"

const DAY = 86_400_000

/** The CLI describes existing sessions. Only the request ledger measures
 * provider work; a fork's copy of a conversation is not another execution. */
export function readSessionStats(input: { days?: number; projectID?: string; now?: number } = {}) {
  if (input.days !== undefined && (!Number.isInteger(input.days) || input.days < 0)) {
    throw new RangeError("days must be a non-negative integer.")
  }
  const now = input.now ?? Date.now()
  const start =
    input.days === undefined ? 0 : input.days === 0 ? new Date(now).setHours(0, 0, 0, 0) : now - input.days * DAY

  const { sessions, records, unmeasuredRows, messages, tools } = Database.transaction((db) => {
    const activeScope = and(
      input.projectID === undefined ? undefined : eq(SessionTable.project_id, input.projectID),
      sessionNotDeletedSql(SessionTable.id),
    )
    const scope = db.select({ id: SessionTable.id }).from(SessionTable).where(activeScope)
    const sessions = db
      .select({
        id: SessionTable.id,
        created: SessionTable.time_created,
        updated: SessionTable.time_updated,
      })
      .from(SessionTable)
      .where(activeScope)
      .all()
    const records = db
      .select()
      .from(usage)
      .where(
        and(
          UsageStats.effectiveUsage,
          inArray(usage.session_id, scope),
          gte(usage.occurred_at, start),
          lte(usage.occurred_at, now),
        ),
      )
      .orderBy(asc(usage.occurred_at), asc(usage.id))
      .all()
    const unmeasuredRows = db
      .select({
        providerID: ProviderUnmeasuredAttemptTable.provider_id,
        modelID: ProviderUnmeasuredAttemptTable.model_id,
      })
      .from(ProviderUnmeasuredAttemptTable)
      .where(
        and(
          inArray(ProviderUnmeasuredAttemptTable.session_id, scope),
          gte(ProviderUnmeasuredAttemptTable.occurred_at, start),
          lte(ProviderUnmeasuredAttemptTable.occurred_at, now),
        ),
      )
      .all()

    // An empty provenance array also identifies a copy. Count requests at
    // their own time, even if the parent message began before the window.
    const original = and(
      inArray(MessageTable.session_id, scope),
      sql`json_type(${MessageTable.data}, '$.copySources') IS NULL`,
    )
    const messages = db
      .select({ count: count() })
      .from(MessageTable)
      .where(and(original, gte(MessageTable.time_created, start), lte(MessageTable.time_created, now)))
      .get()!.count
    const tool = sql<string>`json_extract(${ToolPartRequestTable.data}, '$.tool')`
    const tools = db
      .select({ tool, count: count() })
      .from(ToolPartRequestTable)
      .innerJoin(MessageTable, eq(ToolPartRequestTable.message_id, MessageTable.id))
      .where(and(original, gte(ToolPartRequestTable.time_created, start), lte(ToolPartRequestTable.time_created, now)))
      .groupBy(tool)
      .orderBy(tool)
      .all()
    return { sessions, records, unmeasuredRows, messages, tools }
  })

  const totals = new Map<string, number>()
  let earliest = now
  let latest = 0
  for (const session of sessions) {
    if (session.updated < start || session.created > now) continue
    totals.set(session.id, 0)
    earliest = Math.min(earliest, session.created)
    latest = Math.max(latest, session.updated)
  }
  const byProvider = new Map<string, number>()
  const byModel = new Map<string, { providerID: string; modelID: string; count: number }>()
  for (const row of unmeasuredRows) {
    if (row.providerID) {
      byProvider.set(row.providerID, (byProvider.get(row.providerID) ?? 0) + 1)
      if (row.modelID) {
        const key = JSON.stringify([row.providerID, row.modelID])
        const existing = byModel.get(key)
        if (existing) existing.count += 1
        else byModel.set(key, { providerID: row.providerID, modelID: row.modelID, count: 1 })
      }
    }
  }
  const { summary: baseSummary, models } = UsageStats.summarize(
    records.map((row) => {
      // The membership subquery already requires a non-null session ID.
      const id = row.session_id!
      const record = UsageStats.fromLedgerRow(row)
      totals.set(id, (totals.get(id) ?? 0) + record.tokens.total)
      earliest = Math.min(earliest, row.occurred_at)
      latest = Math.max(latest, row.occurred_at)
      return record
    }),
    unmeasuredRows.length > 0 ? { byProvider, byModel } : undefined,
  )
  const summary =
    unmeasuredRows.length > 0
      ? { ...baseSummary, unmeasuredInterruptedAttempts: unmeasuredRows.length }
      : baseSummary
  const sorted = [...totals.values()].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length === 0 ? 0 : sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
  const days =
    input.days === undefined ? (totals.size ? Math.max(1, Math.ceil((latest - earliest) / DAY)) : 0) : input.days || 1
  return {
    totalSessions: totals.size,
    totalMessages: messages,
    days,
    summary,
    models,
    tools,
    tokensPerSession: totals.size ? summary.tokens.total / totals.size : 0,
    medianTokensPerSession: median,
  }
}
