// Shipped OCV2 v1 tables and indexes, captured before v23. Never render from live Drizzle declarations.
// Preserve the space before the newline in the original process binding index.
export const OCV2_V1_TABLES_AND_INDEXES = String.raw`CREATE TABLE IF NOT EXISTS "automation_definition_tombstone" (
  "id" text PRIMARY KEY NOT NULL,
  "definition_id" text NOT NULL,
  "revision" integer NOT NULL,
  "tool_part_id" text,
  "tool_input_digest" text,
  "time_created" integer NOT NULL,
  CONSTRAINT "automation_tombstone_tool_causation_shape" CHECK (
      ("tool_part_id" IS NULL AND "tool_input_digest" IS NULL)
      OR ("tool_part_id" IS NOT NULL AND "tool_input_digest" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "automation_definition_tombstone_revision_idx" ON "automation_definition_tombstone" ("definition_id", "revision");
CREATE INDEX IF NOT EXISTS "automation_definition_tombstone_latest_idx" ON "automation_definition_tombstone" ("definition_id", "revision");
CREATE UNIQUE INDEX IF NOT EXISTS "automation_definition_tombstone_tool_occurrence_idx" ON "automation_definition_tombstone" ("tool_part_id") WHERE "tool_part_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "automation_delay_settlement" (
  "definition_id" text PRIMARY KEY NOT NULL,
  "disposition" text NOT NULL,
  "assistant_message_id" text NOT NULL,
  "accepted_input_message_ids" text NOT NULL,
  "fire_id" text,
  "time_created" integer NOT NULL,
  CONSTRAINT "automation_delay_settlement_shape" CHECK (
      ("disposition"='input_accepted')
      OR ("disposition"='due_accepted' AND "fire_id" IS NOT NULL)
    )
);
CREATE INDEX IF NOT EXISTS "automation_delay_settlement_assistant_idx" ON "automation_delay_settlement" ("assistant_message_id");

CREATE TABLE IF NOT EXISTS "automation_fire_attempt_receipt" (
  "attempt_id" text PRIMARY KEY NOT NULL,
  "outcome" text NOT NULL,
  "retry_at" integer,
  "error" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("attempt_id") REFERENCES "automation_fire_attempt"("id") ON DELETE RESTRICT,
  CONSTRAINT "automation_fire_attempt_receipt_shape" CHECK (
      ("outcome"='reserved' AND "retry_at" IS NULL AND "error" IS NULL)
      OR ("outcome"='retry_wait' AND "retry_at" IS NOT NULL AND "error" IS NOT NULL)
      OR ("outcome"='failed' AND "retry_at" IS NULL AND "error" IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS "automation_fire_attempt" (
  "id" text PRIMARY KEY NOT NULL,
  "fire_id" text NOT NULL,
  "ordinal" integer NOT NULL,
  "owner_occurrence_id" text NOT NULL,
  "lease_id" text NOT NULL,
  "lease_grant_ordinal" integer NOT NULL,
  "lease_expires_at" integer NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("fire_id") REFERENCES "automation_fire"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("lease_id") REFERENCES "engine_control_activation_lease"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("lease_id", "lease_grant_ordinal") REFERENCES "engine_control_activation_lease_grant"("lease_id", "ordinal") ON DELETE RESTRICT,
  CONSTRAINT "automation_fire_attempt_positive_ordinal" CHECK ("ordinal">0),
  CONSTRAINT "automation_fire_attempt_positive_lease_grant_ordinal" CHECK ("lease_grant_ordinal">0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "automation_fire_attempt_ordinal_idx" ON "automation_fire_attempt" ("fire_id", "ordinal");
CREATE INDEX IF NOT EXISTS "automation_fire_attempt_owner_idx" ON "automation_fire_attempt" ("owner_occurrence_id");

CREATE TABLE IF NOT EXISTS "automation_fire_frontier" (
  "definition_id" text PRIMARY KEY NOT NULL,
  "automation_revision_id" text NOT NULL,
  "fire_id" text NOT NULL,
  "available_at" integer NOT NULL,
  FOREIGN KEY ("automation_revision_id") REFERENCES "automation"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("fire_id") REFERENCES "automation_fire"("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS "automation_fire_frontier_fire_idx" ON "automation_fire_frontier" ("fire_id");
CREATE INDEX IF NOT EXISTS "automation_fire_frontier_due_idx" ON "automation_fire_frontier" ("available_at", "definition_id", "fire_id");

CREATE TABLE IF NOT EXISTS "automation_fire" (
  "id" text PRIMARY KEY NOT NULL,
  "automation_revision_id" text NOT NULL,
  "scheduled_due_at" integer NOT NULL,
  "origin" text NOT NULL,
  "tool_part_id" text,
  "input_digest" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("automation_revision_id") REFERENCES "automation"("id") ON DELETE RESTRICT,
  CONSTRAINT "automation_fire_origin_shape" CHECK (
      ("origin"='scheduled' AND "tool_part_id" IS NULL AND "input_digest" IS NULL)
      OR ("origin"='manual_api' AND "tool_part_id" IS NULL AND "input_digest" IS NULL)
      OR ("origin"='manual_tool' AND "tool_part_id" IS NOT NULL AND "input_digest" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "automation_fire_scheduled_occurrence_idx" ON "automation_fire" ("automation_revision_id", "scheduled_due_at") WHERE "origin"='scheduled';
CREATE UNIQUE INDEX IF NOT EXISTS "automation_fire_tool_occurrence_idx" ON "automation_fire" ("tool_part_id") WHERE "tool_part_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "automation_fire_revision_frontier_idx" ON "automation_fire" ("automation_revision_id", "scheduled_due_at", "time_created", "id");
CREATE INDEX IF NOT EXISTS "automation_fire_due_idx" ON "automation_fire" ("scheduled_due_at");

CREATE TABLE IF NOT EXISTS "automation_project_target" (
  "automation_revision_id" text NOT NULL,
  "project_id" text NOT NULL,
  "position" integer NOT NULL,
  PRIMARY KEY ("automation_revision_id", "project_id"),
  FOREIGN KEY ("automation_revision_id") REFERENCES "automation"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "automation_project_target_project_idx" ON "automation_project_target" ("project_id");

CREATE TABLE IF NOT EXISTS "automation_run_receipt" (
  "id" text PRIMARY KEY NOT NULL,
  "run_id" text NOT NULL,
  "outcome" text NOT NULL,
  "disposition" text,
  "closure_event_id" text,
  "retry_at" integer,
  "error" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("run_id") REFERENCES "automation_run"("id") ON DELETE CASCADE,
  FOREIGN KEY ("closure_event_id") REFERENCES "protocol_event"("id") ON DELETE RESTRICT,
  CONSTRAINT "automation_run_receipt_shape" CHECK (
      ("outcome"='retry_wait' AND "disposition" IS NULL AND "closure_event_id" IS NULL AND "retry_at" IS NOT NULL AND "error" IS NOT NULL)
      OR ("outcome"='succeeded' AND "disposition" IS NULL AND "closure_event_id" IS NULL AND "retry_at" IS NULL AND "error" IS NULL)
      OR ("outcome"='failed' AND "disposition" IS NULL AND "closure_event_id" IS NULL AND "retry_at" IS NULL AND "error" IS NOT NULL)
      OR ("outcome"='disposition' AND "disposition"='mission_closed' AND "closure_event_id" IS NOT NULL AND "retry_at" IS NULL AND "error" IS NULL)
      OR ("outcome"='disposition' AND "disposition" IN ('target_deleted','superseded','owner_unresolved') AND "closure_event_id" IS NULL AND "retry_at" IS NULL AND "error" IS NULL)
    )
);
CREATE INDEX IF NOT EXISTS "automation_run_receipt_run_idx" ON "automation_run_receipt" ("run_id", "time_created");
CREATE UNIQUE INDEX IF NOT EXISTS "automation_run_terminal_receipt_idx" ON "automation_run_receipt" ("run_id") WHERE "outcome" <> 'retry_wait';

CREATE TABLE IF NOT EXISTS "automation_run" (
  "id" text PRIMARY KEY NOT NULL,
  "automation_revision_id" text NOT NULL,
  "fire_id" text NOT NULL,
  "target_project_id" text,
  "target_project_generation" text,
  "mission_opened_event_id" text,
  "mission_disposition" text,
  "mission_closure_event_id" text,
  "started_at" integer NOT NULL,
  FOREIGN KEY ("automation_revision_id") REFERENCES "automation"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("fire_id") REFERENCES "automation_fire"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("mission_opened_event_id") REFERENCES "protocol_event"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("mission_closure_event_id") REFERENCES "protocol_event"("id") ON DELETE RESTRICT,
  CONSTRAINT "automation_run_mission_reservation_shape" CHECK (
      ("mission_opened_event_id" IS NULL AND "mission_disposition" IS NULL AND "mission_closure_event_id" IS NULL)
      OR ("mission_opened_event_id" IS NOT NULL AND "mission_disposition" IS NULL AND "mission_closure_event_id" IS NULL)
      OR ("mission_opened_event_id" IS NULL AND "mission_disposition"='mission_closed' AND "mission_closure_event_id" IS NOT NULL)
    )
);
CREATE INDEX IF NOT EXISTS "automation_run_automation_idx" ON "automation_run" ("automation_revision_id");
CREATE INDEX IF NOT EXISTS "automation_run_fire_idx" ON "automation_run" ("fire_id");
CREATE INDEX IF NOT EXISTS "automation_run_project_idx" ON "automation_run" ("target_project_id");
CREATE INDEX IF NOT EXISTS "automation_run_started_at_idx" ON "automation_run" ("started_at");

CREATE TABLE IF NOT EXISTS "automation" (
  "id" text PRIMARY KEY NOT NULL,
  "definition_id" text NOT NULL,
  "revision" integer NOT NULL,
  "project_id" text,
  "session_id" text,
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "scope" text,
  "recurrence" text,
  "execution_mode" text NOT NULL DEFAULT 'local',
  "model_provider_id" text,
  "model_id" text,
  "reasoning_effort" text,
  "surface" text,
  "prompt" text NOT NULL,
  "agent" text NOT NULL DEFAULT 'default',
  "status" text NOT NULL DEFAULT 'active',
  "due_at" integer,
  "tool_part_id" text,
  "tool_input_digest" text,
  "time_created" integer NOT NULL,
  CONSTRAINT "automation_definition_tool_causation_shape" CHECK (
      ("tool_part_id" IS NULL AND "tool_input_digest" IS NULL)
      OR ("tool_part_id" IS NOT NULL AND "tool_input_digest" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "automation_definition_revision_idx" ON "automation" ("definition_id", "revision");
CREATE INDEX IF NOT EXISTS "automation_definition_latest_idx" ON "automation" ("definition_id", "revision");
CREATE INDEX IF NOT EXISTS "automation_session_delay_frontier_idx" ON "automation" ("session_id", "kind", "status", "definition_id", "revision", "id");
CREATE INDEX IF NOT EXISTS "automation_project_idx" ON "automation" ("project_id");
CREATE INDEX IF NOT EXISTS "automation_due_at_idx" ON "automation" ("due_at");
CREATE UNIQUE INDEX IF NOT EXISTS "automation_definition_tool_occurrence_idx" ON "automation" ("tool_part_id") WHERE "tool_part_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "bus_publication_attempt_receipt" (
  "id" text PRIMARY KEY NOT NULL,
  "occurrence_id" text NOT NULL,
  "error" text NOT NULL,
  "retry_at" integer NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("occurrence_id") REFERENCES "bus_publication_outbox"("occurrence_id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "bus_publication_attempt_receipt_idx" ON "bus_publication_attempt_receipt" ("occurrence_id", "time_created");

CREATE TABLE IF NOT EXISTS "bus_publication_delivery_receipt" (
  "id" text PRIMARY KEY NOT NULL,
  "occurrence_id" text NOT NULL,
  "phase" text NOT NULL,
  "subscriber_id" text NOT NULL,
  "outcome" text NOT NULL,
  "error" text,
  "retry_at" integer,
  "time_created" integer NOT NULL,
  CONSTRAINT "bus_publication_delivery_receipt_shape" CHECK (
      ("outcome"='succeeded' AND "error" IS NULL AND "retry_at" IS NULL)
      OR ("outcome"='ignored' AND "retry_at" IS NULL)
      OR ("outcome"='failed' AND "error" IS NOT NULL AND "retry_at" IS NULL)
    )
);
CREATE INDEX IF NOT EXISTS "bus_publication_delivery_receipt_idx" ON "bus_publication_delivery_receipt" ("occurrence_id", "phase", "subscriber_id", "time_created");
CREATE UNIQUE INDEX IF NOT EXISTS "bus_publication_delivery_terminal_idx" ON "bus_publication_delivery_receipt" ("occurrence_id", "phase", "subscriber_id") WHERE "outcome" IN ('succeeded','ignored');

CREATE TABLE IF NOT EXISTS "bus_publication_delivery" (
  "occurrence_id" text NOT NULL,
  "phase" text NOT NULL,
  "subscriber_id" text NOT NULL,
  "effect_contract" text,
  "time_created" integer NOT NULL,
  PRIMARY KEY ("occurrence_id", "phase", "subscriber_id"),
  FOREIGN KEY ("occurrence_id") REFERENCES "bus_publication_outbox"("occurrence_id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "bus_publication_delivery_phase_idx" ON "bus_publication_delivery" ("occurrence_id", "phase");

CREATE TABLE IF NOT EXISTS "bus_publication_outbox" (
  "occurrence_id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "directory" text NOT NULL,
  "event_type" text NOT NULL,
  "properties" text NOT NULL,
  "causation" text,
  "time_created" integer NOT NULL,
  CONSTRAINT "bus_publication_outbox_task_status_is_projection" CHECK ("event_type" <> 'task.updated' OR json_type("properties", '$.status') IS NULL)
);
CREATE INDEX IF NOT EXISTS "bus_publication_outbox_project_idx" ON "bus_publication_outbox" ("project_id", "time_created");
CREATE INDEX IF NOT EXISTS "bus_publication_outbox_message_move_idx" ON "bus_publication_outbox" ("project_id", json_extract("properties", '$.info.id'), json_extract("properties", '$.sourceSessionID'), json_extract("properties", '$.info.sessionID')) WHERE "event_type" = 'message.moved';
CREATE INDEX IF NOT EXISTS "bus_publication_outbox_part_removal_idx" ON "bus_publication_outbox" ("project_id", json_extract("properties", '$.messageID'), json_extract("properties", '$.sessionID'), json_extract("properties", '$.partID'), json_extract("properties", '$.partType')) WHERE "event_type" = 'message.part.removed';

CREATE TABLE IF NOT EXISTS "bus_publication_owner" (
  "occurrence_id" text PRIMARY KEY NOT NULL,
  "project_generation" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("occurrence_id") REFERENCES "bus_publication_outbox"("occurrence_id") ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS "bus_publication_phase_receipt" (
  "id" text PRIMARY KEY NOT NULL,
  "occurrence_id" text NOT NULL,
  "phase" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("occurrence_id") REFERENCES "bus_publication_outbox"("occurrence_id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "bus_publication_phase_receipt_idx" ON "bus_publication_phase_receipt" ("occurrence_id", "phase");

CREATE TABLE IF NOT EXISTS "channel_ingress_accepted" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "project_generation" text,
  "effect" text,
  "platform" text NOT NULL,
  "request_id" text NOT NULL,
  "input" text NOT NULL,
  "time_created" integer NOT NULL,
  CONSTRAINT "channel_ingress_payload_owner_shape" CHECK (
      json_type("input", '$.platform') IS NULL
      AND json_type("input", '$.request_id') IS NULL
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "channel_ingress_accepted_source_idx" ON "channel_ingress_accepted" ("project_id", "platform", "request_id");
CREATE INDEX IF NOT EXISTS "channel_ingress_accepted_project_time_idx" ON "channel_ingress_accepted" ("project_id", "time_created");

CREATE TABLE IF NOT EXISTS "channel_ingress_outcome" (
  "request_id" text PRIMARY KEY NOT NULL,
  "result" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("request_id") REFERENCES "channel_ingress_accepted"("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "control_account" (
  "email" text NOT NULL,
  "url" text NOT NULL,
  "access_token" text NOT NULL,
  "refresh_token" text NOT NULL,
  "token_expiry" integer,
  "active" integer NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  PRIMARY KEY ("email", "url")
);

CREATE TABLE IF NOT EXISTS "database_authority" (
  "key" text PRIMARY KEY NOT NULL,
  "instance_id" text NOT NULL,
  "time_created" integer NOT NULL
);

CREATE TABLE IF NOT EXISTS "database_derived_index" (
  "name" text PRIMARY KEY NOT NULL,
  "definition_version" text NOT NULL,
  "rebuilt_at" integer NOT NULL
);

CREATE TABLE IF NOT EXISTS "decision_log" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "goal_id" text,
  "phase" text NOT NULL,
  "key" text NOT NULL,
  "value" text NOT NULL,
  "reason" text NOT NULL,
  "time_created" integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "decision_log_task_idx" ON "decision_log" ("task_id");
CREATE INDEX IF NOT EXISTS "decision_log_task_key_idx" ON "decision_log" ("task_id", "key");

CREATE TABLE IF NOT EXISTS "engine_artifact_catalog_revision" (
  "revision" integer PRIMARY KEY NOT NULL
);

CREATE TABLE IF NOT EXISTS "engine_artifact" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "kind" text NOT NULL,
  "label" text NOT NULL,
  "payload" text,
  "payload_sha256" text NOT NULL DEFAULT '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b',
  "payload_bytes" integer NOT NULL DEFAULT 4,
  "payload_block_sha256s" text NOT NULL,
  "payload_block_index_sha256" text NOT NULL,
  "catalog_artifact_type" text,
  "catalog_schema_diagnostic" text,
  "catalog_producer" text,
  "catalog_import_source_task_id" text,
  "catalog_resource_count" integer NOT NULL DEFAULT 0,
  "catalog_resource_media_types" text NOT NULL DEFAULT '[]',
  "catalog_search_text" text NOT NULL DEFAULT '',
  "catalog_search_text_truncated" integer NOT NULL DEFAULT 0,
  "catalog_metadata_sha256" text NOT NULL,
  "catalog_revision" integer NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE,
  FOREIGN KEY ("catalog_revision") REFERENCES "engine_artifact_catalog_revision"("revision") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS "engine_artifact_partition_authority_idx" ON "engine_artifact" ("id", "task_id", "kind");
CREATE UNIQUE INDEX IF NOT EXISTS "engine_artifact_catalog_revision_idx" ON "engine_artifact" ("catalog_revision");
CREATE INDEX IF NOT EXISTS "engine_artifact_task_kind_latest_idx" ON "engine_artifact" ("task_id", "kind", "time_created", "id");
CREATE INDEX IF NOT EXISTS "engine_artifact_invalid_task_process_binding_idx" ON "engine_artifact" ("id") WHERE${" "}
  kind = 'task_execution_capsule_binding'
  AND CASE
    WHEN payload IS NULL OR json_valid(payload) = 0 OR json_type(payload) <> 'object' THEN 1
    WHEN (
  json_extract(payload, '$.protocol') = 'task-native-process-binding-v2'
  AND json_remove(
    payload,
    '$.protocol', '$.task_id', '$.project_id', '$.package_revision_sha256', '$.mode',
    '$.logical_workspace_root', '$.workspace_root', '$.initial_tree_sha256', '$.time_created'
  ) = '{}'
  AND json_type(payload, '$.task_id') = 'text' AND length(json_extract(payload, '$.task_id')) > 0
  AND json_type(payload, '$.project_id') = 'text' AND length(json_extract(payload, '$.project_id')) > 0
  AND json_type(payload, '$.package_revision_sha256') = 'text' AND length(json_extract(payload, '$.package_revision_sha256')) = 64 AND json_extract(payload, '$.package_revision_sha256') NOT GLOB '*[^a-f0-9]*'
  AND json_type(payload, '$.mode') = 'text'
  AND json_extract(payload, '$.mode') = 'native'
  AND json_type(payload, '$.logical_workspace_root') = 'text' AND length(json_extract(payload, '$.logical_workspace_root')) > 0
  AND json_type(payload, '$.workspace_root') = 'text' AND length(json_extract(payload, '$.workspace_root')) > 0
  AND json_type(payload, '$.initial_tree_sha256') = 'text' AND length(json_extract(payload, '$.initial_tree_sha256')) = 64 AND json_extract(payload, '$.initial_tree_sha256') NOT GLOB '*[^a-f0-9]*'
  AND json_type(payload, '$.time_created') = 'integer' AND json_extract(payload, '$.time_created') BETWEEN 0 AND 9007199254740991
) OR (
  json_extract(payload, '$.protocol') = 'task-execution-capsule-binding-v2'
  AND json_remove(
    payload,
    '$.protocol', '$.task_id', '$.project_id', '$.package_revision_sha256',
    '$.runtime_descriptor_sha256', '$.runtime_identity_sha256', '$.logical_workspace_root',
    '$.workspace', '$.network', '$.resources', '$.time_created'
  ) = '{}'
  AND json_type(payload, '$.task_id') = 'text' AND length(json_extract(payload, '$.task_id')) > 0
  AND json_type(payload, '$.project_id') = 'text' AND length(json_extract(payload, '$.project_id')) > 0
  AND json_type(payload, '$.package_revision_sha256') = 'text' AND length(json_extract(payload, '$.package_revision_sha256')) = 64 AND json_extract(payload, '$.package_revision_sha256') NOT GLOB '*[^a-f0-9]*'
  AND json_type(payload, '$.runtime_descriptor_sha256') = 'text' AND length(json_extract(payload, '$.runtime_descriptor_sha256')) = 64 AND json_extract(payload, '$.runtime_descriptor_sha256') NOT GLOB '*[^a-f0-9]*'
  AND json_type(payload, '$.runtime_identity_sha256') = 'text' AND length(json_extract(payload, '$.runtime_identity_sha256')) = 64 AND json_extract(payload, '$.runtime_identity_sha256') NOT GLOB '*[^a-f0-9]*'
  AND json_type(payload, '$.logical_workspace_root') = 'text' AND length(json_extract(payload, '$.logical_workspace_root')) > 0
  AND json_type(payload, '$.workspace') = 'object'
  AND json_remove(json_extract(payload, '$.workspace'), '$.root', '$.initial_tree_sha256', '$.access') = '{}'
  AND json_type(payload, '$.workspace.root') = 'text' AND length(json_extract(payload, '$.workspace.root')) > 0
  AND json_type(payload, '$.workspace.initial_tree_sha256') = 'text' AND length(json_extract(payload, '$.workspace.initial_tree_sha256')) = 64 AND json_extract(payload, '$.workspace.initial_tree_sha256') NOT GLOB '*[^a-f0-9]*'
  AND json_type(payload, '$.workspace.access') = 'text'
  AND json_extract(payload, '$.workspace.access') = 'read_write'
  AND json_type(payload, '$.network') = 'text'
  AND json_extract(payload, '$.network') = 'none'
  AND json_type(payload, '$.resources') = 'object'
  AND json_remove(
    json_extract(payload, '$.resources'),
    '$.memory_max_bytes', '$.tasks_max', '$.nofile_max', '$.tmpfs_max_bytes', '$.cpu_quota_percent'
  ) = '{}'
  AND json_type(payload, '$.resources.memory_max_bytes') = 'integer' AND json_extract(payload, '$.resources.memory_max_bytes') BETWEEN 1 AND 9007199254740991
  AND json_type(payload, '$.resources.tasks_max') = 'integer' AND json_extract(payload, '$.resources.tasks_max') BETWEEN 1 AND 9007199254740991
  AND json_type(payload, '$.resources.nofile_max') = 'integer' AND json_extract(payload, '$.resources.nofile_max') BETWEEN 1 AND 9007199254740991
  AND json_type(payload, '$.resources.tmpfs_max_bytes') = 'integer' AND json_extract(payload, '$.resources.tmpfs_max_bytes') BETWEEN 1 AND 9007199254740991
  AND json_type(payload, '$.resources.cpu_quota_percent') IN ('integer', 'real')
  AND json_extract(payload, '$.resources.cpu_quota_percent') > 0
  AND json_extract(payload, '$.resources.cpu_quota_percent') <= 100
  AND json_type(payload, '$.time_created') = 'integer' AND json_extract(payload, '$.time_created') BETWEEN 0 AND 9007199254740991
) THEN 0
    ELSE 1
  END = 1
;
CREATE UNIQUE INDEX IF NOT EXISTS "engine_dispatch_lineage_direct_tool_occurrence_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.tool_part_id'), json_extract("payload", '$.tool_call_id')) WHERE "kind" = 'dispatch_lineage' AND json_extract("payload", '$.tool_name') = 'dispatch_agent';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_dispatch_lineage_collection_member_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.tool_part_id'), json_extract("payload", '$.tool_call_id'), json_extract("payload", '$.collection_member_index')) WHERE "kind" = 'dispatch_lineage' AND json_extract("payload", '$.tool_name') = 'dispatch_agents';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_dispatch_lineage_dispatch_id_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.dispatch_id')) WHERE "kind" = 'dispatch_lineage';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_dispatch_settlement_dispatch_id_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.dispatch_id')) WHERE "kind" = 'dispatch_settlement';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_dispatch_delivery_disposition_dispatch_id_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.dispatch_id')) WHERE "kind" = 'dispatch_delivery_disposition';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_task_root_ingress_disposition_ingress_idx" ON "engine_artifact" ("task_id", "kind", json_extract("payload", '$.ingress_id')) WHERE "kind" = 'task_root_ingress_disposition';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_dispatch_lineage_coordination_action_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.coordination_action_id')) WHERE "kind" = 'dispatch_lineage' AND json_type("payload", '$.coordination_action_id') = 'text';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_agent_coordination_worker_occurrence_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.session_id'), json_extract("payload", '$.message_id'), json_extract("payload", '$.tool_call_id')) WHERE "kind" = 'agent_coordination_request' AND json_extract("payload", '$.origin') = 'worker_handoff';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_agent_coordination_worker_lineage_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.dispatch_lineage_id')) WHERE "kind" = 'agent_coordination_request' AND json_extract("payload", '$.origin') = 'worker_handoff';
CREATE INDEX IF NOT EXISTS "engine_agent_coordination_request_session_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.execution_epoch'), json_extract("payload", '$.session_id'), "time_created", "id") WHERE "kind" = 'agent_coordination_request';
CREATE INDEX IF NOT EXISTS "engine_agent_coordination_request_epoch_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.execution_epoch'), "time_created", "id") WHERE "kind" = 'agent_coordination_request';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_agent_coordination_frontier_winner_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.request_id'), json_extract("payload", '$.frontier_id')) WHERE "kind" = 'agent_coordination_response';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_agent_coordination_response_tool_occurrence_idx" ON "engine_artifact" (json_extract("payload", '$.orchestrator_tool_part_id')) WHERE "kind" = 'agent_coordination_response';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_agent_coordination_action_response_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.response_id')) WHERE "kind" = 'agent_coordination_action';
CREATE INDEX IF NOT EXISTS "engine_agent_coordination_action_request_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.request_id'), "time_created", "id") WHERE "kind" = 'agent_coordination_action';
CREATE INDEX IF NOT EXISTS "engine_agent_coordination_outcome_action_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.action_id'), "time_created", "id") WHERE "kind" = 'agent_coordination_action_outcome';
CREATE INDEX IF NOT EXISTS "engine_agent_coordination_outcome_request_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.request_id'), json_extract("payload", '$.status'), "time_created", "id") WHERE "kind" = 'agent_coordination_action_outcome';
CREATE UNIQUE INDEX IF NOT EXISTS "engine_agent_coordination_action_terminal_idx" ON "engine_artifact" ("task_id", json_extract("payload", '$.action_id')) WHERE "kind" = 'agent_coordination_action_outcome' AND json_extract("payload", '$.status') IN ('completed','failed');

CREATE TABLE IF NOT EXISTS "engine_artifact_version" (
  "artifact_id" text NOT NULL,
  "task_id" text NOT NULL,
  "kind" text NOT NULL,
  "label" text NOT NULL,
  "payload" text NOT NULL,
  "payload_sha256" text NOT NULL,
  "payload_bytes" integer NOT NULL,
  "payload_block_sha256s" text NOT NULL,
  "payload_block_index_sha256" text NOT NULL,
  "catalog_artifact_type" text,
  "catalog_schema_diagnostic" text,
  "catalog_producer" text,
  "catalog_import_source_task_id" text,
  "catalog_resource_count" integer NOT NULL,
  "catalog_resource_media_types" text NOT NULL,
  "catalog_search_text" text NOT NULL,
  "catalog_search_text_truncated" integer NOT NULL,
  "catalog_metadata_sha256" text NOT NULL,
  "catalog_revision" integer NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  PRIMARY KEY ("artifact_id", "catalog_revision"),
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE,
  FOREIGN KEY ("catalog_revision") REFERENCES "engine_artifact_catalog_revision"("revision") ON DELETE RESTRICT,
  FOREIGN KEY ("artifact_id", "task_id", "kind") REFERENCES "engine_artifact"("id", "task_id", "kind") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "engine_artifact_version_catalog_revision_idx" ON "engine_artifact_version" ("catalog_revision");
CREATE INDEX IF NOT EXISTS "engine_artifact_version_task_revision_idx" ON "engine_artifact_version" ("task_id", "catalog_revision", "artifact_id");
CREATE INDEX IF NOT EXISTS "engine_artifact_version_artifact_sha_idx" ON "engine_artifact_version" ("artifact_id", "payload_sha256", "catalog_revision" DESC);

CREATE TABLE IF NOT EXISTS "engine_browser_preview_target_identity" (
  "task_id" text NOT NULL,
  "canonical_url" text NOT NULL,
  "artifact_id" text NOT NULL,
  PRIMARY KEY ("task_id", "canonical_url"),
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE,
  FOREIGN KEY ("artifact_id") REFERENCES "engine_artifact"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "engine_browser_preview_target_identity_artifact_idx" ON "engine_browser_preview_target_identity" ("artifact_id");

CREATE TABLE IF NOT EXISTS "engine_build_observation_cleanup_receipt" (
  "id" text PRIMARY KEY NOT NULL,
  "observation_id" text NOT NULL,
  "outcome" text NOT NULL,
  "error" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("observation_id") REFERENCES "engine_build_observation_cleanup"("observation_id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "engine_build_observation_cleanup_receipt_idx" ON "engine_build_observation_cleanup_receipt" ("observation_id", "time_created");

CREATE TABLE IF NOT EXISTS "engine_build_observation_cleanup" (
  "observation_id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "git_dir" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "engine_build_observation_cleanup_task_idx" ON "engine_build_observation_cleanup" ("task_id");

CREATE TABLE IF NOT EXISTS "engine_channel_binding" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "platform" text NOT NULL,
  "channel" text NOT NULL,
  "thread" text NOT NULL,
  "payload" text,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "engine_channel_task_idx" ON "engine_channel_binding" ("task_id");
CREATE UNIQUE INDEX IF NOT EXISTS "engine_channel_binding_thread_idx" ON "engine_channel_binding" ("platform", "channel", "thread");

CREATE TABLE IF NOT EXISTS "engine_control_activation_lease_grant" (
  "lease_id" text NOT NULL,
  "ordinal" integer NOT NULL,
  "expires_at" integer NOT NULL,
  "time_created" integer NOT NULL,
  PRIMARY KEY ("lease_id", "ordinal"),
  FOREIGN KEY ("lease_id") REFERENCES "engine_control_activation_lease"("id") ON DELETE RESTRICT,
  CONSTRAINT "engine_control_activation_lease_grant_positive_ordinal" CHECK ("ordinal">0),
  CONSTRAINT "engine_control_activation_lease_grant_future_expiry" CHECK ("expires_at">"time_created")
);
CREATE INDEX IF NOT EXISTS "engine_control_activation_lease_grant_time_idx" ON "engine_control_activation_lease_grant" ("lease_id", "time_created", "ordinal");

CREATE TABLE IF NOT EXISTS "engine_control_activation_lease" (
  "id" text PRIMARY KEY NOT NULL,
  "target" text NOT NULL,
  "target_id" text NOT NULL,
  "owner_occurrence_id" text NOT NULL,
  "time_activated" integer NOT NULL,
  "expires_at" integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "engine_control_activation_owner_idx" ON "engine_control_activation_lease" ("target", "target_id", "owner_occurrence_id");
CREATE INDEX IF NOT EXISTS "engine_control_activation_target_idx" ON "engine_control_activation_lease" ("target", "target_id", "time_activated", "id");
CREATE INDEX IF NOT EXISTS "engine_control_activation_expiry_idx" ON "engine_control_activation_lease" ("expires_at");

CREATE TABLE IF NOT EXISTS "engine_git_checkpoint_outcome" (
  "request_id" text PRIMARY KEY NOT NULL,
  "result" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("request_id") REFERENCES "engine_git_checkpoint_request"("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "engine_git_checkpoint_request" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "stage" text NOT NULL,
  "operation_key" text NOT NULL,
  "input" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "engine_git_checkpoint_request_operation_idx" ON "engine_git_checkpoint_request" ("task_id", "operation_key");
CREATE INDEX IF NOT EXISTS "engine_git_checkpoint_request_task_time_idx" ON "engine_git_checkpoint_request" ("task_id", "time_created");

CREATE TABLE IF NOT EXISTS "engine_goal" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "requirement_set_artifact_id" text,
  "requirement_set_artifact_revision" integer,
  "requirement_set_artifact_sha256" text,
  "contract_graph_artifact_id" text,
  "contract_graph_artifact_revision" integer,
  "contract_graph_artifact_sha256" text,
  "supersede_of" text,
  "title" text NOT NULL,
  "slug" text NOT NULL,
  "objective" text NOT NULL,
  "acceptance_specs" text NOT NULL DEFAULT '[]',
  "owned_paths" text NOT NULL DEFAULT '[]',
  "kind" text NOT NULL DEFAULT 'feature',
  "priority" text NOT NULL DEFAULT 'blocking',
  "source" text NOT NULL DEFAULT 'orchestrator',
  "order_index" integer NOT NULL DEFAULT 0,
  "metadata" text,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE,
  FOREIGN KEY ("supersede_of") REFERENCES "engine_goal"("id") ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS "engine_goal_task_idx" ON "engine_goal" ("task_id");
CREATE INDEX IF NOT EXISTS "engine_goal_requirement_set_idx" ON "engine_goal" ("requirement_set_artifact_id");
CREATE INDEX IF NOT EXISTS "engine_goal_contract_graph_idx" ON "engine_goal" ("contract_graph_artifact_id");
CREATE INDEX IF NOT EXISTS "engine_goal_supersede_idx" ON "engine_goal" ("supersede_of");

CREATE TABLE IF NOT EXISTS "engine_interaction_outcome" (
  "id" text PRIMARY KEY NOT NULL,
  "interaction_id" text NOT NULL,
  "source_occurrence_id" text,
  "outcome" text,
  "response" text,
  "time_created" integer,
  FOREIGN KEY ("interaction_id") REFERENCES "engine_interaction_request"("id") ON DELETE CASCADE,
  CONSTRAINT "engine_interaction_outcome_owner_shape" CHECK (
      ("source_occurrence_id" IS NOT NULL AND "outcome" IS NULL AND "response" IS NULL AND "time_created" IS NULL)
      OR
      ("source_occurrence_id" IS NULL AND "outcome" IS NOT NULL AND "response" IS NOT NULL AND "time_created" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "engine_interaction_outcome_request_idx" ON "engine_interaction_outcome" ("interaction_id");
CREATE UNIQUE INDEX IF NOT EXISTS "engine_interaction_outcome_source_idx" ON "engine_interaction_outcome" ("source_occurrence_id") WHERE "source_occurrence_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "engine_interaction_request" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text,
  "source_kind" text,
  "source_id" text,
  "session_id" text,
  "external_id" text,
  "request_type" text,
  "title" text,
  "body" text,
  "payload" text,
  "time_created" integer,
  CONSTRAINT "engine_interaction_request_owner_shape" CHECK (
      ("source_kind" IS NOT NULL AND "source_id" IS NOT NULL AND "task_id" IS NULL AND "session_id" IS NULL AND "external_id" IS NULL
        AND "request_type" IS NULL AND "title" IS NULL AND "body" IS NULL
        AND "payload" IS NULL AND "time_created" IS NULL)
      OR
      ("source_kind" IS NULL AND "source_id" IS NULL AND "task_id" IS NOT NULL AND "session_id" IS NOT NULL AND "external_id" IS NOT NULL
        AND "request_type" IS NOT NULL AND "title" IS NOT NULL AND "body" IS NOT NULL
        AND "payload" IS NOT NULL AND "time_created" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "engine_interaction_external_idx" ON "engine_interaction_request" ("external_id") WHERE "external_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "engine_interaction_source_idx" ON "engine_interaction_request" ("source_kind", "source_id") WHERE "source_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "engine_metric_result" (
  "id" text PRIMARY KEY NOT NULL,
  "metric_spec_id" text NOT NULL,
  "task_id" text NOT NULL,
  "iteration" integer NOT NULL,
  "delivery_slice_revision_id" text,
  "raw_value" real,
  "normalized_value" real,
  "met_target" integer,
  "met_floor" integer,
  "evidence_ref" text NOT NULL,
  "evidence_fresh" integer NOT NULL,
  "computed_at" integer NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("metric_spec_id") REFERENCES "engine_metric_spec"("id") ON DELETE CASCADE,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "engine_metric_result_task_iter_idx" ON "engine_metric_result" ("task_id", "iteration");
CREATE INDEX IF NOT EXISTS "engine_metric_result_spec_idx" ON "engine_metric_result" ("metric_spec_id");

CREATE TABLE IF NOT EXISTS "engine_metric_spec" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "scope" text NOT NULL,
  "goal_id" text,
  "name" text NOT NULL,
  "description" text NOT NULL,
  "unit" text NOT NULL,
  "direction" text NOT NULL,
  "target" real NOT NULL,
  "floor" real NOT NULL,
  "weight" real NOT NULL,
  "observation_class" text NOT NULL,
  "evaluator_kind" text NOT NULL,
  "evaluator_config" text NOT NULL,
  "source" text NOT NULL,
  "frozen_at" integer NOT NULL,
  "created_by" text NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE,
  FOREIGN KEY ("goal_id") REFERENCES "engine_goal"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "engine_metric_spec_task_idx" ON "engine_metric_spec" ("task_id");
CREATE INDEX IF NOT EXISTS "engine_metric_spec_scope_idx" ON "engine_metric_spec" ("task_id", "scope");
CREATE INDEX IF NOT EXISTS "engine_metric_spec_source_idx" ON "engine_metric_spec" ("task_id", "source");
CREATE INDEX IF NOT EXISTS "engine_metric_spec_goal_idx" ON "engine_metric_spec" ("goal_id");

CREATE TABLE IF NOT EXISTS "engine_progress_snapshot" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "summary" text NOT NULL,
  "payload" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE,
  CONSTRAINT "engine_progress_excludes_git_projection" CHECK (
      json_extract("payload", '$.kind') IS NULL OR json_extract("payload", '$.kind') <> 'git'
    )
);
CREATE INDEX IF NOT EXISTS "engine_progress_task_idx" ON "engine_progress_snapshot" ("task_id");

CREATE TABLE IF NOT EXISTS "engine_task_creation_contract" (
  "task_id" text PRIMARY KEY NOT NULL,
  "fingerprint" text NOT NULL,
  "contract" text NOT NULL,
  "creator_tool_part_id" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE,
  FOREIGN KEY ("creator_tool_part_id") REFERENCES "tool_part_request"("id") ON DELETE RESTRICT,
  CONSTRAINT "engine_task_creation_contract_fingerprint_shape" CHECK (length("fingerprint") = 64
          AND json_type("contract") = 'object'
          AND json_extract("contract", '$.protocol') = 'task-creation-contract-v2'
          AND json_type("contract", '$.request') = 'object'
          AND json_type("contract", '$.resolved') = 'object'
          AND "creator_tool_part_id" IS json_extract("contract", '$.request.input.creator.tool_part_id')
          AND "creator_tool_part_id" IS json_extract("contract", '$.resolved.creator.tool_part_id'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "engine_task_creation_contract_tool_part_idx" ON "engine_task_creation_contract" ("creator_tool_part_id");

CREATE TABLE IF NOT EXISTS "engine_task_root_ingress_policy" (
  "id" text PRIMARY KEY NOT NULL,
  "semantic_turn_limit" integer NOT NULL,
  "activation_limit" integer NOT NULL,
  "absolute_deadline" integer,
  "time_created" integer NOT NULL
);

CREATE TABLE IF NOT EXISTS "engine_task_root_ingress" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "project_id" text NOT NULL,
  "execution_epoch" integer NOT NULL,
  "sequence" integer NOT NULL,
  "source" text NOT NULL,
  "source_id" text NOT NULL,
  "inline_payload" text,
  "policy_id" text NOT NULL,
  "time_accepted" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE,
  FOREIGN KEY ("policy_id") REFERENCES "engine_task_root_ingress_policy"("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS "engine_task_root_ingress_sequence_idx" ON "engine_task_root_ingress" ("task_id", "execution_epoch", "sequence");
CREATE UNIQUE INDEX IF NOT EXISTS "engine_task_root_ingress_source_idx" ON "engine_task_root_ingress" ("task_id", "source", "source_id");
CREATE INDEX IF NOT EXISTS "engine_task_root_ingress_epoch_idx" ON "engine_task_root_ingress" ("task_id", "execution_epoch", "sequence");
CREATE INDEX IF NOT EXISTS "engine_task_root_ingress_frontier_idx" ON "engine_task_root_ingress" ("project_id");

CREATE TABLE IF NOT EXISTS "engine_task" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "session_id" text,
  "request_id" text,
  "global_creation_allocation_id" text,
  "source" text NOT NULL DEFAULT 'api',
  "product_pillar" text NOT NULL,
  "title" text NOT NULL,
  "request" text NOT NULL,
  "attachments" text,
  "system_artifacts" text NOT NULL DEFAULT '[]',
  "priority" text NOT NULL DEFAULT 'normal',
  "budget" text,
  "metadata" text,
  "time_archived" integer,
  "time_pinned" integer,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE SET NULL,
  CONSTRAINT "engine_task_excludes_git_projection" CHECK (json_type("metadata", '$.git') IS NULL)
);
CREATE INDEX IF NOT EXISTS "engine_task_project_idx" ON "engine_task" ("project_id");
CREATE INDEX IF NOT EXISTS "engine_task_time_created_idx" ON "engine_task" ("time_created", "id");
CREATE INDEX IF NOT EXISTS "engine_task_project_time_created_idx" ON "engine_task" ("project_id", "time_created", "id");
CREATE INDEX IF NOT EXISTS "engine_task_time_archived_idx" ON "engine_task" ("time_archived");
CREATE INDEX IF NOT EXISTS "engine_task_time_pinned_idx" ON "engine_task" ("time_pinned");
CREATE UNIQUE INDEX IF NOT EXISTS "engine_task_project_request_idx" ON "engine_task" ("project_id", "request_id");
CREATE UNIQUE INDEX IF NOT EXISTS "engine_task_global_creation_allocation_idx" ON "engine_task" ("global_creation_allocation_id");

CREATE TABLE IF NOT EXISTS "engine_task_wait_registration" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "project_id" text NOT NULL,
  "execution_epoch" integer NOT NULL,
  "due_at" integer NOT NULL,
  "reason" text NOT NULL,
  "tool_part_id" text NOT NULL,
  "creator_ingress_id" text NOT NULL,
  "creator_activation_id" text NOT NULL,
  "input_digest" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE,
  FOREIGN KEY ("creator_ingress_id") REFERENCES "engine_task_root_ingress"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "engine_task_wait_tool_occurrence_idx" ON "engine_task_wait_registration" ("tool_part_id");
CREATE INDEX IF NOT EXISTS "engine_task_wait_task_epoch_due_idx" ON "engine_task_wait_registration" ("task_id", "execution_epoch", "due_at");
CREATE INDEX IF NOT EXISTS "engine_task_wait_due_frontier_idx" ON "engine_task_wait_registration" ("project_id");

CREATE TABLE IF NOT EXISTS "engine_task_wait_settlement" (
  "wait_id" text PRIMARY KEY NOT NULL,
  "ingress_id" text NOT NULL,
  "disposition" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("wait_id") REFERENCES "engine_task_wait_registration"("id") ON DELETE CASCADE,
  FOREIGN KEY ("ingress_id") REFERENCES "engine_task_root_ingress"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "engine_task_wait_settlement_ingress_idx" ON "engine_task_wait_settlement" ("ingress_id");

CREATE TABLE IF NOT EXISTS "event_job_definition_tombstone" (
  "id" text PRIMARY KEY NOT NULL,
  "definition_id" text NOT NULL,
  "revision" integer NOT NULL,
  "tool_part_id" text,
  "tool_input_digest" text,
  "time_created" integer NOT NULL,
  CONSTRAINT "event_job_tombstone_tool_causation_shape" CHECK (
      ("tool_part_id" IS NULL AND "tool_input_digest" IS NULL)
      OR ("tool_part_id" IS NOT NULL AND "tool_input_digest" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_definition_tombstone_revision_idx" ON "event_job_definition_tombstone" ("definition_id", "revision");
CREATE INDEX IF NOT EXISTS "event_job_definition_tombstone_latest_idx" ON "event_job_definition_tombstone" ("definition_id", "revision");
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_definition_tombstone_tool_occurrence_idx" ON "event_job_definition_tombstone" ("tool_part_id") WHERE "tool_part_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "event_job_fire_receipt" (
  "id" text PRIMARY KEY NOT NULL,
  "fire_id" text NOT NULL,
  "definition_id" text NOT NULL,
  "queue_position" integer NOT NULL,
  "outcome" text NOT NULL,
  "disposition" text,
  "closure_event_id" text,
  "message_id" text,
  "retry_at" integer,
  "error" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("fire_id") REFERENCES "event_job_fire"("id") ON DELETE CASCADE,
  FOREIGN KEY ("closure_event_id") REFERENCES "protocol_event"("id") ON DELETE RESTRICT,
  CONSTRAINT "event_job_fire_receipt_shape" CHECK (
      ("outcome"='retry_wait' AND "disposition" IS NULL AND "closure_event_id" IS NULL AND "message_id" IS NULL AND "retry_at" IS NOT NULL AND "error" IS NOT NULL)
      OR ("outcome"='succeeded' AND "disposition" IS NULL AND "closure_event_id" IS NULL AND "message_id" IS NOT NULL AND "retry_at" IS NULL AND "error" IS NULL)
      OR ("outcome"='disposition' AND "disposition" IN ('causal_cycle','cooldown','job_disabled','target_deleted','owner_unresolved') AND "closure_event_id" IS NULL AND "message_id" IS NULL AND "retry_at" IS NULL)
      OR ("outcome"='disposition' AND "disposition"='mission_closed' AND "closure_event_id" IS NOT NULL AND "message_id" IS NULL AND "retry_at" IS NULL AND "error" IS NULL)
    ),
  CONSTRAINT "event_job_fire_receipt_queue_position_positive" CHECK ("queue_position">0)
);
CREATE INDEX IF NOT EXISTS "event_job_fire_receipt_fire_idx" ON "event_job_fire_receipt" ("fire_id", "outcome", "time_created", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_fire_terminal_receipt_idx" ON "event_job_fire_receipt" ("fire_id") WHERE "outcome" <> 'retry_wait';
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_fire_terminal_frontier_idx" ON "event_job_fire_receipt" ("definition_id", "queue_position") WHERE "outcome" <> 'retry_wait';
CREATE INDEX IF NOT EXISTS "event_job_fire_success_frontier_idx" ON "event_job_fire_receipt" ("definition_id", "queue_position") WHERE "outcome" = 'succeeded';

CREATE TABLE IF NOT EXISTS "event_job_fire" (
  "id" text PRIMARY KEY NOT NULL,
  "definition_id" text NOT NULL,
  "queue_position" integer NOT NULL,
  "event_job_revision_id" text NOT NULL,
  "event_occurrence_id" text NOT NULL,
  "project_generation" text,
  "causation_fire_id" text,
  "causal_cycle" integer NOT NULL DEFAULT 0,
  "created_session_id" text,
  "mission_opened_event_id" text,
  "mission_disposition" text,
  "mission_closure_event_id" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("event_job_revision_id") REFERENCES "event_job"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("event_occurrence_id") REFERENCES "event_occurrence"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("mission_opened_event_id") REFERENCES "protocol_event"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("mission_closure_event_id") REFERENCES "protocol_event"("id") ON DELETE RESTRICT,
  CONSTRAINT "event_job_fire_mission_reservation_shape" CHECK (
      ("mission_opened_event_id" IS NULL AND "mission_disposition" IS NULL AND "mission_closure_event_id" IS NULL)
      OR ("mission_opened_event_id" IS NOT NULL AND "mission_disposition" IS NULL AND "mission_closure_event_id" IS NULL)
      OR ("mission_opened_event_id" IS NULL AND "mission_disposition"='mission_closed' AND "mission_closure_event_id" IS NOT NULL)
    ),
  CONSTRAINT "event_job_fire_queue_position_positive" CHECK ("queue_position">0),
  CONSTRAINT "event_job_fire_causal_cycle_shape" CHECK ("causal_cycle"=0 OR "causation_fire_id" IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_fire_occurrence_idx" ON "event_job_fire" ("event_job_revision_id", "event_occurrence_id");
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_fire_definition_frontier_idx" ON "event_job_fire" ("definition_id", "queue_position");
CREATE INDEX IF NOT EXISTS "event_job_fire_revision_idx" ON "event_job_fire" ("event_job_revision_id");
CREATE INDEX IF NOT EXISTS "event_job_fire_causation_idx" ON "event_job_fire" ("causation_fire_id");
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_fire_target_session_idx" ON "event_job_fire" ("created_session_id") WHERE "created_session_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "event_job" (
  "id" text PRIMARY KEY NOT NULL,
  "definition_id" text NOT NULL,
  "revision" integer NOT NULL,
  "project_id" text NOT NULL,
  "session_id" text,
  "name" text NOT NULL,
  "event_type" text NOT NULL,
  "match_json" text,
  "prompt" text NOT NULL,
  "agent" text NOT NULL DEFAULT 'default',
  "enabled" integer NOT NULL DEFAULT 1,
  "one_shot" integer NOT NULL DEFAULT 0,
  "cooldown_ms" integer NOT NULL DEFAULT 0,
  "tool_part_id" text,
  "tool_input_digest" text,
  "time_created" integer NOT NULL,
  CONSTRAINT "event_job_tool_causation_shape" CHECK (
      ("tool_part_id" IS NULL AND "tool_input_digest" IS NULL)
      OR ("tool_part_id" IS NOT NULL AND "tool_input_digest" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_definition_revision_idx" ON "event_job" ("definition_id", "revision");
CREATE INDEX IF NOT EXISTS "event_job_project_definition_latest_idx" ON "event_job" ("project_id", "definition_id", "revision", "id");
CREATE INDEX IF NOT EXISTS "event_job_type_idx" ON "event_job" ("event_type");
CREATE INDEX IF NOT EXISTS "event_job_enabled_idx" ON "event_job" ("enabled");
CREATE UNIQUE INDEX IF NOT EXISTS "event_job_tool_occurrence_idx" ON "event_job" ("tool_part_id") WHERE "tool_part_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "event_occurrence" (
  "id" text PRIMARY KEY NOT NULL,
  "bus_outbox_id" text,
  "project_id" text,
  "event_type" text,
  "properties" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("bus_outbox_id") REFERENCES "bus_publication_outbox"("occurrence_id") ON DELETE RESTRICT,
  CONSTRAINT "event_occurrence_owner_shape" CHECK (
      ("bus_outbox_id" IS NOT NULL AND "project_id" IS NULL AND "event_type" IS NULL AND "properties" IS NULL)
      OR ("bus_outbox_id" IS NULL AND "project_id" IS NOT NULL AND "event_type" IS NOT NULL AND "properties" IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS "expert_squad_mutation_receipt" (
  "artifact_id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "envelope" text NOT NULL,
  "time_created" integer NOT NULL,
  CONSTRAINT "expert_squad_mutation_receipt_identity" CHECK (coalesce((
      json_type("envelope") = 'object'
      AND json_extract("envelope", '$.artifact_type') = 'evolution-lab/promotion-receipt'
      AND json_extract("envelope", '$.schema_version') = 1
      AND json_extract("envelope", '$.producer.owner_kind') = 'core'
      AND json_extract("envelope", '$.producer.component_id') = 'expert-squad-package-manager'
      AND json_type("envelope", '$.import_lineage') IS NULL
      AND json_extract("envelope", '$.payload.authorization.task_id') = "task_id"
      AND json_extract("envelope", '$.producer.operation_id') = json_extract("envelope", '$.payload.authorization.message_id')
    ), 0))
);
CREATE INDEX IF NOT EXISTS "expert_squad_mutation_receipt_task_idx" ON "expert_squad_mutation_receipt" ("task_id", "artifact_id");

CREATE TABLE IF NOT EXISTS "global_creation_allocation" (
  "id" text PRIMARY KEY NOT NULL,
  "kind" text NOT NULL,
  "request_id" text NOT NULL,
  "request_fingerprint" text NOT NULL,
  "request_contract" text NOT NULL,
  "resolution_seed" text NOT NULL,
  "task_resolution" text,
  "materialized_project_id" text,
  "materialized_project_generation" text,
  "time_materialized" integer,
  "rejected_error" text,
  "time_rejected" integer,
  "accepted_project_id" text,
  "accepted_target_id" text,
  "accepted_initial_config_overlay" text,
  "time_accepted" integer,
  "time_project_retained" integer,
  "directory" text NOT NULL,
  "time_created" integer NOT NULL,
  CONSTRAINT "global_creation_allocation_fact_shape" CHECK (length(trim("request_id")) > 0
          AND length("request_fingerprint") = 64
          AND json_type("request_contract") = 'object'
          AND (
            ("kind" = 'global_task' AND json_extract("request_contract", '$.protocol') = 'global-task-project-allocation-v2')
            OR ("kind" = 'global_chat_start' AND json_extract("request_contract", '$.protocol') = 'global-chat-start-request-v2')
            OR ("kind" = 'automation_run' AND json_extract("request_contract", '$.protocol') = 'automation-run-project-v1')
            OR ("kind" IN ('global_chat_create','global_work_create')
              AND json_extract("request_contract", '$.protocol') IS 'global-conversation-create-v1'
              AND json_extract("request_contract", '$.experience') IS CASE "kind" WHEN 'global_chat_create' THEN 'chat' ELSE 'work' END
              AND COALESCE(json_type("request_contract", '$.model') IN ('text','null'), 0)
              AND json_type("resolution_seed", '$.initialConfigOverlay') IS 'object')
          )
          AND json_type("resolution_seed") = 'object'
          AND (
            ("kind" = 'global_task' AND json_type("task_resolution") = 'object')
            OR ("kind" IN ('global_chat_start','automation_run','global_chat_create','global_work_create') AND "task_resolution" IS NULL)
          )
          AND (
            ("materialized_project_id" IS NULL AND "materialized_project_generation" IS NULL AND "time_materialized" IS NULL)
            OR
            (length(trim("materialized_project_id")) > 0
              AND length(trim("materialized_project_generation")) > 0
              AND "time_materialized" IS NOT NULL)
          )
          AND (
            ("rejected_error" IS NULL AND "time_rejected" IS NULL)
            OR (json_type("rejected_error") = 'object'
              AND json_extract("rejected_error", '$.name') IN ('TaskChannelBindingProjectConflictError','TaskChannelBindingGlobalCreationConflictError','GlobalCreationAcceptedTargetConflictError')
              AND json_type("rejected_error", '$.data') = 'object'
              AND "time_rejected" IS NOT NULL)
          )
          AND (
            ("accepted_project_id" IS NULL AND "accepted_target_id" IS NULL
              AND "accepted_initial_config_overlay" IS NULL AND "time_accepted" IS NULL)
            OR
            (length(trim("accepted_project_id")) > 0
              AND length(trim("accepted_target_id")) > 0
              AND json_type("accepted_initial_config_overlay") = 'object'
              AND "time_accepted" IS NOT NULL)
          )
          AND NOT ("rejected_error" IS NOT NULL AND "accepted_target_id" IS NOT NULL)
          AND ("accepted_project_id" IS NULL OR "accepted_project_id" = "materialized_project_id")
          AND ("time_project_retained" IS NULL OR (
            "materialized_project_id" IS NOT NULL
            AND ("accepted_target_id" IS NOT NULL OR "rejected_error" IS NOT NULL)
            AND "time_project_retained" >= "time_materialized"
          ))
          AND length(trim("directory")) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "global_creation_allocation_request_idx" ON "global_creation_allocation" ("kind", "request_id");
CREATE UNIQUE INDEX IF NOT EXISTS "global_creation_allocation_directory_idx" ON "global_creation_allocation" ("directory");

CREATE TABLE IF NOT EXISTS "interactive_artifact" (
  "id" text PRIMARY KEY NOT NULL,
  "message_id" text NOT NULL,
  "payload" text NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "interactive_artifact_message_idx" ON "interactive_artifact" ("message_id");

CREATE TABLE IF NOT EXISTS "memory_chunk" (
  "id" text PRIMARY KEY NOT NULL,
  "file_id" text NOT NULL,
  "project_id" text NOT NULL,
  "content" text NOT NULL,
  "token_count" integer NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("file_id") REFERENCES "memory_file"("id") ON DELETE CASCADE,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "memory_chunk_file_idx" ON "memory_chunk" ("file_id");
CREATE INDEX IF NOT EXISTS "memory_chunk_project_idx" ON "memory_chunk" ("project_id");

CREATE TABLE IF NOT EXISTS "memory_embedding" (
  "chunk_id" text PRIMARY KEY NOT NULL,
  "embedding" blob NOT NULL,
  "model" text NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("chunk_id") REFERENCES "memory_chunk"("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "memory_file" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "title" text NOT NULL,
  "source" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'note',
  "key" text,
  "importance" integer NOT NULL DEFAULT 60,
  "confidence" integer NOT NULL DEFAULT 75,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "memory_file_project_idx" ON "memory_file" ("project_id");
CREATE INDEX IF NOT EXISTS "memory_file_kind_idx" ON "memory_file" ("kind");
CREATE INDEX IF NOT EXISTS "memory_file_key_idx" ON "memory_file" ("key");

CREATE TABLE IF NOT EXISTS "message" (
  "id" text PRIMARY KEY NOT NULL,
  "session_id" text NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  "data" text NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "message_session_idx" ON "message" ("session_id");
CREATE INDEX IF NOT EXISTS "message_session_time_idx" ON "message" ("session_id", "time_created");
CREATE INDEX IF NOT EXISTS "message_session_unfinished_assistant_idx" ON "message" ("session_id", "time_created", "id") WHERE json_extract("data", '$.role') = 'assistant' AND json_extract("data", '$.time.completed') IS NULL;

CREATE TABLE IF NOT EXISTS "part" (
  "id" text PRIMARY KEY NOT NULL,
  "message_id" text NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  "data" text NOT NULL,
  FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE CASCADE,
  CONSTRAINT "part_excludes_tool_effect_state" CHECK (json_extract("data", '$.type') NOT IN ('tool', 'tool-request', 'tool-outcome'))
);
CREATE INDEX IF NOT EXISTS "part_message_idx" ON "part" ("message_id");
CREATE INDEX IF NOT EXISTS "part_message_time_idx" ON "part" ("message_id", "time_created");
CREATE INDEX IF NOT EXISTS "part_type_time_idx" ON "part" (json_extract("data", '$.type'), "time_created", "id");

CREATE TABLE IF NOT EXISTS "permission_execution_result" (
  "attempt_id" text PRIMARY KEY NOT NULL,
  "result" text NOT NULL,
  "time_created" integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "permission_execution_result_artifact_read_reference_idx" ON "permission_execution_result" (
        CASE
          WHEN json_extract("result", '$.kind') = 'json'
            AND json_valid(json_extract("result", '$.value.output'))
          THEN json_extract(json_extract("result", '$.value.output'), '$.artifact_read_ref')
        END
      );

CREATE TABLE IF NOT EXISTS "permission_ledger" (
  "id" text PRIMARY KEY NOT NULL,
  "request_id" text NOT NULL,
  "project_id" text,
  "session_id" text,
  "task_id" text,
  "message_id" text,
  "tool_call_id" text,
  "attempt_id" text,
  "event_type" text NOT NULL,
  "mode" text,
  "policy_revision" text,
  "provider_kind" text,
  "provider_id" text,
  "provider_digest" text,
  "tool_name" text,
  "effect_class" text,
  "scope_version" text,
  "scope" text,
  "fingerprint" text,
  "summary" text,
  "decision_scope" text,
  "source_event_id" text,
  "decision_slot" text,
  "outcome_slot" text,
  "actor_id" text,
  "reason" text,
  "metadata" text,
  "time_created" integer NOT NULL,
  CONSTRAINT "permission_ledger_request_owner_shape" CHECK (
      ("event_type"='requested'
        AND "project_id" IS NOT NULL AND "session_id" IS NOT NULL
        AND "message_id" IS NOT NULL AND "tool_call_id" IS NOT NULL
        AND "mode" IS NOT NULL AND "policy_revision" IS NOT NULL
        AND "provider_kind" IS NOT NULL AND "provider_id" IS NOT NULL
        AND "provider_digest" IS NOT NULL AND "tool_name" IS NOT NULL
        AND "effect_class" IS NOT NULL AND "scope_version" IS NOT NULL
        AND "scope" IS NOT NULL AND "fingerprint" IS NOT NULL AND "summary" IS NOT NULL)
      OR
      ("event_type"<>'requested'
        AND "project_id" IS NULL AND "session_id" IS NULL AND "task_id" IS NULL
        AND "message_id" IS NULL AND "tool_call_id" IS NULL
        AND "mode" IS NULL AND "policy_revision" IS NULL
        AND "provider_kind" IS NULL AND "provider_id" IS NULL
        AND "provider_digest" IS NULL AND "tool_name" IS NULL
        AND "effect_class" IS NULL AND "scope_version" IS NULL
        AND "scope" IS NULL AND "fingerprint" IS NULL AND "summary" IS NULL)
    )
);
CREATE INDEX IF NOT EXISTS "permission_ledger_project_time_idx" ON "permission_ledger" ("project_id", "time_created");
CREATE INDEX IF NOT EXISTS "permission_ledger_request_idx" ON "permission_ledger" ("request_id", "time_created");
CREATE INDEX IF NOT EXISTS "permission_ledger_fingerprint_idx" ON "permission_ledger" ("project_id", "fingerprint", "time_created");
CREATE INDEX IF NOT EXISTS "permission_ledger_session_idx" ON "permission_ledger" ("session_id", "time_created");
CREATE UNIQUE INDEX IF NOT EXISTS "permission_ledger_decision_slot_idx" ON "permission_ledger" ("decision_slot");
CREATE UNIQUE INDEX IF NOT EXISTS "permission_ledger_attempt_start_idx" ON "permission_ledger" ("attempt_id") WHERE "event_type" = 'execution_started';
CREATE UNIQUE INDEX IF NOT EXISTS "permission_ledger_outcome_slot_idx" ON "permission_ledger" ("outcome_slot");

CREATE TABLE IF NOT EXISTS "permission_policy" (
  "session_id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "mode" text NOT NULL,
  "revision" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "permission_policy_project_idx" ON "permission_policy" ("project_id", "time_created");

CREATE TABLE IF NOT EXISTS "project_directory_admission" (
  "directory_key" text PRIMARY KEY NOT NULL,
  "directory" text NOT NULL,
  "generation" text NOT NULL,
  "operation_id" text NOT NULL,
  "kind" text NOT NULL,
  "owner_occurrence_id" text NOT NULL,
  "owner_pid" integer NOT NULL,
  "owner_process_instance_id" text NOT NULL,
  "time_created" integer NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "project_directory_admission_generation_idx" ON "project_directory_admission" ("generation");
CREATE INDEX IF NOT EXISTS "project_directory_admission_operation_idx" ON "project_directory_admission" ("operation_id");
CREATE INDEX IF NOT EXISTS "project_directory_admission_owner_idx" ON "project_directory_admission" ("owner_occurrence_id");

CREATE TABLE IF NOT EXISTS "project_maintenance_fence" (
  "project_id" text PRIMARY KEY NOT NULL,
  "project_generation" text NOT NULL,
  "operation_id" text NOT NULL,
  "kind" text NOT NULL,
  "owner_occurrence_id" text NOT NULL,
  "owner_pid" integer NOT NULL,
  "owner_process_instance_id" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "project_maintenance_fence_operation_idx" ON "project_maintenance_fence" ("operation_id");
CREATE INDEX IF NOT EXISTS "project_maintenance_fence_owner_idx" ON "project_maintenance_fence" ("owner_occurrence_id");

CREATE TABLE IF NOT EXISTS "project" (
  "id" text PRIMARY KEY NOT NULL,
  "worktree" text NOT NULL,
  "name" text,
  "icon_url" text,
  "icon_color" text,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  "time_pinned" integer,
  "time_initialized" integer,
  "sandboxes" text NOT NULL,
  "commands" text,
  "generation" text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "project_generation_idx" ON "project" ("generation");

CREATE TABLE IF NOT EXISTS "protocol_delivery_receipt" (
  "id" text PRIMARY KEY NOT NULL,
  "inbox_id" text NOT NULL,
  "receipt" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("inbox_id") REFERENCES "protocol_inbox"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "protocol_delivery_receipt_inbox_idx" ON "protocol_delivery_receipt" ("inbox_id", "time_created");
CREATE UNIQUE INDEX IF NOT EXISTS "protocol_delivery_receipt_terminal_idx" ON "protocol_delivery_receipt" ("inbox_id") WHERE json_extract("receipt", '$.kind') <> 'retry_wait';

CREATE TABLE IF NOT EXISTS "protocol_event" (
  "id" text PRIMARY KEY NOT NULL,
  "kind" text NOT NULL,
  "type" text NOT NULL,
  "aggregate_type" text NOT NULL,
  "aggregate_id" text NOT NULL,
  "project_id" text,
  "task_id" text,
  "session_id" text,
  "interaction_id" text,
  "stream_id" text,
  "source" text NOT NULL,
  "target" text,
  "causation_id" text,
  "correlation_id" text,
  "reply_to" text,
  "seq" integer NOT NULL,
  "deadline_ms" integer,
  "emitted_at" integer NOT NULL,
  "payload" text,
  CONSTRAINT "protocol_event_task_identity_shape" CHECK ("aggregate_type" <> 'task' OR "task_id" IS NULL),
  CONSTRAINT "protocol_event_session_identity_shape" CHECK ("aggregate_type" <> 'session' OR "session_id" IS NULL),
  CONSTRAINT "protocol_event_payload_envelope_shape" CHECK (
      json_type("payload", '$.taskID') IS NULL
      AND json_type("payload", '$.sessionID') IS NULL
      AND json_type("payload", '$.interactionID') IS NULL
      AND json_type("payload", '$.orderKey') IS NULL
      AND ("type" <> 'task.updated' OR json_type("payload", '$.status') IS NULL)
      AND ("type" NOT IN ('task.completed','task.failed','task.cancelled') OR json_type("payload", '$.timeCompleted') IS NULL)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "protocol_event_aggregate_seq_idx" ON "protocol_event" ("aggregate_type", "aggregate_id", "seq");
CREATE UNIQUE INDEX IF NOT EXISTS "protocol_event_mailbox_invocation_idx" ON "protocol_event" ("type", "aggregate_id", "session_id", "correlation_id") WHERE "type" = 'mailbox.message';
CREATE UNIQUE INDEX IF NOT EXISTS "protocol_event_scheduler_reply_idx" ON "protocol_event" ("reply_to") WHERE "type" = 'scheduler.message' AND "kind" = 'reply' AND "reply_to" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "protocol_event_task_stop_frontier_idx" ON "protocol_event" ("project_id", "aggregate_type", "type");
CREATE INDEX IF NOT EXISTS "protocol_event_task_stop_requested_idx" ON "protocol_event" ("aggregate_id", "id") WHERE "aggregate_type" = 'task' AND "type" = 'task.stop.requested';
CREATE UNIQUE INDEX IF NOT EXISTS "protocol_event_task_stop_settled_idx" ON "protocol_event" ("causation_id") WHERE "aggregate_type" = 'task' AND "type" = 'task.stop.settled' AND "causation_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "protocol_event_task_deleted_idx" ON "protocol_event" ("aggregate_id") WHERE "aggregate_type" = 'task' AND "type" = 'task.deleted';
CREATE UNIQUE INDEX IF NOT EXISTS "protocol_event_session_deleted_idx" ON "protocol_event" ("aggregate_id") WHERE "aggregate_type" = 'session' AND "type" = 'session.deleted';
CREATE UNIQUE INDEX IF NOT EXISTS "protocol_event_mission_delete_retention_idx" ON "protocol_event" ("aggregate_id") WHERE "aggregate_type" = 'session' AND "type" = 'mission.retention.delete_requested';
CREATE UNIQUE INDEX IF NOT EXISTS "protocol_event_mission_operation_boundary_idx" ON "protocol_event" ("aggregate_id", "correlation_id", "type") WHERE "aggregate_type" = 'session' AND "type" IN ('mission.execution.opened','mission.execution.closing','mission.execution.closed') AND "correlation_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "protocol_event_task_idx" ON "protocol_event" ("task_id", "seq");
CREATE INDEX IF NOT EXISTS "protocol_event_session_idx" ON "protocol_event" ("session_id", "seq");
CREATE INDEX IF NOT EXISTS "protocol_event_interaction_idx" ON "protocol_event" ("interaction_id", "seq");
CREATE INDEX IF NOT EXISTS "protocol_event_stream_idx" ON "protocol_event" ("stream_id", "seq");
CREATE INDEX IF NOT EXISTS "protocol_event_type_idx" ON "protocol_event" ("type");
CREATE INDEX IF NOT EXISTS "protocol_event_task_type_session_status_idx" ON "protocol_event" ("task_id", "type", "session_id", "emitted_at", "seq");
CREATE INDEX IF NOT EXISTS "protocol_event_session_type_status_order_idx" ON "protocol_event" ("session_id", "type", "emitted_at", "seq");

CREATE TABLE IF NOT EXISTS "protocol_inbox" (
  "id" text PRIMARY KEY NOT NULL,
  "envelope_id" text NOT NULL,
  "actor" text NOT NULL,
  "actor_id" text NOT NULL,
  "visible_at" integer NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("envelope_id") REFERENCES "protocol_event"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "protocol_inbox_envelope_actor_idx" ON "protocol_inbox" ("envelope_id", "actor", "actor_id");
CREATE INDEX IF NOT EXISTS "protocol_inbox_visible_idx" ON "protocol_inbox" ("actor", "actor_id", "visible_at", "envelope_id");

CREATE TABLE IF NOT EXISTS "provider_activity_outcome" (
  "id" text PRIMARY KEY NOT NULL,
  "request_id" text NOT NULL,
  "data" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("request_id") REFERENCES "provider_activity_request"("id") ON DELETE CASCADE,
  CONSTRAINT "provider_activity_outcome_fact_shape" CHECK (
      json_extract("data", '$.outcome') IN ('done', 'failed', 'aborted')
      AND json_type("data", '$.status') IS NULL
      AND json_type("data", '$.attempt') IS NULL
      AND (
        json_type("data", '$.attempt_count') IS NULL
        OR (
          json_type("data", '$.attempt_count')='integer'
          AND json_extract("data", '$.attempt_count') >= 1
        )
      )
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "provider_activity_outcome_request_idx" ON "provider_activity_outcome" ("request_id");

CREATE TABLE IF NOT EXISTS "provider_activity_request" (
  "id" text PRIMARY KEY NOT NULL,
  "assistant_message_id" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("assistant_message_id") REFERENCES "message"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "provider_activity_request_message_idx" ON "provider_activity_request" ("assistant_message_id", "time_created", "id");

CREATE TABLE IF NOT EXISTS "provider_usage_event" (
  "id" text PRIMARY KEY NOT NULL,
  "occurred_at" integer NOT NULL,
  "provider_id" text NOT NULL,
  "model_id" text NOT NULL,
  "purpose" text NOT NULL,
  "input_tokens" integer NOT NULL,
  "output_tokens" integer NOT NULL,
  "reasoning_tokens" integer NOT NULL,
  "cache_read_tokens" integer NOT NULL,
  "cache_write_tokens" integer NOT NULL,
  "total_tokens" integer NOT NULL,
  "cost_usd" real NOT NULL,
  "billing_status" text NOT NULL,
  "session_id" text,
  "agent_id" text
);
CREATE INDEX IF NOT EXISTS "provider_usage_event_time_idx" ON "provider_usage_event" ("occurred_at", "id");
CREATE INDEX IF NOT EXISTS "provider_usage_event_session_time_idx" ON "provider_usage_event" ("session_id", "occurred_at", "id");
CREATE INDEX IF NOT EXISTS "provider_usage_event_provider_time_idx" ON "provider_usage_event" ("provider_id", "occurred_at", "id");
CREATE INDEX IF NOT EXISTS "provider_usage_event_model_time_idx" ON "provider_usage_event" ("provider_id", "model_id", "occurred_at", "id");

CREATE TABLE IF NOT EXISTS "quick_note" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text,
  "content" text NOT NULL,
  "summary" text NOT NULL,
  "tags" text NOT NULL DEFAULT '[]',
  "status" text NOT NULL DEFAULT 'draft',
  "user_id" text,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "quick_note_project_idx" ON "quick_note" ("project_id");
CREATE INDEX IF NOT EXISTS "quick_note_user_idx" ON "quick_note" ("user_id");
CREATE INDEX IF NOT EXISTS "quick_note_status_idx" ON "quick_note" ("status");

CREATE TABLE IF NOT EXISTS "runtime_execution_capacity_lease" (
  "resource_key" text NOT NULL,
  "slot" integer NOT NULL,
  "lease_id" text NOT NULL,
  "owner_id" text NOT NULL,
  "time_acquired" integer NOT NULL,
  "expires_at" integer NOT NULL,
  PRIMARY KEY ("resource_key", "slot"),
  CONSTRAINT "runtime_execution_capacity_resource_digest" CHECK (length("resource_key") = 64 AND "resource_key" NOT GLOB '*[^0-9a-f]*'),
  CONSTRAINT "runtime_execution_capacity_slot_range" CHECK ("slot" BETWEEN 0 AND 63),
  CONSTRAINT "runtime_execution_capacity_lease_id_nonempty" CHECK (length("lease_id") > 0),
  CONSTRAINT "runtime_execution_capacity_owner_id_nonempty" CHECK (length("owner_id") > 0),
  CONSTRAINT "runtime_execution_capacity_time_nonnegative" CHECK ("time_acquired" >= 0),
  CONSTRAINT "runtime_execution_capacity_expiry_order" CHECK ("expires_at" >= "time_acquired")
);
CREATE INDEX IF NOT EXISTS "runtime_execution_capacity_expiry_idx" ON "runtime_execution_capacity_lease" ("expires_at");

CREATE TABLE IF NOT EXISTS "session_control_event" (
  "id" text PRIMARY KEY NOT NULL,
  "control_id" text NOT NULL,
  "kind" text NOT NULL,
  "payload" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("control_id") REFERENCES "session_control_record"("id") ON DELETE CASCADE,
  CONSTRAINT "session_control_event_shape" CHECK (
      ("kind"='amended' AND "payload" IS NOT NULL)
      OR ("kind"='consumed' AND "payload" IS NULL)
      OR ("kind"='failed' AND json_type("payload", '$.error')='text')
    )
);
CREATE INDEX IF NOT EXISTS "session_control_event_control_idx" ON "session_control_event" ("control_id", "time_created");
CREATE UNIQUE INDEX IF NOT EXISTS "session_control_event_terminal_idx" ON "session_control_event" ("control_id") WHERE "kind" IN ('consumed', 'failed');

CREATE TABLE IF NOT EXISTS "session_control_record" (
  "id" text PRIMARY KEY NOT NULL,
  "session_id" text NOT NULL,
  "kind" text NOT NULL,
  "source" text,
  "payload" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "session_control_session_idx" ON "session_control_record" ("session_id");
CREATE INDEX IF NOT EXISTS "session_control_kind_idx" ON "session_control_record" ("kind");

CREATE TABLE IF NOT EXISTS "session_event" (
  "session_id" text NOT NULL,
  "seq" integer NOT NULL,
  "kind" text NOT NULL,
  "ref_id" text NOT NULL,
  "payload" text NOT NULL,
  "time_created" integer NOT NULL,
  PRIMARY KEY ("session_id", "seq"),
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE,
  CONSTRAINT "session_event_shape" CHECK (
      "seq" >= 1
      AND "kind" IN ('user_input', 'assistant_turn', 'tool_call', 'tool_result', 'compaction_checkpoint', 'permission_decision', 'session_control')
      AND length(trim("ref_id")) > 0
      AND json_type("payload") = 'object'
    )
);
CREATE INDEX IF NOT EXISTS "session_event_kind_idx" ON "session_event" ("session_id", "kind", "seq");
CREATE INDEX IF NOT EXISTS "session_event_ref_idx" ON "session_event" ("session_id", "ref_id");

CREATE TABLE IF NOT EXISTS "session_inbox_event" (
  "id" text PRIMARY KEY NOT NULL,
  "session_id" text NOT NULL,
  "seq" integer NOT NULL,
  "kind" text NOT NULL,
  "payload" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE,
  CONSTRAINT "session_inbox_event_shape" CHECK (
      "seq" >= 1
      AND "kind" IN ('enqueued', 'edited', 'moved', 'promoted', 'removed', 'cleared', 'claimed', 'admitted', 'returned')
      AND json_type("payload") = 'object'
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "session_inbox_event_session_seq_idx" ON "session_inbox_event" ("session_id", "seq");

CREATE TABLE IF NOT EXISTS "session_inbox_item" (
  "id" text PRIMARY KEY NOT NULL,
  "session_id" text NOT NULL,
  "request_id" text,
  "source_kind" text NOT NULL,
  "author" text NOT NULL,
  "agent" text NOT NULL,
  "model" text,
  "parts" text NOT NULL,
  "metadata" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE,
  CONSTRAINT "session_inbox_item_shape" CHECK (
      "source_kind" IN ('user', 'mission', 'goal_controller', 'subagent', 'tool_context')
      AND length(trim("author")) > 0
      AND length(trim("agent")) > 0
      AND json_type("parts") = 'array'
      AND ("model" IS NULL OR (
        json_type("model") = 'object'
        AND json_type("model", '$.providerID') = 'text'
        AND json_type("model", '$.modelID') = 'text'
      ))
      AND ("metadata" IS NULL OR json_type("metadata") = 'object')
    )
);
CREATE INDEX IF NOT EXISTS "session_inbox_item_session_idx" ON "session_inbox_item" ("session_id", "time_created", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "session_inbox_item_request_idx" ON "session_inbox_item" ("session_id", "request_id") WHERE "request_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "session_prompt_owner" (
  "session_id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "directory" text NOT NULL,
  "generation" text NOT NULL,
  "owner_pid" integer NOT NULL,
  "owner_process_instance_id" text NOT NULL,
  "owner_occurrence_id" text NOT NULL,
  "time_acquired" integer NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "session_prompt_owner_project_idx" ON "session_prompt_owner" ("project_id");

CREATE TABLE IF NOT EXISTS "session_share" (
  "session_id" text PRIMARY KEY NOT NULL,
  "id" text NOT NULL,
  "secret" text NOT NULL,
  "url" text NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "session" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "parent_id" text,
  "slug" text NOT NULL,
  "directory" text NOT NULL,
  "title" text NOT NULL,
  "version" text NOT NULL,
  "kind" text NOT NULL,
  "share_url" text,
  "summary_additions" integer,
  "summary_deletions" integer,
  "summary_files" integer,
  "permission" text,
  "metadata" text,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  "time_archived" integer,
  "time_pinned" integer,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "session_project_idx" ON "session" ("project_id");
CREATE INDEX IF NOT EXISTS "session_parent_idx" ON "session" ("parent_id", "time_created", "id");
CREATE INDEX IF NOT EXISTS "session_kind_idx" ON "session" ("kind");
CREATE INDEX IF NOT EXISTS "session_time_pinned_idx" ON "session" ("time_pinned");
CREATE UNIQUE INDEX IF NOT EXISTS "session_mission_identity_idx" ON "session" ("project_id", "directory", json_extract("metadata", '$.mission.id')) WHERE "kind" = 'mission';

CREATE TABLE IF NOT EXISTS "task_plan" (
  "id" text PRIMARY KEY NOT NULL,
  "session_id" text NOT NULL,
  "parent_id" text,
  "goal" text NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "priority" integer NOT NULL DEFAULT 0,
  "notes" text,
  "progress_pct" integer NOT NULL DEFAULT 0,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "task_plan_session_idx" ON "task_plan" ("session_id");
CREATE INDEX IF NOT EXISTS "task_plan_parent_idx" ON "task_plan" ("parent_id");
CREATE INDEX IF NOT EXISTS "task_plan_status_idx" ON "task_plan" ("status");

CREATE TABLE IF NOT EXISTS "todo_snapshot" (
  "session_id" text PRIMARY KEY NOT NULL,
  "revision" integer NOT NULL,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "todo" (
  "session_id" text NOT NULL,
  "content" text NOT NULL,
  "status" text NOT NULL,
  "priority" text NOT NULL,
  "position" integer NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  PRIMARY KEY ("session_id", "position"),
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "todo_session_idx" ON "todo" ("session_id");

CREATE TABLE IF NOT EXISTS "tool_part_outcome" (
  "id" text PRIMARY KEY NOT NULL,
  "request_part_id" text NOT NULL,
  "data" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("request_part_id") REFERENCES "tool_part_request"("id") ON DELETE CASCADE,
  CONSTRAINT "tool_part_outcome_fact_shape" CHECK (
      json_type("data", '$.time.end') IN ('integer', 'real')
      AND json_type("data", '$.input') IS NULL AND json_type("data", '$.status') IS NULL
      AND (
        COALESCE((json_extract("data", '$.outcome')='completed'
          AND json_type("data", '$.title')='text'
          AND json_type("data", '$.metadata')='object'
          AND json_type("data", '$.failure') IS NULL
          AND ((json_type("data", '$.output')='text' AND json_type("data", '$.resultAttemptID') IS NULL)
            OR (json_type("data", '$.output') IS NULL AND json_type("data", '$.resultAttemptID')='text'))),0)
        OR
        COALESCE((json_extract("data", '$.outcome')='failed'
          AND json_type("data", '$.failure')='object'
          AND json_type("data", '$.output') IS NULL
          AND json_type("data", '$.resultAttemptID') IS NULL
          AND json_type("data", '$.title') IS NULL),0)
      )
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS "tool_part_outcome_request_idx" ON "tool_part_outcome" ("request_part_id");
CREATE INDEX IF NOT EXISTS "tool_part_outcome_artifact_read_reference_idx" ON "tool_part_outcome" (
        CASE
          WHEN json_valid(json_extract("data", '$.output'))
          THEN json_extract(json_extract("data", '$.output'), '$.artifact_read_ref')
        END
      );
CREATE INDEX IF NOT EXISTS "tool_part_outcome_result_attempt_idx" ON "tool_part_outcome" (json_extract("data", '$.resultAttemptID'));

CREATE TABLE IF NOT EXISTS "tool_part_progress" (
  "id" text PRIMARY KEY NOT NULL,
  "request_part_id" text NOT NULL,
  "title" text,
  "metadata" text,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("request_part_id") REFERENCES "tool_part_request"("id") ON DELETE CASCADE,
  CONSTRAINT "tool_part_progress_fact_shape" CHECK (
      ("title" IS NOT NULL OR "metadata" IS NOT NULL)
      AND ("metadata" IS NULL OR json_type("metadata") = 'object')
    )
);
CREATE INDEX IF NOT EXISTS "tool_part_progress_request_idx" ON "tool_part_progress" ("request_part_id", "time_created", "id");

CREATE TABLE IF NOT EXISTS "tool_part_request" (
  "id" text PRIMARY KEY NOT NULL,
  "message_id" text NOT NULL,
  "data" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE CASCADE,
  CONSTRAINT "tool_part_request_fact_shape" CHECK (
      json_extract("data", '$.type') = 'tool-request'
      AND json_type("data", '$.callID') = 'text'
      AND json_type("data", '$.tool') = 'text'
      AND json_type("data", '$.time.start') IN ('integer', 'real')
      AND json_type("data", '$.state') IS NULL
    )
);
CREATE INDEX IF NOT EXISTS "tool_part_request_message_idx" ON "tool_part_request" ("message_id", "time_created");
CREATE UNIQUE INDEX IF NOT EXISTS "tool_part_request_call_idx" ON "tool_part_request" ("message_id", json_extract("data", '$.callID'));

CREATE TABLE IF NOT EXISTS "workbench_brief_snapshot" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "content" text NOT NULL,
  "inputs" text,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "workbench_brief_task_idx" ON "workbench_brief_snapshot" ("task_id");

CREATE TABLE IF NOT EXISTS "worker_turn_descriptor" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL,
  "project_id" text NOT NULL,
  "session_id" text NOT NULL,
  "hash" text NOT NULL,
  "agent" text NOT NULL,
  "payload" text NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "worker_turn_descriptor_session_idx" ON "worker_turn_descriptor" ("session_id");
CREATE INDEX IF NOT EXISTS "worker_turn_descriptor_hash_idx" ON "worker_turn_descriptor" ("hash");
CREATE INDEX IF NOT EXISTS "worker_turn_descriptor_task_frontier_idx" ON "worker_turn_descriptor" ("task_id");
CREATE INDEX IF NOT EXISTS "worker_turn_descriptor_project_frontier_idx" ON "worker_turn_descriptor" ("project_id");
CREATE UNIQUE INDEX IF NOT EXISTS "worker_turn_descriptor_dispatch_idx" ON "worker_turn_descriptor" ("session_id", json_extract("payload", '$.dispatchTurn.current_dispatch_id'));

CREATE TABLE IF NOT EXISTS "workspace_lifecycle_admission" (
  "occurrence_id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "project_generation" text NOT NULL,
  "workspace_id" text NOT NULL,
  "lifecycle" text NOT NULL,
  "authority" text NOT NULL,
  "owner_occurrence_id" text NOT NULL,
  "owner_pid" integer NOT NULL,
  "owner_process_instance_id" text NOT NULL,
  "time_created" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE,
  CONSTRAINT "workspace_lifecycle_admission_kind_shape" CHECK ("lifecycle" IN ('creating', 'deleting') AND "authority" IN ('public', 'project_delete') AND ("lifecycle" <> 'creating' OR "authority" = 'public'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "workspace_lifecycle_admission_project_workspace_idx" ON "workspace_lifecycle_admission" ("project_id", "workspace_id");
CREATE INDEX IF NOT EXISTS "workspace_lifecycle_admission_project_kind_idx" ON "workspace_lifecycle_admission" ("project_id", "lifecycle", "authority");
CREATE INDEX IF NOT EXISTS "workspace_lifecycle_admission_owner_idx" ON "workspace_lifecycle_admission" ("owner_occurrence_id");

CREATE TABLE IF NOT EXISTS "workspace" (
  "id" text PRIMARY KEY NOT NULL,
  "branch" text,
  "project_id" text NOT NULL,
  "config" text NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE
);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  content,
  chunk_id UNINDEXED,
  project_id UNINDEXED,
  title
);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_rollout_fts USING fts5(
  content,
  session_id UNINDEXED,
  project_id UNINDEXED,
  title
);

CREATE VIRTUAL TABLE IF NOT EXISTS conversation_user_fts USING fts5(
  content,
  part_id UNINDEXED,
  message_id UNINDEXED
);

CREATE TRIGGER IF NOT EXISTS conversation_user_fts_part_delete
AFTER DELETE ON part
FOR EACH ROW
BEGIN
  DELETE FROM conversation_user_fts WHERE rowid = OLD.rowid;
END;`
