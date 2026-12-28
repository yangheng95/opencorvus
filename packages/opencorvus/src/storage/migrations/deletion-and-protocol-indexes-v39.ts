// Fresh databases also build these tables from the frozen v15-v18 definitions.
export const RSI_DELETION_INDEXES_V39_DDL = `
CREATE INDEX "rsi_audit_log_project_idx" ON "rsi_audit_log" ("project_id");
CREATE INDEX "rsi_genome_generation_project_idx" ON "rsi_genome_generation" ("project_id");
CREATE INDEX "rsi_capsule_v16_project_idx" ON "rsi_capsule_v16" ("project_id");
CREATE INDEX "rsi_capsule_v16_source_session_idx" ON "rsi_capsule_v16" ("source_session_id");
CREATE INDEX "rsi_skill_v16_project_idx" ON "rsi_skill_v16" ("project_id");`

export const DELETION_AND_PROTOCOL_INDEXES_V39_DDL = `
CREATE INDEX "workspace_project_idx" ON "workspace" ("project_id");
CREATE INDEX "engine_task_session_idx" ON "engine_task" ("session_id");
CREATE INDEX "global_user_memory_note_source_project_idx" ON "global_user_memory_note" ("source_project_id");
CREATE INDEX "global_user_memory_note_source_session_idx" ON "global_user_memory_note" ("source_session_id");
${RSI_DELETION_INDEXES_V39_DDL}

DROP INDEX "protocol_event_task_idx";
DROP INDEX "protocol_event_session_idx";
DROP INDEX "protocol_event_interaction_idx";
DROP INDEX "protocol_event_stream_idx";
DROP INDEX "protocol_event_task_type_session_status_idx";
DROP INDEX "protocol_event_session_type_status_order_idx";
CREATE INDEX "protocol_event_task_idx" ON "protocol_event" ("task_id", "seq") WHERE "task_id" IS NOT NULL;
CREATE INDEX "protocol_event_session_idx" ON "protocol_event" ("session_id", "seq") WHERE "session_id" IS NOT NULL;
CREATE INDEX "protocol_event_interaction_idx" ON "protocol_event" ("interaction_id", "seq") WHERE "interaction_id" IS NOT NULL;
CREATE INDEX "protocol_event_stream_idx" ON "protocol_event" ("stream_id", "seq") WHERE "stream_id" IS NOT NULL;
CREATE INDEX "protocol_event_task_type_session_status_idx" ON "protocol_event" ("task_id", "type", "session_id", "emitted_at", "seq") WHERE "task_id" IS NOT NULL;
CREATE INDEX "protocol_event_session_type_status_order_idx" ON "protocol_event" ("session_id", "type", "emitted_at", "seq") WHERE "session_id" IS NOT NULL;`
