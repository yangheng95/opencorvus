import type { Database as SQLite } from "bun:sqlite"
import { SchemaMigrationError } from "../schema-contract"
import { queryAllFinalized } from "../sqlite-statement"

export const CHANNEL_DELIVERY_REJECTION_V37_DDL = `
CREATE TABLE channel_delivery_rejection (
  delivery_id INTEGER NOT NULL,
  attempt TEXT NOT NULL,
  project_id TEXT NOT NULL,
  project_generation TEXT NOT NULL,
  platform TEXT NOT NULL,
  evidence TEXT NOT NULL,
  time_created INTEGER NOT NULL,
  PRIMARY KEY (delivery_id, attempt),
  CONSTRAINT channel_delivery_rejection_evidence CHECK (length(trim(evidence)) > 0)
);
CREATE INDEX channel_delivery_rejection_owner_idx ON channel_delivery_rejection(project_id, project_generation, platform);

-- REPLACE can bypass delete triggers when recursive triggers are disabled.
CREATE TRIGGER channel_delivery_rejection_no_replace BEFORE INSERT ON channel_delivery_rejection
WHEN EXISTS (SELECT 1 FROM channel_delivery_rejection WHERE delivery_id=NEW.delivery_id AND attempt=NEW.attempt)
BEGIN SELECT RAISE(ABORT, 'channel_delivery_rejection: immutable receipt'); END;
CREATE TRIGGER channel_delivery_rejection_no_update BEFORE UPDATE ON channel_delivery_rejection
BEGIN SELECT RAISE(ABORT, 'channel_delivery_rejection: immutable receipt'); END;
CREATE TRIGGER channel_delivery_rejection_no_delete BEFORE DELETE ON channel_delivery_rejection
BEGIN SELECT RAISE(ABORT, 'channel_delivery_rejection: immutable receipt'); END;`

// Applied only to the empty, frozen predecessor schema in the migrator's private
// target database. The declarative rebuild copies live columns and rowids itself.
export const STRUCTURAL_INTEGRITY_AND_DELIVERY_V37_DDL = `
CREATE UNIQUE INDEX "memory_file_owner_idx" ON "memory_file" ("id", "project_id");
DROP TABLE memory_chunk;
CREATE TABLE "memory_chunk" (
  "id" text PRIMARY KEY NOT NULL,
  "file_id" text NOT NULL,
  "project_id" text NOT NULL,
  "content" text NOT NULL,
  "token_count" integer NOT NULL,
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("file_id", "project_id") REFERENCES "memory_file"("id", "project_id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "memory_chunk_file_idx" ON "memory_chunk" ("file_id");
CREATE INDEX "memory_chunk_project_idx" ON "memory_chunk" ("project_id");

DROP INDEX IF EXISTS automation_definition_latest_idx;
DROP INDEX IF EXISTS automation_definition_tombstone_latest_idx;
DROP INDEX IF EXISTS event_job_definition_tombstone_latest_idx;
${CHANNEL_DELIVERY_REJECTION_V37_DDL}`

export function migrateStructuralIntegrityAndDeliveryV37(sqlite: SQLite) {
  // Ownership cannot be inferred safely from two conflicting projects. Check
  // before the table copy, while foreign keys are disabled for the upgrade.
  const [invalid] = queryAllFinalized<{ rowid: number }>(sqlite, `
    SELECT c.rowid FROM memory_chunk c
    WHERE NOT EXISTS (
      SELECT 1 FROM memory_file f JOIN project p ON p.id=f.project_id
      WHERE f.id=c.file_id AND f.project_id=c.project_id
    ) LIMIT 1`)
  if (invalid) {
    throw new SchemaMigrationError(
      "DATA_INTEGRITY_ERROR",
      `memory_chunk has no matching memory_file and project owner at rowid ${invalid.rowid}`,
    )
  }
  // Startup reconciliation owns the search projection, including its eligibility rules.
  sqlite.exec("DELETE FROM database_derived_index WHERE name='memory_fts'")
}
