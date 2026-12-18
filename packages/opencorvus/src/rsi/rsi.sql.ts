import { sqliteTable, text, integer, real, index, primaryKey } from "drizzle-orm/sqlite-core"
import { ProjectTable } from "../project/project.sql"
import { SessionTable } from "../session/session.sql"
import { Timestamps } from "@/storage/schema.sql"

export type RsiScope = "global" | "project"
export type RsiGenerationOrigin =
  | "seed"
  | "fast_compile"
  | "slow_evolve"
  | "ablation_prune"
  | "manual"
  | "rollback"
export type RsiGenerationStatus =
  | "experimental"
  | "staged_l2"
  | "active"
  | "pareto"
  | "rejected"
  | "rolled_back"
  | "pruned"
export type RsiCriticVerdict = "approved" | "rejected" | "inconclusive" | "skipped"
export type RsiEvaluationStatus = "evaluated" | "unevaluated"
export type RsiFrictionKind =
  | "tool_error_storm"
  | "repeat_call_loop"
  | "human_correction"
  | "cache_hit_drop"
export type RsiFrictionSeverity = "low" | "medium" | "high"
export type RsiEvalBucket = "hot" | "anchor_holdout" | "ood_holdout"
export type RsiSkillOrigin = "crystallized" | "evolved" | "builtin_override" | "manual"
export type RsiSkillLifecycle =
  | "experimental"
  | "active"
  | "candidate_global"
  | "prune_candidate"
  | "archived"
export type RsiAuditAction =
  | "evolution_cycle"
  | "skill_crystallize"
  | "ablation_prune"
  | "generation_commit"
  | "generation_promote"
  | "generation_rollback"
  | "circuit_breaker_rollback"
  | "policy_update"
  | "asset_edit"
  | "skill_action"
  | "daemon_maintenance"
export type RsiAuditActor = "user" | "daemon" | "fast_loop" | "circuit_breaker" | "system"
export type RsiAuditStatus = "ok" | "staged" | "noop" | "rejected" | "error"

export interface RsiChangedAssetRecord {
  kind: "prompt" | "skill" | "micro_tool" | "hook" | "meta"
  key: string
  action: "added" | "modified" | "deleted"
  bytesDelta: number
}

export interface RsiEvalOracleRecord {
  kind: "command" | "micro_tool_check" | "rubric"
  command?: string
  tool_id?: string
  tool_args?: Record<string, unknown>
  expected_substrings?: string[]
  forbidden_substrings?: string[]
  rubric?: string
}

export const RsiGenomePointerTable = sqliteTable(
  "rsi_genome_pointer",
  {
    scope_key: text().primaryKey(),
    scope: text().notNull().$type<RsiScope>(),
    project_id: text().references(() => ProjectTable.id, { onDelete: "cascade" }),
    repo_path: text().notNull(),
    active_commit: text().notNull().default("factory"),
    last_known_good_commit: text().notNull().default("factory"),
    staged_commit: text(),
    pareto_commits: text({ mode: "json" }).notNull().$type<string[]>(),
    consecutive_boot_failures: integer().notNull().default(0),
    active_commit_verified_runs: integer().notNull().default(0),
    auto_evolve_enabled: integer().notNull().default(1),
    daily_budget_usd: real().notNull().default(2.0),
    spent_today_usd: real().notNull().default(0),
    reserved_budget_usd: real().notNull().default(0),
    spent_day_utc: text().notNull().default(""),
    cycle_counter: integer().notNull().default(0),
    ...Timestamps,
  },
  (table) => [index("rsi_genome_pointer_project_idx").on(table.project_id)],
)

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

export const RsiEvalCapsuleTable = sqliteTable(
  "rsi_eval_capsule",
  {
    id: text().primaryKey(),
    scope_key: text().notNull(),
    scope: text().notNull().$type<RsiScope>(),
    project_id: text().references(() => ProjectTable.id, { onDelete: "cascade" }),
    bucket: text().notNull().$type<RsiEvalBucket>(),
    fingerprint: text().notNull(),
    title: text().notNull(),
    task_prompt: text().notNull(),
    base_git_commit: text(),
    oracle: text({ mode: "json" }).notNull().$type<RsiEvalOracleRecord>(),
    source_session_id: text().references(() => SessionTable.id, { onDelete: "set null" }),
    pass_streak: integer().notNull().default(0),
    last_run_passed: integer(),
    ...Timestamps,
  },
  (table) => [
    index("rsi_eval_capsule_scope_bucket_idx").on(table.scope_key, table.bucket, table.time_updated),
    index("rsi_eval_capsule_fingerprint_idx").on(table.scope_key, table.fingerprint),
  ],
)

export const RsiSkillTelemetryTable = sqliteTable(
  "rsi_skill_telemetry",
  {
    scope_key: text().notNull(),
    skill_name: text().notNull(),
    scope: text().notNull().$type<RsiScope>(),
    project_id: text().references(() => ProjectTable.id, { onDelete: "cascade" }),
    origin: text().notNull().$type<RsiSkillOrigin>(),
    lifecycle: text().notNull().$type<RsiSkillLifecycle>(),
    trigger_signature: text().notNull().default(""),
    verification_check: text(),
    source_session_ids: text({ mode: "json" }).notNull().$type<string[]>(),
    invocations: integer().notNull().default(0),
    helped_count: integer().notNull().default(0),
    failed_count: integer().notNull().default(0),
    reverted_count: integer().notNull().default(0),
    avg_token_overhead: integer().notNull().default(0),
    last_used_at: integer(),
    ...Timestamps,
  },
  (table) => [
    primaryKey({ name: "rsi_skill_telemetry_pk", columns: [table.scope_key, table.skill_name] }),
    index("rsi_skill_telemetry_lifecycle_idx").on(table.scope_key, table.lifecycle, table.invocations),
  ],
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
    modules: text({ mode: "json" }).notNull().$type<Array<"prompt" | "skill" | "micro_tool" | "hook" | "meta">>(),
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
