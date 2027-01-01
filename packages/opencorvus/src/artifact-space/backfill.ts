import type { Database as SQLite } from "bun:sqlite"
import { getTableColumns, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { memoryIndexTextV1 } from "@/memory/search-text"
import { linkedTextCandidate } from "./session-projection"
import { ApplicationSchema } from "@/storage/schema"
import { queryAllFinalized } from "@/storage/sqlite-statement"
import { ArtifactSpaceEntryTable } from "./artifact-space.sql"
import {
  projectCommittedCatalogSnapshotsForTask,
  projectMessage,
  spaceKeys,
  projectEngineEnvelopes,
  type SpaceEntry,
} from "./projection"

function scanAuthoritativeArtifactSpaceSqlite(
  sqlite: SQLite,
  visit: (row: SpaceEntry) => void,
): void {
  const db = drizzle({ client: sqlite, schema: ApplicationSchema })
  for (const id of spaceKeys(db, sql`
      SELECT m.rowid key, m.id FROM message m WHERE
        EXISTS (SELECT 1 FROM interactive_artifact WHERE message_id=m.id)
        OR EXISTS (SELECT 1 FROM part WHERE message_id=m.id AND json_extract(data,'$.type')='file')
        OR (json_extract(m.data,'$.role')='assistant' AND EXISTS (
          SELECT 1 FROM part WHERE message_id=m.id AND ${linkedTextCandidate}))
        OR EXISTS (SELECT 1 FROM tool_part_request r JOIN tool_part_outcome o ON o.request_part_id=r.id
          WHERE r.message_id=m.id AND json_array_length(o.data,'$.attachments')>0)`)) {
    projectMessage(db, id, visit)
  }
  // Committed Task Artifact catalog snapshots precede engine envelopes so any
  // envelope carrying richer label/role metadata enriches the single entry.
  for (const taskRow of db.all<{
    taskID: string
    projectID: string
    projectWorktree: string
    directory: string
    title: string
    sessionID: string | null
  }>(sql`
    SELECT t.id taskID, t.project_id projectID, p.worktree projectWorktree, COALESCE(ts.directory, p.worktree) directory, t.title, t.session_id sessionID
    FROM engine_task t JOIN project p ON p.id=t.project_id
    LEFT JOIN session ts ON ts.id=t.session_id
    WHERE p.replay_run_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task' AND aggregate_id=t.id AND type='task.deleted')
      AND NOT EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=t.session_id AND type='session.deleted')
    ORDER BY t.rowid ASC`)) {
    projectCommittedCatalogSnapshotsForTask(taskRow, visit)
  }
  projectEngineEnvelopes(db, visit)
}

export function collectExpectedArtifactSpaceEntryIDsSqlite(sqlite: SQLite): Set<string> {
  const ids = new Set<string>()
  if (queryAllFinalized(sqlite, "SELECT 1 FROM sqlite_temp_master WHERE name='space_defer_to_v29'").length) return ids
  scanAuthoritativeArtifactSpaceSqlite(sqlite, (row) => {
    ids.add(row.id)
  })
  return ids
}

export function backfillArtifactSpaceSqlite(sqlite: SQLite): void {
  // A through-upgrade can cross both versions in one writer. The v29
  // preparation defers the scan until its columns and pin trigger exist.
  if (queryAllFinalized(sqlite, "SELECT 1 FROM sqlite_temp_master WHERE name='space_defer_to_v29'").length) return
  const columns = new Set(queryAllFinalized<{ name: string }>(sqlite, "PRAGMA table_info(artifact_space_entry)").map(c => c.name))
  const keys = (Object.keys(getTableColumns(ArtifactSpaceEntryTable)) as (keyof SpaceEntry)[]).filter(key => columns.has(key))
  const upsert = sqlite.query(`INSERT INTO artifact_space_entry (${keys.join(",")})
    VALUES (${keys.map(() => "?").join(",")})
    ON CONFLICT(id) DO UPDATE SET ${keys.filter(k => k !== "id").map(k => k + "=excluded." + k).join(",")}`)
  sqlite.exec("CREATE TEMP TABLE space_valid_entry (id TEXT PRIMARY KEY) WITHOUT ROWID")
  const keep = sqlite.query("INSERT OR IGNORE INTO space_valid_entry VALUES (?)")
  const write = (row: SpaceEntry) => {
    upsert.run(...keys.map(key => row[key] ?? null))
    keep.run(row.id)
  }
  // Roll back even intermediate upserts and pin triggers if a scan fails.
  sqlite.exec("SAVEPOINT space_reconcile")
  try {
    scanAuthoritativeArtifactSpaceSqlite(sqlite, write)
    sqlite.exec(`DELETE FROM artifact_space_entry WHERE id NOT IN (SELECT id FROM space_valid_entry);
      DELETE FROM artifact_space_pin WHERE NOT EXISTS (
        SELECT 1 FROM artifact_space_entry e WHERE e.id=entry_id AND e.project_id=artifact_space_pin.project_id
      )`)
    sqlite.exec("RELEASE space_reconcile")
  } catch (error) {
    sqlite.exec("ROLLBACK TO space_reconcile; RELEASE space_reconcile")
    throw error
  } finally {
    keep.finalize()
    upsert.finalize()
    sqlite.exec("DROP TABLE temp.space_valid_entry")
  }
}

export function populateArtifactSpaceFtsSqlite(sqlite: SQLite): void {
  if (!queryAllFinalized(sqlite, "SELECT 1 FROM sqlite_master WHERE name='artifact_space_entry'").length) return
  const page = sqlite.query<{ rowid: string; id: string; project_id: string; title: string; subtitle: string | null;
        owner_title: string; search_text: string }, []>(`SELECT CAST(rowid AS TEXT) rowid, id, project_id, title, subtitle, owner_title, search_text
     FROM artifact_space_entry ORDER BY artifact_space_entry.rowid`)
  const insert = sqlite.query(
    `INSERT INTO artifact_space_fts(rowid, title, subtitle, owner_title, search_text, entry_id, project_id)
     VALUES(?, ?, ?, ?, ?, ?, ?)`,
  )
  try {
    for (const row of page.iterate()) {
      insert.run(row.rowid, memoryIndexTextV1(row.title), memoryIndexTextV1(row.subtitle ?? ""),
        memoryIndexTextV1(row.owner_title), memoryIndexTextV1(row.search_text), row.id, row.project_id)
    }
  } finally {
    page.finalize()
    insert.finalize()
  }
}
