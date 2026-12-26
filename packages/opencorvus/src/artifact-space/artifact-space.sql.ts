import { sql } from "drizzle-orm"
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import type {
  ArtifactSpaceCategory,
  ArtifactSpaceOwnerKind,
  ArtifactSpaceSourceKind,
} from "@opencorvus-ai/transport-protocol"
import { EngineTaskTable } from "@/engine/engine.sql"
import { ProjectTable } from "@/project/project.sql"
import { MessageTable, SessionTable } from "@/session/session.sql"

export const ArtifactSpaceEntryTable = sqliteTable(
  "artifact_space_entry",
  {
    id: text().primaryKey(),
    project_id: text()
      .notNull()
      .references(() => ProjectTable.id, { onDelete: "cascade" }),
    directory: text().notNull(),
    owner_kind: text().notNull().$type<ArtifactSpaceOwnerKind>(),
    owner_id: text().notNull(),
    owner_title: text().notNull().default(""),
    session_id: text().references(() => SessionTable.id, { onDelete: "cascade" }),
    task_id: text().references(() => EngineTaskTable.id, { onDelete: "cascade" }),
    message_id: text().references(() => MessageTable.id, { onDelete: "cascade" }),
    source_kind: text().notNull().$type<ArtifactSpaceSourceKind>(),
    category: text().notNull().$type<ArtifactSpaceCategory>(),
    renderer_or_mime: text().notNull(),
    title: text().notNull(),
    subtitle: text(),
    subtitle_metrics_json: text(),
    byte_size: integer(),
    cover_url: text(),
    source_download_json: text(),
    locator_json: text().notNull(),
    is_fork_copy: integer().notNull().default(0),
    search_text: text().notNull().default(""),
    time_created: integer().notNull(),
    time_updated: integer().notNull(),
  },
  (table) => [
    index("artifact_space_entry_project_time_idx").on(table.project_id, table.time_created, table.id),
    index("artifact_space_entry_category_time_idx").on(table.category, table.time_created, table.id),
    index("artifact_space_entry_owner_idx").on(table.owner_kind, table.owner_id),
    index("artifact_space_entry_session_idx").on(table.session_id),
    index("artifact_space_entry_task_idx").on(table.task_id),
    index("artifact_space_entry_message_idx").on(table.message_id),
  ],
)

export const ArtifactSpacePinTable = sqliteTable(
  "artifact_space_pin",
  {
    entry_id: text().primaryKey(),
    project_id: text()
      .notNull()
      .references(() => ProjectTable.id, { onDelete: "cascade" }),
    time_pinned: integer().notNull(),
  },
  (table) => [index("artifact_space_pin_project_idx").on(table.project_id, table.time_pinned)],
)

export const ArtifactSpaceChangeTable = sqliteTable(
  "artifact_space_change",
  {
    revision: integer().primaryKey({ autoIncrement: true }),
    project_id: text().notNull().references(() => ProjectTable.id, { onDelete: "cascade" }),
    directory: text().notNull(),
    entry_id: text(),
    action: text({ enum: ["upserted", "removed", "pinned"] }).notNull(),
    writer: text().notNull(),
  },
  (table) => [
    check("artifact_space_change_action", sql`${table.action} IN ('upserted','removed','pinned')`),
    index("artifact_space_change_project_idx").on(table.project_id),
  ],
)
