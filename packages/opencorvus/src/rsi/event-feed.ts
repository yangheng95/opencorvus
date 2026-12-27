import { Database, and, eq, desc, sql } from "@/storage/db"
import {
  RsiAuditLogTable as Audit,
  RsiEventTable as Event,
  RsiOperationTable as Op,
  RsiActivationTable as Activation,
} from "./rsi.sql"
import { toAuditItem } from "./audit-log"
import { deployment } from "./operator-policy"
import {
  RsiDomainError,
  RsiDurableEventSchema,
  rsiScopeKey,
  type DeploymentRef,
  type RsiScope,
  type RsiAuditAction,
} from "./types"

interface Filter {
  scope?: RsiScope
  projectID?: string | null
  limit: number
}
interface Logs extends Filter {
  beforeSeq?: number
  action?: RsiAuditAction
  operationID?: string
  correlationID?: string
  activeGenerationOnly?: boolean
}
function scopeKey(input: Filter) {
  if ((input.scope === "project" || input.projectID != null) && !input.projectID?.trim())
    throw new RsiDomainError("project_identity_required")
  if (input.scope === "global" && input.projectID) throw new RsiDomainError("invalid_request")
  return input.projectID ? rsiScopeKey("project", input.projectID) : input.scope
}

function scan(db: Database.TxOrDb, input: Logs, forward?: { after: number; high: number }) {
  const key = scopeKey(input)
  return db
    .select({
      audit: Audit,
      seq: Event.seq,
      kind: Event.kind,
      operationID: Event.op_id,
      correlationID: Op.correlation_id,
      expected: sql<string | null>`json_extract(${Op.request},'$.expected')`,
      activation: Activation,
      tier: sql<number | null>`json_extract(${Op.basis},'$.effectiveTier')`,
      changed: sql<string | null>`json_extract(${Op.basis},'$.deploymentChangedAssets')`,
    })
    .from(Event)
    .innerJoin(Audit, eq(Audit.id, Event.audit_id))
    .leftJoin(Op, eq(Op.id, Event.op_id))
    .leftJoin(Activation, eq(Activation.id, Event.op_id))
    .where(
      and(
        key ? eq(Audit.scope_key, key) : undefined,
        input.activeGenerationOnly && input.projectID ? eq(Audit.project_id, input.projectID) : undefined,
        forward ? sql`${Event.seq}>${forward.after} AND ${Event.seq}<=${forward.high}` : undefined,
        input.beforeSeq ? sql`${Event.seq}<${input.beforeSeq}` : undefined,
        input.action ? eq(Audit.action, input.action) : undefined,
        input.operationID ? eq(Event.op_id, input.operationID) : undefined,
        input.correlationID ? eq(Op.correlation_id, input.correlationID) : undefined,
      ),
    )
    .orderBy(forward ? Event.seq : desc(Event.seq))
    .limit(input.limit + 1)
    .all()
}

function policyRevisionChanged(details: Record<string, unknown>): boolean {
  const before = details.before as { revision?: unknown } | undefined
  const after = details.after as { revision?: unknown } | undefined
  if (typeof before?.revision === "number" && typeof after?.revision === "number") {
    return after.revision !== before.revision
  }
  return details.reasonCode !== "noop"
}

function envelope(row: ReturnType<typeof scan>[number]) {
  const { audit: a, activation, operationID, correlationID, seq } = row
  const before: DeploymentRef | null = row.expected ? JSON.parse(row.expected) : null
  const after =
    activation && before
      ? {
          scopeKey: a.scope_key,
          activationID: activation.id,
          commitSha: activation.commit_sha,
          revision: before.revision + 1,
        }
      : a.action === "policy_update" && a.status === "ok" && before
        ? {
            scopeKey: before.scopeKey,
            activationID: before.activationID,
            commitSha: before.commitSha,
            revision: before.revision + (policyRevisionChanged(a.details) ? 1 : 0),
          }
        : null
  return RsiDurableEventSchema.parse({
    seq,
    auditID: a.id,
    operationID,
    correlationID,
    kind: row.kind === "history" ? "audit" : row.kind,
    scope: { scope: a.scope, projectID: a.project_id },
    deploymentBefore: before,
    deploymentAfter: after,
    generationCommit: a.commit_sha,
    effectiveTier: row.kind === "history" ? null : (row.tier ?? a.details.tier ?? null),
    modules: a.modules,
    changedAssets:
      row.kind === "history" ? [] : row.changed ? JSON.parse(row.changed) : (a.details.changedAssets ?? []),
    title: a.title,
    versionNotes: a.summary,
    costMicroUsd: Math.round(a.cost_usd * 1e6),
    createdAt: a.time_created,
    reasonCode: typeof a.details.reasonCode === "string" ? a.details.reasonCode : a.action,
    status: a.status,
  })
}

export namespace RsiEventFeed {
  export function logs(input: Logs) {
    return Database.transaction((db) => {
      const rows = scan(db, input)
      const logs = rows
        .slice(0, input.limit)
        .map(({ audit, seq, operationID, correlationID }) => toAuditItem(audit, { seq, operationID, correlationID }))
      return { logs, nextBeforeSeq: rows.length > input.limit ? logs.at(-1)!.seq : null }
    })
  }
  export function page(
    input: Filter & { after?: number; recover?: boolean },
    surface: "global" | "gateway" = "global",
  ) {
    const gatewayInstanceID = Database.Identity()
    return Database.transaction((db) => {
      const key = scopeKey(input)
      const { high, first } = db.get<{ high: number; first: number | null }>(
        sql`SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='rsi_event'),0) high,min(seq) first FROM rsi_event`,
      )!
      // retainedFrom is a cursor (the position just before the first recoverable row).
      const retainedFrom = first === null ? high : first - 1
      const after = input.after ?? retainedFrom
      if (after < retainedFrom)
        throw new RsiDomainError("event_cursor_expired", {
          retainedFrom,
          earliestSeq: first,
          gap: { from: after + 1, to: retainedFrom },
          history: "/" + surface + "/rsi/logs",
        })
      if (after > high) {
        throw new RsiDomainError("invalid_request")
      }
      const rows = scan(db, input, { after, high })
      const events = rows.slice(0, input.limit).map(envelope)
      const hasMore = rows.length > input.limit
      const recovery = input.recover
        ? db
            .all<{
              key: string
              stagedOperationID: string | null
            }>(sql`SELECT p.scope_key key,o.id stagedOperationID FROM rsi_genome_pointer p LEFT JOIN rsi_operation o ON o.scope_key=p.scope_key AND o.state='staged' WHERE (${key ?? null} IS NULL OR p.scope_key=${key ?? null})`)
            .map((r) => ({ deployment: deployment(db, r.key)!, stagedOperationID: r.stagedOperationID }))
        : undefined
      return {
        gatewayInstanceID,
        events,
        nextCursor: hasMore ? events.at(-1)!.seq : high,
        highWatermark: high,
        hasMore,
        retainedFrom,
        recovery,
      }
    })
  }
}
