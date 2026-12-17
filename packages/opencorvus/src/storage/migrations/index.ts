import {
  CROSS_SESSION_MEMORY_DDL,
  INBOX_CLOSING_DDL,
  INBOX_VARIANT_DDL,
  INBOX_WAKE_DDL,
  MESSAGE_ACTIVATION_INDEX_DDL,
  OCV2_BASELINE_DDL,
  PENDING_DELIVERY_INDEX_DDL,
  PERMISSION_AUTO_REPLY_INDEX_DDL,
  PROMPT_ACTIVE_INPUT_DDL,
  TASK_WAIT_RECEIPT_DDL,
} from "../ddl"
import type { SchemaMigration } from "../schema-migration"

/**
 * Clean OCV2 SQLite baseline registry (PRAGMA application_id = 0x4F435632, user_version = 1).
 * Pre-OCV2 legacy databases (application_id = 0) are archived atomically into
 * `legacy-backups/` and cleanly rebuilt in-place from SCHEMA_DDL on open.
 * Future evolutions from OCV2 v1 onward append lightweight incremental `sql` revisions here.
 */
export const DATABASE_MIGRATIONS: readonly SchemaMigration[] = [
  { version: 1, name: "Clean OCV2 SQLite baseline", ddl: OCV2_BASELINE_DDL },
  { version: 2, name: "Index task activation messages", sql: MESSAGE_ACTIVATION_INDEX_DDL },
  { version: 3, name: "Scope inbox wake requests to the current prompt owner", sql: INBOX_WAKE_DDL },
  { version: 4, name: "Distinguish inbox wakes accepted during prompt release", sql: INBOX_CLOSING_DDL },
  { version: 5, name: "Bind the executing input to its physical prompt generation", sql: PROMPT_ACTIVE_INPUT_DDL },
  { version: 6, name: "Index automatic permission replies by project and request", sql: PERMISSION_AUTO_REPLY_INDEX_DDL },
  { version: 7, name: "Preserve requested model variants in queued session turns", sql: INBOX_VARIANT_DDL },
  {
    version: 8,
    name: "Add progressive cross-session rollout summaries and global user memory",
    sql: CROSS_SESSION_MEMORY_DDL,
  },
  { version: 9, name: "Index pending message deliveries by session", sql: PENDING_DELIVERY_INDEX_DDL },
  {
    version: 10,
    name: "Settle task waits with an already accepted exact due ingress",
    sql: `
      INSERT INTO engine_task_wait_settlement (wait_id, ingress_id, disposition, time_created)
      SELECT w.id, i.id, 'due_ingress_accepted', i.time_accepted
      FROM engine_task_wait_registration w
      JOIN engine_task_root_ingress creator ON creator.id = w.creator_ingress_id
      JOIN engine_task_root_ingress i ON i.task_id = w.task_id AND i.project_id = w.project_id
        AND i.execution_epoch = w.execution_epoch AND i.sequence > creator.sequence
        AND i.source = 'inline' AND i.source_id = w.id
      WHERE NOT EXISTS (SELECT 1 FROM engine_task_wait_settlement s WHERE s.wait_id = w.id)
        AND i.time_accepted >= w.due_at
        AND json_valid(i.inline_payload)
        AND json_extract(i.inline_payload, '$.taskWaitWake.jobID') = w.id
        AND json_extract(i.inline_payload, '$.taskWaitWake.fireID') = w.id
        AND json_type(i.inline_payload, '$.taskWaitWake.dueAt') = 'integer'
        AND json_extract(i.inline_payload, '$.taskWaitWake.dueAt') = w.due_at;
    `,
  },
  { version: 11, name: "Require committed park control for Task wait decisions", sql: TASK_WAIT_RECEIPT_DDL },
]
