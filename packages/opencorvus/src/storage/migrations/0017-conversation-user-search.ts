import type { Database as SQLite } from "bun:sqlite"
import conversationUserSearch from "./0017-conversation-user-search.sql" with { type: "text" }
import { memoryIndexTextV1 } from "../../memory/search-text"
import { sanitizeMemoryText } from "../../memory/sanitize-text"
import { queryAllFinalized } from "../sqlite-statement"

/**
 * Backfill the derived full-text index of real user-authored conversation text
 * parts under the migration owner's backup and exclusive transaction without
 * modifying any canonical session, message, or part rows.
 */
export function indexHistoricalConversationUserInputs(sqlite: SQLite): void {
  const rows = queryAllFinalized<{
    part_id: string
    message_id: string
    project_id: string
    text: string
  }>(
    sqlite,
    `SELECT
      p.id AS part_id,
      p.message_id AS message_id,
      s.project_id AS project_id,
      json_extract(p.data, '$.text') AS text
     FROM part p
     JOIN message m ON m.id = p.message_id
     JOIN session s ON s.id = m.session_id
     WHERE s.kind != 'system'
       AND NOT EXISTS (
         SELECT 1 FROM protocol_event pe
         WHERE pe.aggregate_type = 'session'
           AND pe.aggregate_id = s.id
           AND pe.type = 'session.deleted'
       )
       AND json_extract(m.data, '$.role') = 'user'
       AND json_extract(m.data, '$.author') = 'user'
       AND json_extract(m.data, '$.copySources') IS NULL
       AND json_extract(p.data, '$.type') = 'text'
       AND json_type(p.data, '$.text') = 'text'
       AND (json_extract(p.data, '$.kind') IS NULL OR json_extract(p.data, '$.kind') = 'user_content')
       AND (json_extract(p.data, '$.source') IS NULL OR json_extract(p.data, '$.source') = 'user')
     ORDER BY p.time_created, p.id`,
  )
  sqlite.exec(conversationUserSearch)
  const insert = sqlite.query(
    "INSERT INTO conversation_user_fts(content, part_id, message_id, project_id) VALUES(?, ?, ?, ?)",
  )
  try {
    for (const row of rows) {
      const sanitized = sanitizeMemoryText(row.text)
      if (!sanitized.trim()) continue
      insert.run(memoryIndexTextV1(sanitized), row.part_id, row.message_id, row.project_id)
    }
  } finally {
    insert.finalize()
  }
}
