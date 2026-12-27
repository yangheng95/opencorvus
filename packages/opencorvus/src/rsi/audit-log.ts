import { Identifier } from "@/id/id"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { Database, sql } from "@/storage/db"
import { sliceUtf16 } from "@/util/utf8"
import { wakeRsiReaders } from "./events"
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

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[truncated]"
  if (typeof value === "string") {
    return sliceUtf16(sanitizeMemoryText(value), 0, 1200)
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : `[non-finite:${String(value)}]`
  }
  if (typeof value === "boolean" || value === null || value === undefined) {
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

export function toAuditItem(
  row: typeof RsiAuditLogTable.$inferSelect,
  identity: Pick<RsiAuditLogItem, "seq" | "operationID" | "correlationID">,
): RsiAuditLogItem {
  return RsiAuditLogItemSchema.parse({
    ...identity,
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
    details: {
      ...(sanitizeValue(input.details ?? {}) as Record<string, unknown>),
      // Deployment change records are validated asset identities, not a diagnostic sample.
      ...(Array.isArray(input.details?.changedAssets)
        ? { changedAssets: input.details.changedAssets.map((a) => sanitizeValue(a)) }
        : {}),
    },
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
    // Recovery may settle an operation after its project has already been removed.
    if (
      row.project_id &&
      input.actor === "system" &&
      input.action === "cancel" &&
      !db.get(sql`SELECT 1 FROM project WHERE id=${row.project_id}`)
    )
      row.project_id = null
    db.insert(RsiAuditLogTable).values(row).run()
    const event = db.insert(RsiEventTable).values({ audit_id: row.id, op_id: operationID, kind }).returning().get()
    Database.effect(() => wakeRsiReaders(event.seq, row.scope_key))
    return { auditID: row.id, eventSeq: event.seq }
  }
}
