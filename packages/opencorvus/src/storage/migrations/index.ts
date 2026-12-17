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
]
