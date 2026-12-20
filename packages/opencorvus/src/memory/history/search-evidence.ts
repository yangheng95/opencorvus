import { type SessionKind, PartTable } from "@/session/session.sql"
import { sql, Database, and, inArray, asc } from "@/storage/db"
import { sanitizeConversationSearchText } from "../sanitize-text"
import { PART_SEPARATOR } from "./contracts"

export type CandidateRow = {
  part_id: string
  message_id: string
  session_id: string
  session_title: string
  session_kind: SessionKind
  time_archived: number | null
  time_created: number
  text: string
  rank: number
  highlighted: string
  has_other_content: number
}

export function eligibleUserTextSql(alias: "p" | "sibling" | "part") {
  const data = sql.raw(`${alias}.data`)
  return sql`json_extract(${data}, '$.type') = 'text'
      AND json_type(${data}, '$.text') = 'text'
      AND COALESCE(json_extract(${data}, '$.kind'), 'user_content') = 'user_content'
      AND COALESCE(json_extract(${data}, '$.source'), 'user') = 'user'`
}

type TextSegment = { id: string; text: string }

export function loadMultipartText(db: Database.TxOrDb, rows: CandidateRow[]) {
  const ids = rows.filter((row) => row.has_other_content).map((row) => row.message_id)
  const groups = new Map<string, TextSegment[]>()
  if (!ids.length) return groups
  const parts = db
    .select({
      messageID: PartTable.message_id,
      id: PartTable.id,
      text: sql<string>`json_extract(${PartTable.data}, '$.text')`,
    })
    .from(PartTable)
    .where(and(inArray(PartTable.message_id, ids), eligibleUserTextSql("part")))
    .orderBy(asc(PartTable.message_id), asc(PartTable.time_created), asc(PartTable.id))
    .all()
  for (const part of parts) {
    const text = part.text.trim()
    if (!text) continue
    const segments = groups.get(part.messageID) ?? []
    segments.push({ id: part.id, text })
    groups.set(part.messageID, segments)
  }
  return groups
}

/** Map the indexed Part into the same joined, sanitized text returned by history_context. */
export function locateMatch(row: CandidateRow, sanitized: string, start: number, segments?: TextSegment[]) {
  const trimmed = row.text.trim()
  const leading = row.text.length - row.text.trimStart().length
  const trailing = row.text.length - row.text.trimEnd().length
  const body = sanitized.slice(leading, sanitized.length - trailing)
  if (trimmed !== row.text && sanitizeConversationSearchText(trimmed) !== body) return
  const local = start - leading
  if (local < 0 || local >= body.length) return
  if (!row.has_other_content) return { matchOffset: local, totalChars: body.length }
  if (!segments) return
  const matched = segments.findIndex((part) => part.id === row.part_id)
  if (matched < 0) return
  const text = segments.map((part) => part.text)
  const projected = text.map(sanitizeConversationSearchText)
  const joined = projected.join(PART_SEPARATOR)
  // Redaction may span Parts. Only advertise coordinates when both projections agree.
  if (projected[matched] !== body || sanitizeConversationSearchText(text.join(PART_SEPARATOR)) !== joined) return
  let matchOffset = local
  for (let i = 0; i < matched; i++) matchOffset += projected[i]!.length + PART_SEPARATOR.length
  return { matchOffset, totalChars: joined.length }
}
