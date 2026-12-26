import type { Database as SQLite } from "bun:sqlite"
import { ARTIFACT_SPACE_FTS_DDL } from "../derived-index"
import { backfillArtifactSpaceSqlite } from "@/artifact-space/backfill"

export const ARTIFACT_SPACE_COHERENCE_V29_DDL = `ALTER TABLE "artifact_space_entry" ADD COLUMN "subtitle_metrics_json" text;

CREATE TABLE IF NOT EXISTS "artifact_space_change" (
  "revision" INTEGER PRIMARY KEY AUTOINCREMENT,
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE cascade,
  "directory" text NOT NULL,
  "entry_id" text,
  "action" text NOT NULL CHECK(action IN ('upserted','removed','pinned')),
  "writer" text NOT NULL
);
CREATE INDEX IF NOT EXISTS "artifact_space_change_project_idx" ON "artifact_space_change" ("project_id");

CREATE TRIGGER IF NOT EXISTS artifact_space_entry_retire_pin
AFTER DELETE ON artifact_space_entry
FOR EACH ROW
BEGIN
  DELETE FROM artifact_space_pin WHERE entry_id = OLD.id;
END;`

export function migrateArtifactSpaceCoherenceV29(sqlite: SQLite): void {
  sqlite.exec("DROP TABLE IF EXISTS temp.space_defer_to_v29")
  sqlite.exec(ARTIFACT_SPACE_FTS_DDL)
  backfillArtifactSpaceSqlite(sqlite)
  // An existing v28 database can already have a current search definition.
  sqlite.exec("DELETE FROM database_derived_index WHERE name = 'artifact_space_fts'")
}
