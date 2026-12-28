import type { DocumentEnvelope } from "./contracts"
import { withDocument, storedEnvelope, envelopeInTransaction } from "./document-store"
import { MemoryFileTable, MemoryChunkTable, MemoryRolloutSummaryTable } from "../memory.sql"
import { sql, eq, and, notInArray, asc, Database } from "@/storage/db"
import * as SessionRolloutMemory from "../rollout-summary-facts"
import * as GlobalUserMemory from "../global-user-memory-facts"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { projectDocumentExcerpt } from "../search-text"
import { scope, filename } from "./events"
import z from "zod"
import { inboxRows, pendingEntries } from "./inbox"
import { computeRolloutDiff } from "./rollout-diff"
import { pruneUnreadableRolloutRefsInTransaction } from "./rollout-refs"
import { Token } from "@/util/token"
import { splitsSurrogatePair } from "@/util/utf8"

function promptDocument(db: Database.TxOrDb, projectID: string, envelope: DocumentEnvelope) {
  const notice = envelope.notice?.status === "unavailable" ? undefined : envelope.notice
  const content = pruneUnreadableRolloutRefsInTransaction(db, projectID, envelope.markdown)
  const tokenCount = content === envelope.markdown ? envelope.tokenCount : content ? Token.estimate(content) : 0
  return {
    content,
    revision: envelope.revision,
    tokenCount,
    notice,
  }
}

/** A new prefix needs only the committed document and its current notice. */
export function readForPrompt(projectID: string) {
  return withDocument(projectID, (db, envelope) => promptDocument(db, projectID, envelope))
}

/** One read snapshot for the two stores visible to memory.search. Organizer
 * acknowledgements advance revision even when the document is unchanged.
 * Semantic writes replace the entire chunk set, including same-clock edits. */
export function changeSnapshot(projectID: string, includeGlobal: boolean) {
  return withDocument(projectID, (db, envelope) => {
    const notes = db
      .select({
        id: MemoryFileTable.id,
        updated: MemoryFileTable.time_updated,
        // Keep the join on the file index. A second join key can make SQLite
        // scan every chunk in the Project once per file.
        chunk: sql<
          string | null
        >`min(${MemoryChunkTable.id}) filter (where ${MemoryChunkTable.project_id} = ${MemoryFileTable.project_id})`,
      })
      .from(MemoryFileTable)
      .leftJoin(MemoryChunkTable, eq(MemoryChunkTable.file_id, MemoryFileTable.id))
      .where(
        and(
          eq(MemoryFileTable.project_id, projectID),
          notInArray(MemoryFileTable.kind, ["project_context", "user_message"]),
        ),
      )
      .groupBy(MemoryFileTable.id)
      .orderBy(asc(MemoryFileTable.id))
      .all()
    const rollouts = db
      .select({
        sessionID: MemoryRolloutSummaryTable.session_id,
        updated: MemoryRolloutSummaryTable.time_updated,
        sourceUpdated: MemoryRolloutSummaryTable.source_updated_at,
      })
      .from(MemoryRolloutSummaryTable)
      .where(SessionRolloutMemory.visibleInProject(projectID))
      .orderBy(asc(MemoryRolloutSummaryTable.session_id))
      .all()
    const globalMarkdown = includeGlobal ? GlobalUserMemory.readForPrompt().content.trim() : undefined
    const visibleMarkdown = pruneUnreadableRolloutRefsInTransaction(db, projectID, envelope.markdown)
    return canonicalDigestSource("project-memory-change", {
      projectID,
      markdown: visibleMarkdown.trim(),
      notes,
      ...(rollouts.length > 0 ? { rollouts } : {}),
      ...(globalMarkdown ? { globalMarkdown } : {}),
    }).sha256
  })
}

export function readExcerptInTransaction(db: Database.TxOrDb, projectID: string, query: string) {
  const document = storedEnvelope(db, projectID)
  if (!document?.markdown) return
  const visibleMarkdown = pruneUnreadableRolloutRefsInTransaction(db, projectID, document.markdown)
  const match = projectDocumentExcerpt(visibleMarkdown, query)
  if (match) return { scope, filename, revision: document.revision, ...match }
}

type Page = { offset?: number; limit?: number }

