// Shipped physical definitions. Never derive historical migrations from live tables.
export const RSI_GENOME_DDL = `CREATE TABLE IF NOT EXISTS "rsi_genome_pointer" (
  "scope_key" text PRIMARY KEY NOT NULL,
  "scope" text NOT NULL,
  "project_id" text,
  "repo_path" text NOT NULL,
  "active_commit" text NOT NULL DEFAULT 'factory',
  "last_known_good_commit" text NOT NULL DEFAULT 'factory',
  "staged_commit" text,
  "pareto_commits" text NOT NULL,
  "consecutive_boot_failures" integer NOT NULL DEFAULT 0,
  "active_commit_verified_runs" integer NOT NULL DEFAULT 0,
  "auto_evolve_enabled" integer NOT NULL DEFAULT 1,
  "daily_budget_usd" real NOT NULL DEFAULT 2,
  "spent_today_usd" real NOT NULL DEFAULT 0,
  "reserved_budget_usd" real NOT NULL DEFAULT 0,
  "spent_day_utc" text NOT NULL DEFAULT '',
  "cycle_counter" integer NOT NULL DEFAULT 0,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "rsi_genome_pointer_project_idx" ON "rsi_genome_pointer" ("project_id");

CREATE TABLE IF NOT EXISTS "rsi_genome_generation" (
  "scope_key" text NOT NULL,
  "commit_sha" text NOT NULL,
  "scope" text NOT NULL,
  "project_id" text,
  "parent_commits" text NOT NULL,
  "tier" integer NOT NULL,
  "origin" text NOT NULL,
  "title" text NOT NULL,
  "hypothesis" text NOT NULL,
  "changed_assets" text NOT NULL,
  "status" text NOT NULL,
  "evaluation_status" text NOT NULL DEFAULT 'unevaluated',
  "pass_rate" real,
  "holdout_pass_rate" real,
  "token_delta_pct" real,
  "genome_bytes" integer NOT NULL DEFAULT 0,
  "smoke_boot_ok" integer NOT NULL DEFAULT 1,
  "critic_verdict" text NOT NULL DEFAULT 'skipped',
  "critic_notes" text,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  PRIMARY KEY ("scope_key", "commit_sha"),
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "rsi_genome_generation_scope_time_idx" ON "rsi_genome_generation" ("scope_key", "time_created");
CREATE INDEX IF NOT EXISTS "rsi_genome_generation_status_idx" ON "rsi_genome_generation" ("scope_key", "status");

CREATE TABLE IF NOT EXISTS "rsi_friction_event" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "session_id" text NOT NULL,
  "fingerprint" text NOT NULL,
  "kind" text NOT NULL,
  "severity" text NOT NULL,
  "summary" text NOT NULL,
  "evidence" text NOT NULL,
  "consumed_by_capsule_id" text,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "rsi_friction_fingerprint_idx" ON "rsi_friction_event" ("fingerprint", "time_created");
CREATE INDEX IF NOT EXISTS "rsi_friction_project_time_idx" ON "rsi_friction_event" ("project_id", "time_created");
CREATE INDEX IF NOT EXISTS "rsi_friction_session_idx" ON "rsi_friction_event" ("session_id");

CREATE TABLE IF NOT EXISTS "rsi_eval_capsule" (
  "id" text PRIMARY KEY NOT NULL,
  "scope_key" text NOT NULL,
  "scope" text NOT NULL,
  "project_id" text,
  "bucket" text NOT NULL,
  "fingerprint" text NOT NULL,
  "title" text NOT NULL,
  "task_prompt" text NOT NULL,
  "base_git_commit" text,
  "oracle" text NOT NULL,
  "source_session_id" text,
  "pass_streak" integer NOT NULL DEFAULT 0,
  "last_run_passed" integer,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE,
  FOREIGN KEY ("source_session_id") REFERENCES "session"("id") ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS "rsi_eval_capsule_scope_bucket_idx" ON "rsi_eval_capsule" ("scope_key", "bucket", "time_updated");
CREATE INDEX IF NOT EXISTS "rsi_eval_capsule_fingerprint_idx" ON "rsi_eval_capsule" ("scope_key", "fingerprint");

CREATE TABLE IF NOT EXISTS "rsi_skill_telemetry" (
  "scope_key" text NOT NULL,
  "skill_name" text NOT NULL,
  "scope" text NOT NULL,
  "project_id" text,
  "origin" text NOT NULL,
  "lifecycle" text NOT NULL,
  "trigger_signature" text NOT NULL DEFAULT '',
  "verification_check" text,
  "source_session_ids" text NOT NULL,
  "invocations" integer NOT NULL DEFAULT 0,
  "helped_count" integer NOT NULL DEFAULT 0,
  "failed_count" integer NOT NULL DEFAULT 0,
  "reverted_count" integer NOT NULL DEFAULT 0,
  "avg_token_overhead" integer NOT NULL DEFAULT 0,
  "last_used_at" integer,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  PRIMARY KEY ("scope_key", "skill_name"),
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "rsi_skill_telemetry_lifecycle_idx" ON "rsi_skill_telemetry" ("scope_key", "lifecycle", "invocations");`

export const RSI_AUDIT_AND_NOTES_DDL = `ALTER TABLE "rsi_genome_generation" ADD COLUMN "version_notes" text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS "rsi_audit_log" (
  "id" text PRIMARY KEY NOT NULL,
  "scope_key" text NOT NULL,
  "scope" text NOT NULL,
  "project_id" text,
  "action" text NOT NULL,
  "actor" text NOT NULL,
  "status" text NOT NULL,
  "commit_sha" text,
  "previous_commit_sha" text,
  "modules" text NOT NULL,
  "title" text NOT NULL,
  "summary" text NOT NULL,
  "details" text NOT NULL,
  "cost_usd" real NOT NULL DEFAULT 0,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "rsi_audit_log_scope_time_idx" ON "rsi_audit_log" ("scope_key", "time_created");
CREATE INDEX IF NOT EXISTS "rsi_audit_log_action_time_idx" ON "rsi_audit_log" ("action", "time_created");`
