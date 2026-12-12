import { SCHEMA_DDL } from "../ddl"
import type { SchemaMigration } from "../schema-migration"

/**
 * Clean OCV2 SQLite baseline registry (PRAGMA application_id = 0x4F435632, user_version = 1).
 * Pre-OCV2 legacy databases (application_id = 0) are archived atomically into
 * `legacy-backups/` and cleanly rebuilt in-place from SCHEMA_DDL on open.
 * Future evolutions from OCV2 v1 onward append lightweight incremental `sql` revisions here.
 */
export const DATABASE_MIGRATIONS: readonly SchemaMigration[] = [
  { version: 1, name: "Clean OCV2 SQLite baseline", ddl: SCHEMA_DDL },
]
