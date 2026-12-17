import { sql } from "@/storage/db"
import { ToolPartOutcomeTable, ToolPartProgressTable, ToolPartRequestTable } from "./session.sql"

/** Like assembleToolPart, use committed progress for failed calls when the
 * terminal metadata does not own the corresponding write receipt. */
export function recordedAttachmentWrites() {
  const data = ToolPartOutcomeTable.data
  const progress = ToolPartProgressTable
  const latest = sql`FROM ${progress}
    WHERE ${progress.request_part_id} = ${ToolPartRequestTable.id}
    ORDER BY ${progress.time_created} DESC, ${progress.id} DESC LIMIT 1`
  return sql<string | null>`CASE json_extract(${ToolPartRequestTable.data}, '$.tool')
    WHEN 'write' THEN CASE
      WHEN json_type(${data}, '$.metadata.source') = 'object'
        THEN json_array(json_extract(${data}, '$.metadata'))
      WHEN json_extract(${data}, '$.outcome') = 'failed' AND json_type(${data}, '$.metadata.source') IS NULL
        THEN (SELECT CASE WHEN json_type(${progress.metadata}, '$.source') = 'object'
          THEN json_array(json(${progress.metadata})) END ${latest})
      END
    WHEN 'run_script' THEN (
      SELECT json_group_array(CASE WHEN f.type = 'object' THEN
        CASE WHEN json_type(f.value, '$.source') = 'object' THEN json(f.value) END
      END ORDER BY f.key)
      FROM json_each(CASE
        WHEN json_extract(${data}, '$.outcome') = 'failed' AND json_type(${data}, '$.metadata.files') IS NULL
        THEN (SELECT ${progress.metadata} ${latest})
        ELSE json_extract(${data}, '$.metadata')
      END, '$.files') AS f
    )
  END`
}
