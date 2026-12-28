import { sqliteTable, text, integer, index, primaryKey, foreignKey, uniqueIndex } from "drizzle-orm/sqlite-core"
import { ProjectTable } from "../project/project.sql"
import { SessionTable } from "../session/session.sql"
import { Timestamps } from "@/storage/schema.sql"

export type MemoryKind = "note" | "episode" | "fact" | "lesson" | "profile" | "user_message" | "project_context"
export type MemorySource = "agent" | "compaction" | "user" | "reflection"
export type RolloutOutcome = "completed" | "partial" | "failed" | "uncertain" | ""
export type RolloutExtractionStatus = "extracting" | "ready" | "noop" | "failed"

export const MemoryFileTable = sqliteTable(
  "memory_file",
  {
    id: text().primaryKey(),
    project_id: text()
      .notNull()
      .references(() => ProjectTable.id, { onDelete: "cascade" }),
    title: text().notNull(),
    source: text().notNull().$type<MemorySource>(),
    kind: text().notNull().$type<MemoryKind>().default("note"),
    key: text(),
    importance: integer().notNull().default(60),
    confidence: integer().notNull().default(75),
    ...Timestamps,
  },
  (table) => [
    uniqueIndex("memory_file_owner_idx").on(table.id, table.project_id),
    index("memory_file_project_idx").on(table.project_id),
    index("memory_file_kind_idx").on(table.kind),
    index("memory_file_key_idx").on(table.key),
  ],
)

export const MemoryChunkTable = sqliteTable(
  "memory_chunk",
  {
    id: text().primaryKey(),
    file_id: text().notNull(),
    project_id: text().notNull(),
    content: text().notNull(),
    token_count: integer().notNull(),
    ...Timestamps,
  },
  (table) => [
    foreignKey({
      columns: [table.file_id, table.project_id],
      foreignColumns: [MemoryFileTable.id, MemoryFileTable.project_id],
    }).onDelete("cascade").onUpdate("cascade"),
    index("memory_chunk_file_idx").on(table.file_id),
    index("memory_chunk_project_idx").on(table.project_id),
  ],
)

export const MemoryRolloutSummaryTable = sqliteTable(
  "memory_rollout_summary",
  {
    session_id: text()
      .primaryKey()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    project_id: text()
      .notNull()
      .references(() => ProjectTable.id, { onDelete: "cascade" }),
    directory: text().notNull(),
    git_branch: text(),
    slug: text().notNull().default(""),
    title: text().notNull().default(""),
    outcome: text().notNull().$type<RolloutOutcome>().default(""),
    handoff_summary: text().notNull().default(""),
    rollout_summary: text().notNull().default(""),
    keywords: text({ mode: "json" }).notNull().$type<string[]>(),
    pointers: text({ mode: "json" }).notNull().$type<string[]>(),
    global_preference_signals: text({ mode: "json" }).notNull().$type<string[]>(),
    token_count: integer().notNull().default(0),
    source_updated_at: integer().notNull().default(0),
    extraction_status: text().notNull().$type<RolloutExtractionStatus>(),
    last_error: text(),
    retry_after: integer(),
    lease_id: text(),
    lease_expires_at: integer(),
    usage_count: integer().notNull().default(0),
    last_used_at: integer(),
    ...Timestamps,
  },
  (table) => [
    index("memory_rollout_project_rank_idx").on(
      table.project_id,
      table.extraction_status,
      table.usage_count,
      table.time_updated,
    ),
    index("memory_rollout_project_source_idx").on(table.project_id, table.source_updated_at),
  ],
)

export const GlobalUserMemoryTable = sqliteTable("global_user_memory", {
  id: text().primaryKey(),
  content: text().notNull(),
  token_count: integer().notNull().default(0),
  ...Timestamps,
})

export const GlobalUserMemoryNoteTable = sqliteTable(
  "global_user_memory_note",
  {
    id: text().primaryKey(),
    content: text().notNull(),
    source_project_id: text().references(() => ProjectTable.id, { onDelete: "set null" }),
    source_session_id: text().references(() => SessionTable.id, { onDelete: "set null" }),
    ...Timestamps,
  },
  (table) => [
    index("global_user_memory_note_time_idx").on(table.time_created, table.id),
    index("global_user_memory_note_source_project_idx").on(table.source_project_id),
    index("global_user_memory_note_source_session_idx").on(table.source_session_id),
  ],
)

export const WelcomeSuggestionCacheTable = sqliteTable(
  "welcome_suggestion_cache",
  {
    scope_key: text().notNull(),
    locale: text().notNull(),
    project_id: text().references(() => ProjectTable.id, { onDelete: "cascade" }),
    suggestions: text({ mode: "json" }).notNull().$type<unknown[]>(),
    source_digest: text().notNull().default(""),
    lease_id: text(),
    lease_expires_at: integer(),
    retry_after: integer(),
    last_error: text(),
    ...Timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.scope_key, table.locale] }),
    index("welcome_suggestion_project_idx").on(table.project_id),
  ],
)
