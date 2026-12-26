import { sql, type SQLWrapper } from "drizzle-orm"
import { ProviderUsageEventTable } from "../usage/usage.sql"
import {
  foreignKey,
  unique,
  uniqueIndex,
  sqliteTable,
  text,
  integer,
  real,
  index,
  primaryKey,
} from "drizzle-orm/sqlite-core"
import { ProjectTable } from "../project/project.sql"
import { SessionTable } from "../session/session.sql"
import { Timestamps } from "@/storage/schema.sql"
import type { RsiConversationMessage } from "./types"
import { RsiCapsuleRunTable, RsiOperationTable } from "./rsi-replay-run.sql"

export {
  RsiCapsuleRevisionTable,
  RsiCapsuleRunTable,
  RsiEvaluationPlanTable,
  RsiFamilyTable,
  RsiOperationTable,
  RsiPlanMemberTable,
} from "./rsi-replay-run.sql"

export type RsiScope = "global" | "project"
export type RsiGenerationOrigin = "seed" | "fast_compile" | "slow_evolve" | "ablation_prune" | "manual" | "rollback"
export type RsiGenerationStatus = import("./types").RsiGenerationStatus
export type RsiCriticVerdict = "approved" | "rejected" | "inconclusive" | "skipped"
export type RsiEvaluationStatus = "evaluated" | "unevaluated"
export type RsiFrictionKind = import("./types").RsiFrictionKind
export type RsiFrictionSeverity = "low" | "medium" | "high"
export type RsiEvalBucket = import("./types").RsiEvalBucket
export type RsiSkillLifecycle = "experimental" | "active" | "candidate_global" | "prune_candidate" | "archived"
export type RsiAuditAction = import("./types").RsiAuditAction
export type RsiAuditActor = "user" | "daemon" | "fast_loop" | "circuit_breaker" | "system"
export type RsiAuditStatus = "ok" | "staged" | "noop" | "rejected" | "error"

export interface RsiChangedAssetRecord {
  kind: "prompt" | "skill" | "micro_tool" | "hook" | "meta" | "expert_squad"
  key: string
  action: "added" | "modified" | "deleted"
  bytesDelta: number
}

// Retired operations retain their scope key for audit and composite references.
export function liveRsiOperation(result: SQLWrapper = RsiOperationTable.result) {
  return sql`json_extract(${result},'$.retiredProjectGeneration') IS NULL`
}

export const RsiConversationMessageTable = sqliteTable(
  "rsi_conversation_message",
  {
    seq: integer().primaryKey({ autoIncrement: true }),
    id: text().notNull().unique(),
    correlation_id: text().notNull(),
    operation_id: text().notNull(),
    scope_key: text().notNull(),
    role: text().notNull().$type<RsiConversationMessage["role"]>(),
    participant: text().notNull().$type<RsiConversationMessage["participant"]>(),
    kind: text().notNull().$type<RsiConversationMessage["kind"]>(),
    status: text().notNull().$type<RsiConversationMessage["status"]>(),
    content: text().notNull().default(""),
    reasoning: text().notNull().default(""),
    metadata: text({ mode: "json" }).$type<Record<string, unknown>>(),
    ...Timestamps,
  },
  (table) => [
    index("rsi_conversation_corr_seq_idx").on(table.correlation_id, table.seq),
    index("rsi_conversation_scope_time_idx").on(table.scope_key, table.time_updated),
  ],
)

export const RsiActivationTable = sqliteTable(
  "rsi_activation",
  {
    id: text().primaryKey().notNull(),
    scope_key: text().notNull(),
    commit_sha: text().notNull(),
    prior_id: text(),
    recovery_id: text(),
  },
  (t) => [
    unique().on(t.scope_key, t.id),
    foreignKey({ columns: [t.scope_key, t.id], foreignColumns: [RsiOperationTable.scope_key, RsiOperationTable.id] }),
    foreignKey({ columns: [t.scope_key, t.prior_id], foreignColumns: [t.scope_key, t.id] }),
    foreignKey({ columns: [t.scope_key, t.recovery_id], foreignColumns: [t.scope_key, t.id] }),
  ],
)

