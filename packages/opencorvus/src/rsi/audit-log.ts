import { Identifier } from "@/id/id"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { emitRsiAuditRecorded } from "./events"
import { RsiAuditLogTable, RsiEventTable } from "./rsi.sql"
import {
  RsiAuditLogItemSchema,
  rsiScopeKey,
  type RsiAssetKind,
  type RsiAuditAction,
  type RsiAuditActor,
  type RsiAuditLogItem,
  type RsiAuditStatus,
  type RsiScope,
} from "./types"

const log = Log.create({ service: "rsi.audit" })

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[truncated]"
  if (typeof value === "string") {
    return sliceUtf16(sanitizeMemoryText(value), 0, 1200)
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null || value === undefined) {
    return value ?? null
  }
  if (Array.isArray(value)) {
    return value.slice(0, 24).map((item) => sanitizeValue(item, depth + 1))
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 32)) {
      if (
        /secret|password|api_?key|authorization|credential|access_?token|refresh_?token|auth_?token|id_?token|bearer|^token$/i.test(
          k,
        )
      ) {
        out[k] = "[redacted]"
      } else {
        out[k] = sanitizeValue(v, depth + 1)
      }
    }
    return out
  }
  return String(value)
}

export interface RecordRsiAuditInput {
  scope: RsiScope
  projectID?: string | null
  action: RsiAuditAction
  actor: RsiAuditActor
  status: RsiAuditStatus
  commitSha?: string | null
  previousCommitSha?: string | null
  modules?: readonly RsiAssetKind[]
  title: string
  summary: string
  details?: Record<string, unknown>
  costUsd?: number
  now?: number
}

export function toAuditItem(row: typeof RsiAuditLogTable.$inferSelect): RsiAuditLogItem {
  return RsiAuditLogItemSchema.parse({
    id: row.id,
    scopeKey: row.scope_key,
    scope: row.scope,
    projectID: row.project_id,
    action: row.action,
    actor: row.actor,
    status: row.status,
    commitSha: row.commit_sha,
    previousCommitSha: row.previous_commit_sha,
    modules: row.modules,
    title: row.title,
    summary: row.summary,
    details: row.details,
    costUsd: row.cost_usd,
    timeCreated: row.time_created,
  })
}

function buildRow(input: RecordRsiAuditInput): typeof RsiAuditLogTable.$inferInsert {
  const projectID = input.scope === "project" ? (input.projectID ?? null) : null
  const scopeKey = rsiScopeKey(input.scope, projectID)
  const uniqueModules = [...new Set(input.modules ?? [])]
  const now = input.now ?? Date.now()
  return {
    id: `rsilog_${Identifier.ascending("part")}`,
    scope_key: scopeKey,
    scope: input.scope,
    project_id: projectID,
    action: input.action,
    actor: input.actor,
    status: input.status,
    commit_sha: input.commitSha ?? null,
    previous_commit_sha: input.previousCommitSha ?? null,
    modules: uniqueModules,
    title: sliceUtf16(sanitizeMemoryText(input.title.trim() || input.action), 0, 240),
    summary: sliceUtf16(sanitizeMemoryText(input.summary.trim() || input.title.trim() || input.action), 0, 2000),
    details: (sanitizeValue(input.details ?? {}) as Record<string, unknown>) ?? {},
    cost_usd: Math.max(0, Number((input.costUsd ?? 0).toFixed(6))),
    time_created: now,
  }
}

export namespace RsiAuditLog {
  export function recordInTransaction(
    db: Database.TxOrDb,
    input: RecordRsiAuditInput,
    operationID: string,
    kind: string,
  ) {
    const row = buildRow(input)
    db.insert(RsiAuditLogTable).values(row).run()
    const event = db.insert(RsiEventTable).values({ audit_id: row.id, op_id: operationID, kind }).returning().get()
    const item = toAuditItem(row as typeof RsiAuditLogTable.$inferSelect)
    Database.effect(() => publishAfterCommit(item, operationID, event.seq))
    return { auditID: row.id, eventSeq: event.seq }
  }

  export async function publishAfterCommit(item: RsiAuditLogItem, operationID: string, seq: number): Promise<void> {
    log.info("rsi operation recorded", {
      id: item.id,
      scopeKey: item.scopeKey,
      action: item.action,
      actor: item.actor,
      status: item.status,
      commitSha: item.commitSha,
      previousCommitSha: item.previousCommitSha,
      modules: item.modules,
      title: item.title,
      costUsd: item.costUsd,
    })
    await emitRsiAuditRecorded(item)
    Database.immediateTransaction((db) =>
      db.run(
        sql`UPDATE rsi_operation SET result=json_set(coalesce(result,'{}'),'$.notifiedThrough',${seq}) WHERE id=${operationID} AND coalesce(json_extract(result,'$.notifiedThrough'),0)<${seq}`,
      ),
    )
  }

  export function list(input?: {
    scope?: RsiScope
    projectID?: string | null
    before?: number
    action?: RsiAuditAction
    limit?: number
  }): RsiAuditLogItem[] {
    const limit = Math.min(Math.max(input?.limit ?? 50, 1), 200)
    return Database.use((db) => {
      const conditions: Array<ReturnType<typeof eq>> = []
      if (input?.scope) {
        const projectID = input.scope === "project" ? (input.projectID ?? null) : null
        if (input.scope === "project" && !projectID) return []
        conditions.push(eq(RsiAuditLogTable.scope_key, rsiScopeKey(input.scope, projectID)))
      }
      if (input?.before) conditions.push(sql`${RsiEventTable.seq}<${input.before}`)
      if (input?.action) {
        conditions.push(eq(RsiAuditLogTable.action, input.action))
      }
      return db
        .select({ audit: RsiAuditLogTable })
        .from(RsiEventTable)
        .innerJoin(RsiAuditLogTable, eq(RsiEventTable.audit_id, RsiAuditLogTable.id))
        .where(and(...conditions))
        .orderBy(desc(RsiEventTable.seq))
        .limit(limit)
        .all()
        .map(({ audit }) => toAuditItem(audit))
    })
  }
}
