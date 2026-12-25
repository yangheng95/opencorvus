import type { Database as SQLite } from "bun:sqlite"
import { backfillArtifactSpaceSqlite } from "@/artifact-space/backfill"
import { ARTIFACT_SPACE_FTS_DDL } from "../derived-index"

export const ARTIFACT_SPACE_V28_DDL = `CREATE TABLE IF NOT EXISTS "artifact_space_entry" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "directory" text NOT NULL,
  "owner_kind" text NOT NULL,
  "owner_id" text NOT NULL,
  "owner_title" text NOT NULL DEFAULT '',
  "session_id" text,
  "task_id" text,
  "message_id" text,
  "source_kind" text NOT NULL,
  "category" text NOT NULL,
  "renderer_or_mime" text NOT NULL,
  "title" text NOT NULL,
  "subtitle" text,
  "byte_size" integer,
  "cover_url" text,
  "source_download_json" text,
  "locator_json" text NOT NULL,
  "is_fork_copy" integer NOT NULL DEFAULT 0,
  "search_text" text NOT NULL DEFAULT '',
  "time_created" integer NOT NULL,
  "time_updated" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE cascade,
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE cascade,
  FOREIGN KEY ("task_id") REFERENCES "engine_task"("id") ON DELETE cascade,
  FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE cascade
);

CREATE INDEX IF NOT EXISTS "artifact_space_entry_project_time_idx"
  ON "artifact_space_entry" ("project_id", "time_created", "id");
CREATE INDEX IF NOT EXISTS "artifact_space_entry_category_time_idx"
  ON "artifact_space_entry" ("category", "time_created", "id");
CREATE INDEX IF NOT EXISTS "artifact_space_entry_owner_idx"
  ON "artifact_space_entry" ("owner_kind", "owner_id");
CREATE INDEX IF NOT EXISTS "artifact_space_entry_session_idx"
  ON "artifact_space_entry" ("session_id");
CREATE INDEX IF NOT EXISTS "artifact_space_entry_task_idx"
  ON "artifact_space_entry" ("task_id");
CREATE INDEX IF NOT EXISTS "artifact_space_entry_message_idx"
  ON "artifact_space_entry" ("message_id");

CREATE TABLE IF NOT EXISTS "artifact_space_pin" (
  "entry_id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL,
  "time_pinned" integer NOT NULL,
  FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE cascade
);

CREATE INDEX IF NOT EXISTS "artifact_space_pin_project_idx"
  ON "artifact_space_pin" ("project_id", "time_pinned");

${ARTIFACT_SPACE_FTS_DDL}

CREATE TRIGGER IF NOT EXISTS artifact_space_fts_delete
AFTER DELETE ON artifact_space_entry
FOR EACH ROW
BEGIN
  DELETE FROM artifact_space_fts WHERE rowid = OLD.rowid;
END;`

export function migrateArtifactSpaceV28(sqlite: SQLite): void {
  backfillArtifactSpaceSqlite(sqlite)
}
