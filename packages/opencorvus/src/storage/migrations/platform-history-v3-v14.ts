// Shipped SQLite spelling. Later schema declarations apply only to fresh databases.
export const INBOX_WAKE_DDL = `ALTER TABLE "session_prompt_owner" ADD COLUMN "inbox_wake_seq" integer NOT NULL DEFAULT 0;`

export const INBOX_CLOSING_DDL = `ALTER TABLE "session_prompt_owner" ADD COLUMN "inbox_closing" integer NOT NULL DEFAULT 0;`

export const PROMPT_ACTIVE_INPUT_DDL = `ALTER TABLE "session_prompt_owner" ADD COLUMN "active_input_message_id" text;`

export const INBOX_VARIANT_DDL = `ALTER TABLE "session_inbox_item" ADD COLUMN "variant" text;`

export const CROSS_SESSION_MEMORY_DDL = `CREATE TABLE IF NOT EXISTS "global_user_memory_note" (
  "id" text PRIMARY KEY NOT NULL,
  "content" text NOT NULL,
  "source_project_id" text,
  "source_session_id" text,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("source_project_id") REFERENCES "project"("id") ON DELETE SET NULL,
  FOREIGN KEY ("source_session_id") REFERENCES "session"("id") ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS "global_user_memory_note_time_idx" ON "global_user_memory_note" ("time_created", "id");

CREATE TABLE IF NOT EXISTS "global_user_memory" (
  "id" text PRIMARY KEY NOT NULL,
  "content" text NOT NULL,
  "token_count" integer NOT NULL DEFAULT 0,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL
);

CREATE TABLE IF NOT EXISTS "memory_rollout_summary" (
  "session_id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "directory" text NOT NULL,
  "git_branch" text,
  "slug" text NOT NULL DEFAULT '',
  "title" text NOT NULL DEFAULT '',
  "outcome" text NOT NULL DEFAULT '',
  "handoff_summary" text NOT NULL DEFAULT '',
  "rollout_summary" text NOT NULL DEFAULT '',
  "keywords" text NOT NULL,
  "pointers" text NOT NULL,
  "global_preference_signals" text NOT NULL,
  "token_count" integer NOT NULL DEFAULT 0,
  "source_updated_at" integer NOT NULL DEFAULT 0,
  "extraction_status" text NOT NULL,
  "last_error" text,
  "retry_after" integer,
  "lease_id" text,
  "lease_expires_at" integer,
  "usage_count" integer NOT NULL DEFAULT 0,
  "last_used_at" integer,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "memory_rollout_project_rank_idx" ON "memory_rollout_summary" ("project_id", "extraction_status", "usage_count", "time_updated");
CREATE INDEX IF NOT EXISTS "memory_rollout_project_source_idx" ON "memory_rollout_summary" ("project_id", "source_updated_at");

CREATE TRIGGER IF NOT EXISTS memory_rollout_fts_delete
AFTER DELETE ON memory_rollout_summary
FOR EACH ROW
BEGIN
  DELETE FROM memory_rollout_fts WHERE session_id = OLD.session_id;
END;`

export const WELCOME_SUGGESTION_CACHE_DDL = `CREATE TABLE IF NOT EXISTS "welcome_suggestion_cache" (
  "scope_key" text NOT NULL,
  "locale" text NOT NULL,
  "project_id" text,
  "suggestions" text NOT NULL,
  "source_digest" text NOT NULL DEFAULT '',
  "lease_id" text,
  "lease_expires_at" integer,
  "retry_after" integer,
  "last_error" text,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  PRIMARY KEY ("scope_key", "locale"),
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "welcome_suggestion_project_idx" ON "welcome_suggestion_cache" ("project_id");`

export const INPUT_REFERENCE_INDEX_DDL = `DROP INDEX engine_task_root_ingress_epoch_idx;
CREATE INDEX IF NOT EXISTS engine_task_root_ingress_source_id_idx
  ON engine_task_root_ingress (source_id);
CREATE INDEX IF NOT EXISTS protocol_event_input_message_idx
  ON protocol_event (json_extract(payload, '$.inputMessageID'))
  WHERE json_extract(payload, '$.inputMessageID') IS NOT NULL;`
