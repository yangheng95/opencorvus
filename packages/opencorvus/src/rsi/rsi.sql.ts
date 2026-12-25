import { sql } from "drizzle-orm"
import { ProviderUsageEventTable } from "../usage/usage.sql"
import { uniqueIndex, sqliteTable, text, integer, real, index, primaryKey } from "drizzle-orm/sqlite-core"
import { ProjectTable } from "../project/project.sql"
import { SessionTable } from "../session/session.sql"
import { Timestamps } from "@/storage/schema.sql"
import type { RsiConversationMessage } from "./types"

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

export const RsiOperationTable = sqliteTable("rsi_operation", {
  id: text().primaryKey().notNull(),
  scope_key: text().notNull(),
  correlation_id: text().notNull(),
  idem: text().notNull(),
  kind: text().notNull(),
  request: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
  basis: text({ mode: "json" }).$type<Record<string, unknown>>(),
  state: text().notNull(),
  phase: text().notNull(),
  result: text({ mode: "json" }).$type<Record<string, unknown>>(),
  commit_sha: text(),
  lease_id: text(),
  attempt: integer().notNull().default(0),
  due_ms: integer().notNull(),
  created_ms: integer().notNull(),
  updated_ms: integer().notNull(),
})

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

export const RsiActivationTable = sqliteTable("rsi_activation", {
  id: text().primaryKey().notNull(),
  scope_key: text().notNull(),
  commit_sha: text().notNull(),
  prior_id: text(),
  recovery_id: text(),
})

export const RsiGenomePointerTable = sqliteTable("rsi_genome_pointer", {
  scope_key: text().primaryKey().notNull(),
  project_id: text(),
  repo_path: text().notNull(),
  active_id: text().notNull(),
  rev: integer().notNull(),
  policy: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
  daily_micro: integer().notNull(),
})

export const RsiBudgetReservationTable = sqliteTable("rsi_budget_reservation", {
  call_id: text().primaryKey().notNull(),
  op_id: text().notNull(),
  run_id: text(),
  step_key: text().notNull(),
  attempt: integer().notNull(),
  day: text().notNull(),
  cap_micro: integer().notNull(),
  quote: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
  state: text().notNull(),
  created_ms: integer().notNull(),
  updated_ms: integer().notNull(),
})

export const RsiUsageLinkTable = sqliteTable("rsi_usage_link", {
  usage_id: text().primaryKey().notNull(),
  call_id: text().notNull(),
  micro: integer(),
})

export const RsiBudgetResolutionTable = sqliteTable(
  "rsi_budget_resolution",
  {
    id: text().primaryKey().notNull(),
    call_id: text().notNull(),
    scope_key: text().notNull(),
    kind: text().$type<"settle_uncertain" | "acknowledge_overrun">().notNull(),
    resolved_micro: integer(),
    priced_usage_id: text().references(() => ProviderUsageEventTable.id),
    reason: text().notNull(),
    actor: text().notNull(),
    created_ms: integer().notNull(),
  },
  (table) => [
    uniqueIndex("rsi_resolution_usage")
      .on(table.priced_usage_id)
      .where(sql`${table.priced_usage_id} IS NOT NULL`),
  ],
)

export const RsiConversationRevisionTable = sqliteTable("rsi_conversation_revision", {
  correlation_id: text().primaryKey().notNull(),
  revision: integer().notNull(),
})

export const RsiRuntimeHealthEventTable = sqliteTable("rsi_runtime_health_event", {
  seq: integer().primaryKey({ autoIncrement: true }),
  activation_id: text().notNull(),
  occurrence_id: text().notNull(),
  scope_key: text().notNull(),
  class: text().notNull(),
  evidence_ref: text().notNull(),
  time_ms: integer().notNull(),
})

export const RsiEventTable = sqliteTable("rsi_event", {
  seq: integer().primaryKey({ autoIncrement: true }),
  audit_id: text().notNull(),
  op_id: text(),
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
    index("rsi_friction_fingerprint_idx").on(table.fingerprint, table.time_created),
    index("rsi_friction_project_time_idx").on(table.project_id, table.time_created),
    index("rsi_friction_session_idx").on(table.session_id),
  ],
)

export const RsiFamilyTable = sqliteTable("rsi_family", {
  id: text().primaryKey().notNull(),
  bucket: text().notNull(),
})

export const RsiCapsuleRevisionTable = sqliteTable("rsi_capsule_revision", {
  id: text().primaryKey().notNull(),
  scope_key: text().notNull(),
  family_id: text().notNull(),
  rev: integer().notNull(),
  spec_ref: text().notNull(),
  verifier_ref: text().notNull(),
  state: text().notNull(),
  expires_ms: integer().notNull(),
})

export const RsiEvaluationPlanTable = sqliteTable("rsi_evaluation_plan", {
  id: text().primaryKey().notNull(),
  op_id: text().notNull(),
  purpose: text().notNull(),
  frozen: text().notNull(),
  deadline_ms: integer().notNull(),
  cap_micro: integer().notNull(),
  state: text().notNull(),
})

export const RsiPlanMemberTable = sqliteTable(
  "rsi_plan_member",
  {
    plan_id: text().notNull(),
    pair_id: text().notNull(),
    revision_id: text().notNull(),
    context_ref: text().notNull(),
    repeats: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.plan_id, t.pair_id] })],
)

export const RsiCapsuleRunTable = sqliteTable("rsi_capsule_run", {
  id: text().primaryKey().notNull(),
  plan_id: text().notNull(),
  pair_id: text().notNull(),
  arm: text().notNull(),
  rep: integer().notNull(),
  attempt: integer().notNull(),
  session_id: text(),
  state: text().notNull(),
  evidence_ref: text(),
  started_ms: integer(),
  ended_ms: integer(),
})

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
  (t) => [primaryKey({ columns: [t.session_id, t.part_id] })],
)

export const RsiEvidenceEdgeTable = sqliteTable(
  "rsi_evidence_edge",
  {
    op_id: text().notNull(),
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
