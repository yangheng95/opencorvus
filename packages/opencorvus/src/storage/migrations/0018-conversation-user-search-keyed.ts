import type { Database as SQLite } from "bun:sqlite"
import conversationUserSearchKeyed from "./0018-conversation-user-search-keyed.sql" with { type: "text" }
import { memoryIndexTextV1 } from "../../memory/search-text"
import { sanitizeConversationSearchText } from "../../memory/sanitize-text"

const BACKFILL_BATCH_SIZE = 500

type BackfillRow = {
  part_rowid: number
  part_id: string
  message_id: string
  text: string
}

/**
 * Rebuild `conversation_user_fts` keyed directly by `part.rowid` (enabling
 * O(log N) trigger deletes), removing the stale `project_id` column in favor of
 * live `session.project_id` ownership and streaming historical user text Parts
 * in bounded keyset batches under the migration owner's backup and transaction.
 */
export function rebuildKeyedConversationUserSearchIndex(sqlite: SQLite): void {
  sqlite.exec(conversationUserSearchKeyed)
  const selectBatch = sqlite.query<BackfillRow, [number, number]>(
    `SELECT
      p.rowid AS part_rowid,
      p.id AS part_id,
      p.message_id AS message_id,
      json_extract(p.data, '$.text') AS text
     FROM part p
     JOIN message m ON m.id = p.message_id
     JOIN session s ON s.id = m.session_id
     WHERE p.rowid > ?
       AND s.kind != 'system'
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
     ORDER BY p.rowid ASC
     LIMIT ?`,
  )
  const insert = sqlite.query(
    "INSERT INTO conversation_user_fts(rowid, content, part_id, message_id) VALUES(?, ?, ?, ?)",
  )
  try {
    let lastRowid = 0
    while (true) {
      const batch = selectBatch.all(lastRowid, BACKFILL_BATCH_SIZE)
      if (batch.length === 0) break
      for (const row of batch) {
        lastRowid = row.part_rowid
        const sanitized = sanitizeConversationSearchText(row.text)
        if (!sanitized.trim()) continue
        insert.run(row.part_rowid, memoryIndexTextV1(sanitized), row.part_id, row.message_id)
      }
      if (batch.length < BACKFILL_BATCH_SIZE) break
    }
  } finally {
    selectBatch.finalize()
    insert.finalize()
  }
}