function contentPage(content: string, input: Page) {
  const offset = z.number().int().nonnegative().parse(input.offset ?? 0)
  const limit = z.number().int().min(1).max(4000).parse(input.limit ?? 4000)
  let end = Math.min(content.length, offset + limit)
  // Preserve an explicit start and make progress even for a one-unit request.
  if (end - offset > 1 && splitsSurrogatePair(content, end)) end--
  return {
    offset,
    totalCharacters: content.length,
    content: content.slice(offset, end),
    nextOffset: end < content.length ? end : null,
  }
}

export function read(projectID: string, input: { unresolvedOffset?: number } & Page = {}) {
  return withDocument(projectID, (db, envelope) => {
    const document = documentView(db, projectID, envelope, input)
    if (input.offset === undefined && input.limit === undefined) return document
    return { ...document, ...contentPage(document.content, input) }
  })
}

export function readInTransaction(db: Database.TxOrDb, projectID: string, input: { unresolvedOffset?: number } = {}) {
  return documentView(db, projectID, envelopeInTransaction(db, projectID), input)
}

function documentView(
  db: Database.TxOrDb,
  projectID: string,
  envelope: DocumentEnvelope,
  input: { unresolvedOffset?: number },
) {
  const unresolvedOffset = z
    .number()
    .int()
    .nonnegative()
    .parse(input.unresolvedOffset ?? 0)
  const inbox = inboxRows(db, projectID)
  const unresolved = inbox.filter((row) => row.unresolved)
  const pendingCount = inbox.length - unresolved.length
  const rolloutCount =
    db
      .select({ count: sql<number>`count(*)` })
      .from(MemoryRolloutSummaryTable)
      .where(SessionRolloutMemory.visibleInProject(projectID))
      .get()?.count ?? 0
  return {
    filename,
    scope,
    ...promptDocument(db, projectID, envelope),
    status: envelope.status,
    pendingCount,
    rolloutCount,
    ...(unresolved.length
      ? {
          unresolvedCount: unresolved.length,
          unresolvedOffset,
          unresolvedNextOffset: unresolvedOffset + 50 < unresolved.length ? unresolvedOffset + 50 : null,
          unresolvedOccurrences: unresolved.slice(unresolvedOffset, unresolvedOffset + 50).map(({ entry }) => ({
            occurrenceID: entry.occurrenceID,
            originalTaskID: entry.taskID,
            originalSessionID: entry.sessionID,
            publicationID: entry.recovery?.publicationID,
            ownerResolution: "unresolved" as const,
          })),
        }
      : {}),
    droppedPendingCount: envelope.droppedPendingCount,
    timeCreated: envelope.timeCreated,
    timeUpdated: envelope.timeUpdated,
  }
}

export function pending(projectID: string) {
  return Database.transaction((db) => pendingEntries(db, projectID))
}

export type RolloutSelection = { maxRollouts?: number; maxUnusedDays?: number }

export function readForOrganization(projectID: string, options?: RolloutSelection) {
  return withDocument(projectID, (db, snapshot) => {
    const pending = pendingEntries(db, projectID)
    const activeRollouts = SessionRolloutMemory.selectForConsolidationInTransaction(db, {
      projectID,
      maxRollouts: options?.maxRollouts,
      maxUnusedDays: options?.maxUnusedDays,
    })
    const rolloutDiff = computeRolloutDiff(snapshot.consolidatedRollouts, activeRollouts)
    return {
      snapshot,
      pending,
      activeRollouts,
      rolloutDiff,
    }
  })
}

/** Read the same protected inbox evidence without assigning an unknown old
 * owner to the current Project generation. Pages bound ordinary Tool output. */
export function readRecovery(projectID: string, input: { occurrenceID: string } & Page) {
  return Database.transaction((db) => {
    const row = inboxRows(db, projectID, input.occurrenceID).find(
      (row) => row.entry.occurrenceID === input.occurrenceID && row.unresolved,
    )
    if (!row) return { status: "not_found" as const, occurrenceID: input.occurrenceID }
    return {
      status: "available" as const,
      occurrenceID: input.occurrenceID,
      ownerResolution: "unresolved" as const,
      ...contentPage(row.content, input),
    }
  })
}
