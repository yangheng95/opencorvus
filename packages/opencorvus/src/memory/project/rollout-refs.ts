import { MemoryRolloutSummaryTable } from "../memory.sql"
import * as SessionRolloutMemory from "../rollout-summary-facts"
import { Database, and, inArray } from "@/storage/db"

const ROLLOUT_ID_TOKEN = /\brollout:(ses_[A-Za-z0-9_-]+)\b/g
const WRAPPED_ROLLOUT_REF =
  /(?:\s*[\(\[]\s*(?:(?:see|from|ref|source|via)\s+)?`?rollout:(ses_[A-Za-z0-9_-]+)`?\s*[\)\]]|`rollout:(ses_[A-Za-z0-9_-]+)`|\brollout:(ses_[A-Za-z0-9_-]+)\b)/gi

export function extractRolloutRefSessionIDs(markdown: string): string[] {
  const found = new Set<string>()
  for (const match of markdown.matchAll(ROLLOUT_ID_TOKEN)) {
    const id = match[1]
    if (id) found.add(id)
  }
  return [...found]
}

/**
 * Strip `rollout:<sessionID>` references that are not backed by a visible, ready
 * rollout summary in the current Project while preserving the surrounding durable fact text.
 */
export function pruneUnreadableRolloutRefs(markdown: string, visibleSessionIDs: ReadonlySet<string>): string {
  if (!markdown || !markdown.includes("rollout:")) return markdown
  let changed = false
  const lines = markdown.split("\n").map((line) => {
    if (!line.includes("rollout:")) return line
    const next = line.replace(WRAPPED_ROLLOUT_REF, (full, wrappedId?: string, backtickId?: string, bareId?: string) => {
      const id = wrappedId ?? backtickId ?? bareId
      if (!id || visibleSessionIDs.has(id)) return full
      changed = true
      return ""
    })
    if (next === line) return line
    return next
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\s+([,.;:])/g, "$1")
      .replace(/[ \t]+$/g, "")
  })
  if (!changed) return markdown
  return lines.join("\n")
}

export function pruneUnreadableRolloutRefsInTransaction(
  db: Database.TxOrDb,
  projectID: string,
  markdown: string,
): string {
  const referenced = extractRolloutRefSessionIDs(markdown)
  if (referenced.length === 0) return markdown
  const rows = db
    .select({ sessionID: MemoryRolloutSummaryTable.session_id })
    .from(MemoryRolloutSummaryTable)
    .where(
      and(
        SessionRolloutMemory.visibleInProject(projectID),
        inArray(MemoryRolloutSummaryTable.session_id, referenced),
      ),
    )
    .all()
  const visible = new Set(rows.map((row) => row.sessionID))
  return pruneUnreadableRolloutRefs(markdown, visible)
}
