import type { Database as SQLite } from "bun:sqlite"
import titleIndex from "./0015-memory-search-titles.sql" with { type: "text" }
import { memoryIndexTextV1 } from "../../memory/search-text"
import { queryAllFinalized } from "../sqlite-statement"

/** Retain the existing index's identity and eligibility; add only the canonical
 * owning file's derived title, under the migration owner's backup/transaction. */
export function indexHistoricalMemoryTitles(sqlite: SQLite): void {
  const rows = queryAllFinalized<{
    rowid: number
    content: string
    chunk_id: string
    project_id: string
    chunk_project: string | null
    file_project: string | null
    title: string | null
  }>(
    sqlite,
    `SELECT f.rowid, f.content, f.chunk_id, f.project_id,
      mc.project_id AS chunk_project, mf.project_id AS file_project, mf.title
     FROM memory_fts f
     LEFT JOIN memory_chunk mc ON mc.id=f.chunk_id
     LEFT JOIN memory_file mf ON mf.id=mc.file_id
     ORDER BY f.rowid`,
  )
  for (const row of rows) {
    if (row.chunk_project !== row.project_id || row.file_project !== row.project_id || row.title === null) {
      throw new Error(`Memory search title migration requires the canonical owner for chunk ${row.chunk_id}`)
    }
  }
  sqlite.exec(titleIndex)
  const insert = sqlite.query("INSERT INTO memory_fts(rowid,content,chunk_id,project_id,title) VALUES(?,?,?,?,?)")
  try {
    for (const row of rows) {
      insert.run(row.rowid, row.content, row.chunk_id, row.project_id, memoryIndexTextV1(row.title!))
    }
  } finally {
    insert.finalize()
  }
}