export const RsiGenomePointerTable = sqliteTable(
  "rsi_genome_pointer",
  {
    scope_key: text().primaryKey().notNull(),
    project_id: text()
      .unique()
      .references(() => ProjectTable.id, { onDelete: "cascade" }),
    repo_path: text().notNull(),
    active_id: text().notNull(),
    rev: integer().notNull(),
    policy: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
    daily_micro: integer().notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.scope_key, t.active_id],
      foreignColumns: [RsiActivationTable.scope_key, RsiActivationTable.id],
    }),
  ],
)

export const RsiBudgetReservationTable = sqliteTable(
  "rsi_budget_reservation",
  {
    call_id: text().primaryKey().notNull(),
    op_id: text()
      .notNull()
      .references(() => RsiOperationTable.id),
    run_id: text().references(() => RsiCapsuleRunTable.id),
    step_key: text().notNull(),
    attempt: integer().notNull(),
    day: text().notNull(),
    cap_micro: integer().notNull(),
    quote: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
    state: text().notNull(),
    created_ms: integer().notNull(),
    updated_ms: integer().notNull(),
  },
  (t) => [unique().on(t.op_id, t.step_key, t.attempt)],
)

export const RsiUsageLinkTable = sqliteTable("rsi_usage_link", {
  usage_id: text()
    .primaryKey()
    .notNull()
    .references(() => ProviderUsageEventTable.id),
  call_id: text()
    .notNull()
    .unique()
    .references(() => RsiBudgetReservationTable.call_id),
  micro: integer(),
})

export const RsiBudgetResolutionTable = sqliteTable(
  "rsi_budget_resolution",
  {
    id: text().primaryKey().notNull(),
    call_id: text()
      .notNull()
      .references(() => RsiBudgetReservationTable.call_id),
    scope_key: text().notNull(),
    kind: text().$type<"settle_uncertain" | "acknowledge_overrun">().notNull(),
    resolved_micro: integer(),
    priced_usage_id: text().references(() => ProviderUsageEventTable.id),
    reason: text().notNull(),
    actor: text().notNull(),
    created_ms: integer().notNull(),
  },
  (table) => [
    unique().on(table.call_id, table.kind),
    uniqueIndex("rsi_resolution_usage")
      .on(table.priced_usage_id)
      .where(sql`${table.priced_usage_id} IS NOT NULL`),
  ],
)

export const RsiConversationRevisionTable = sqliteTable("rsi_conversation_revision", {
  correlation_id: text().primaryKey().notNull(),
  revision: integer().notNull(),
})

export const RsiRuntimeHealthEventTable = sqliteTable(
  "rsi_runtime_health_event",
  {
    seq: integer().primaryKey({ autoIncrement: true }),
    activation_id: text().notNull(),
    occurrence_id: text().notNull(),
    scope_key: text().notNull(),
    class: text().notNull(),
    evidence_ref: text().notNull(),
    time_ms: integer().notNull(),
  },
  (t) => [
    unique().on(t.activation_id, t.occurrence_id, t.scope_key),
    foreignKey({
      columns: [t.scope_key, t.activation_id],
      foreignColumns: [RsiActivationTable.scope_key, RsiActivationTable.id],
    }),
  ],
)

export const RsiEventTable = sqliteTable("rsi_event", {
  seq: integer().primaryKey({ autoIncrement: true }),
  audit_id: text()
    .notNull()
    .unique()
    .references(() => RsiAuditLogTable.id, { onDelete: "cascade" }),
  op_id: text().references(() => RsiOperationTable.id),
  kind: text().notNull(),
})

