import type { Database as SQLite } from "bun:sqlite"
import { memoryIndexTextV1 } from "../../memory/search-text"
import { queryAllFinalized } from "../sqlite-statement"

/** Upgrade only the existing derived index, retaining every indexed identity
 * and its eligibility. The migration owner supplies backup and transaction. */
export function normalizeHistoricalMemorySearchText(sqlite: SQLite): void {
  const rows = queryAllFinalized<{ rowid: number; content: string }>(
    sqlite,
    "SELECT rowid, content FROM memory_fts ORDER BY rowid",
  )
  const update = sqlite.query("UPDATE memory_fts SET content=? WHERE rowid=?")
  try {
    for (const row of rows) update.run(memoryIndexTextV1(row.content), row.rowid)
  } finally {
    update.finalize()
  }
}
