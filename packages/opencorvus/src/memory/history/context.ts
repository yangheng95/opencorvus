import { sql, and, eq, Database, desc, asc } from "@/storage/db"
import { MessageTable, SessionTable, ToolPartRequestTable, PartTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { visibleMessageFields, projectVisibleMessage, attachmentSource } from "./projection"
import type { AttachmentSource, AttachmentScope, SearchResultItem } from "./contracts"
import { attachmentLocatorPattern } from "@/session/attachment-index"

function visibleConversationMessageCondition() {
  return sql`COALESCE(json_extract(${MessageTable.data}, '$.summary'), 0) != 1 AND COALESCE(json_extract(${MessageTable.data}, '$.author'), '') != 'compaction'`
}

export function visibleProjectMessage(projectID: string) {
  return and(
    eq(SessionTable.project_id, projectID),
    sql`${SessionTable.kind} != 'system'`,
    sessionNotDeletedSql(SessionTable.id),
    visibleConversationMessageCondition(),
  )
}

// Every occurrence of a tool belongs to the same visible request and
// outcome. Decode them together, retaining ambiguity instead of picking
// whichever duplicate happened to be recorded last.
function toolAttachmentIndex(projectID: string, partID: string) {
  const refs = Database.transaction((db) => {
    const source = db
      .select({
        ...visibleMessageFields,
        directory: SessionTable.directory,
      })
      .from(ToolPartRequestTable)
      .innerJoin(MessageTable, eq(ToolPartRequestTable.message_id, MessageTable.id))
      .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
      .where(and(eq(ToolPartRequestTable.id, partID), visibleProjectMessage(projectID)))
      .get()
    return (
      source &&
      projectVisibleMessage(db, source, 0, {
        projectID,
        directory: source.directory,
        toolPartID: partID,
      }).attachmentRefs
    )
  })
  const index = new Map<string, AttachmentSource | undefined>()
  for (const { locator, url, filename } of refs ?? []) {
    if (locator) index.set(locator, index.has(locator) ? undefined : { url, filename, locator })
  }
  return index
}

/** Owned only by one synchronous group of lookups in one project. */
export class AttachmentLookup {
  readonly #tools = new Map<string, ReturnType<typeof toolAttachmentIndex>>()
  constructor(readonly projectID: string) {}

  find(partID: string, locator: string) {
    let index = this.#tools.get(partID)
    if (!index) {
      index = toolAttachmentIndex(this.projectID, partID)
      this.#tools.set(partID, index)
    }
    return index.get(locator)
  }
}

/** Resolve the recorded endpoint, not a prefix of a content address. */
export function resolveAttachmentLocator(
  locator: string,
  projectID: string,
  lookup?: AttachmentLookup,
): AttachmentSource {
  const match = attachmentLocatorPattern.exec(locator)
  if (!match) return { url: locator }
  const partID = match[1]!
  const unavailable = () => new Error(`Historical attachment unavailable in this project: ${locator}`)
  // The file Part is the entire endpoint. Bind visibility, ownership and
  // content in one statement, including when a batch repeats the Part.
  if (match[2] === "file") {
    const part = Database.use((db) =>
      db
        .select({ data: PartTable.data })
        .from(PartTable)
        .innerJoin(MessageTable, eq(PartTable.message_id, MessageTable.id))
        .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
        .where(and(eq(PartTable.id, partID), visibleProjectMessage(projectID)))
        .get(),
    )
    const source = part && attachmentSource(projectID, partID, part.data, "file", 0)
    if (source?.locator !== locator) throw unavailable()
    return source
  }
  if (lookup && lookup.projectID !== projectID) throw unavailable()
  const source = (lookup ?? new AttachmentLookup(projectID)).find(partID, locator)
  if (!source) throw unavailable()
  return source
}

export function loadSurroundingMessages(
  db: Database.TxOrDb,
  input: {
    sessionID: string
    anchor: { id: string; time_created: number }
    before: number
    after: number
    maxChars: number
    scope?: AttachmentScope
  },
): SearchResultItem["context"] {
  const visibleFilter = visibleConversationMessageCondition()
  // A row comparison lets SQLite seek to the anchor on message_session_time_idx.
  const position = sql`(${MessageTable.time_created}, ${MessageTable.id})`
  const anchor = sql`(${input.anchor.time_created}, ${input.anchor.id})`
  const olderRows = db
    .select(visibleMessageFields)
    .from(MessageTable)
    .where(and(eq(MessageTable.session_id, input.sessionID), visibleFilter, sql`${position} < ${anchor}`))
    .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
    .limit(input.before + 1)
    .all()

  const newerRows = db
    .select(visibleMessageFields)
    .from(MessageTable)
    .where(and(eq(MessageTable.session_id, input.sessionID), visibleFilter, sql`${position} > ${anchor}`))
    .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
    .limit(input.after + 1)
    .all()

  const hasOlder = olderRows.length > input.before
  const hasNewer = newerRows.length > input.after
  const before = olderRows
    .slice(0, input.before)
    .reverse()
    .map((row) => projectVisibleMessage(db, row, input.maxChars, input.scope))
  const after = newerRows
    .slice(0, input.after)
    .map((row) => projectVisibleMessage(db, row, input.maxChars, input.scope))

  return { before, after, hasOlder, hasNewer }
}