export const RsiGenomeGenerationTable = sqliteTable(
  "rsi_genome_generation",
  {
    scope_key: text().notNull(),
    commit_sha: text().notNull(),
    scope: text().notNull().$type<RsiScope>(),
    project_id: text().references(() => ProjectTable.id, { onDelete: "cascade" }),
    parent_commits: text({ mode: "json" }).notNull().$type<string[]>(),
    tier: integer().notNull(),
    origin: text().notNull().$type<RsiGenerationOrigin>(),
    title: text().notNull(),
    hypothesis: text().notNull(),
    version_notes: text().notNull().default(""),
    changed_assets: text({ mode: "json" }).notNull().$type<RsiChangedAssetRecord[]>(),
    status: text().notNull().$type<RsiGenerationStatus>(),
    evaluation_status: text().notNull().$type<RsiEvaluationStatus>().default("unevaluated"),
    pass_rate: real(),
    holdout_pass_rate: real(),
    token_delta_pct: real(),
    genome_bytes: integer().notNull().default(0),
    smoke_boot_ok: integer().notNull().default(1),
    critic_verdict: text().notNull().$type<RsiCriticVerdict>().default("skipped"),
    critic_notes: text(),
    ...Timestamps,
  },
  (table) => [
    primaryKey({ name: "rsi_genome_generation_pk", columns: [table.scope_key, table.commit_sha] }),
    index("rsi_genome_generation_scope_time_idx").on(table.scope_key, table.time_created),
    index("rsi_genome_generation_status_idx").on(table.scope_key, table.status),
  ],
)

export const RsiFrictionEventTable = sqliteTable(
  "rsi_friction_event",
  {
    id: text().primaryKey(),
    project_id: text()
      .notNull()
      .references(() => ProjectTable.id, { onDelete: "cascade" }),
    session_id: text()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    occurrence_id: text(),
    fingerprint: text().notNull(),
    kind: text().notNull().$type<RsiFrictionKind>(),
    severity: text().notNull().$type<RsiFrictionSeverity>(),
    summary: text().notNull(),
    evidence: text({ mode: "json" }).notNull().$type<Record<string, unknown>>(),
    consumed_by_capsule_id: text(),
    ...Timestamps,
  },
  (table) => [
    uniqueIndex("rsi_signal")
      .on(table.project_id, table.occurrence_id, table.kind, table.fingerprint)
      .where(sql`${table.occurrence_id} IS NOT NULL`),
    index("rsi_friction_fingerprint_idx").on(table.fingerprint, table.time_created),
    index("rsi_friction_project_time_idx").on(table.project_id, table.time_created),
    index("rsi_friction_session_idx").on(table.session_id),
  ],
)

export const RsiSkillUsageEventTable = sqliteTable(
  "rsi_skill_usage_event",
  {
    session_id: text().notNull(),
    part_id: text().notNull(),
    occurrence_id: text().notNull(),
    scope_key: text().notNull(),
    activation_id: text().notNull(),
    bundle_oid: text().notNull(),
    skill_name: text().notNull(),
    outcome_seq: integer().notNull(),
    evidence_ref: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.session_id, t.part_id] }),
    foreignKey({
      columns: [t.scope_key, t.activation_id],
      foreignColumns: [RsiActivationTable.scope_key, RsiActivationTable.id],
    }),
  ],
)

export const RsiEvidenceEdgeTable = sqliteTable(
  "rsi_evidence_edge",
  {
    op_id: text()
      .notNull()
      .references(() => RsiOperationTable.id),
    src: text().notNull(),
    rel: text().notNull(),
    dst: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.op_id, t.src, t.rel, t.dst] })],
)

export const RsiAuditLogTable = sqliteTable(
  "rsi_audit_log",
  {
    id: text().primaryKey(),
    scope_key: text().notNull(),
    scope: text().notNull().$type<RsiScope>(),
    project_id: text().references(() => ProjectTable.id, { onDelete: "cascade" }),
    action: text().notNull().$type<RsiAuditAction>(),
    actor: text().notNull().$type<RsiAuditActor>(),
    status: text().notNull().$type<RsiAuditStatus>(),
    commit_sha: text(),
    previous_commit_sha: text(),
    modules: text({ mode: "json" })
      .notNull()
      .$type<Array<"prompt" | "skill" | "micro_tool" | "hook" | "meta" | "expert_squad">>(),
    title: text().notNull(),
    summary: text().notNull(),
    details: text({ mode: "json" }).notNull().$type<Record<string, unknown>>(),
    cost_usd: real().notNull().default(0),
    time_created: integer().notNull(),
  },
  (table) => [
    index("rsi_audit_log_scope_time_idx").on(table.scope_key, table.time_created),
    index("rsi_audit_log_action_time_idx").on(table.action, table.time_created),
  ],
)
