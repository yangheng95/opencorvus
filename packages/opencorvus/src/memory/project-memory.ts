import { Token } from "@/util/token"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { splitsSurrogatePair } from "@/util/utf8"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Database, and, asc, desc, eq, gt, inArray, lt, lte, notInArray, or, sql } from "@/storage/db"
import { MemoryChunkTable, MemoryFileTable, MemoryRolloutSummaryTable } from "./memory.sql"
import * as SessionRolloutMemory from "./rollout-summary-facts"
import * as GlobalUserMemory from "./global-user-memory-facts"
import { projectDocumentExcerpt } from "./search-text"
import { UserInputProvenance } from "./user-input-provenance"
import { MessageTable, PartTable, SessionTable } from "@/session/session.sql"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Message } from "@/session/message"
import { AttachmentStore } from "@/storage/attachment-store"
import { deriveTitle } from "@/title/derive"
import { Bus } from "@/bus"
import { BusPublicationOutboxTable, BusPublicationOwnerTable } from "@/bus/bus.sql"
import { ProjectTable } from "@/project/project.sql"
import { BusEvent } from "@/bus/bus-event"
import { Identifier } from "@/id/id"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
export { InteractionUserInput } from "./interaction-user-input"
export { ProjectMemoryInvariantError } from "./project-memory-entry"
export type { Entry } from "./project-memory-entry"
import {
  Entry,
  Attachment,
  Snapshot,
  ProjectMemoryInvariantError,
  fileID,
  chunkID,
  assertFileOwnership,
  assertChunkOwnership,
  sanitizeText,
  sanitizeJSON,
  safeMetadata,
  insertEntry,
} from "./project-memory-entry"

const SEMANTIC_VERSION = 1 as const
const DOCUMENT_VERSION = 1 as const
const DEFAULT_DOCUMENT_TOKEN_LIMIT = 10_000
const RECENT_COVERAGE_LIMIT = 500
const ORGANIZER_LEASE_TTL_MS = 15 * 60_000

const OrganizationRequested = BusEvent.define(
  "project.memory.organize.requested",
  z.object({ projectID: z.string().min(1) }),
)

const NoticeChanged = BusEvent.define(
  "project.memory.notice.changed",
  z.object({
    projectID: z.string().min(1),
    status: z.enum([
      "idle",
      "organizing",
      "capacity_reached",
      "evidence_too_large",
      "model_context_incompatible",
      "unavailable",
      "retry_wait",
    ]),
    message: z.string().min(1),
    generation: z.string().min(1),
    acknowledged: z.boolean(),
  }),
)

const OrganizerStatus = z.enum([
  "idle",
  "organizing",
  "capacity_reached",
  "evidence_too_large",
  "model_context_incompatible",
  "unavailable",
  "retry_wait",
])
export type OrganizerStatus = z.infer<typeof OrganizerStatus>

const ConsolidatedRolloutRef = z.object({
  sessionID: z.string().min(1),
  slug: z.string(),
  title: z.string(),
  sourceUpdatedAt: z.number().int().nonnegative(),
  digest: z.string().min(1),
})
export type ConsolidatedRolloutRef = z.infer<typeof ConsolidatedRolloutRef>

const DocumentEnvelope = z.object({
  version: z.literal(DOCUMENT_VERSION),
  revision: z.number().int().nonnegative(),
  markdown: z.string(),
  tokenCount: z.number().int().nonnegative(),
  status: OrganizerStatus,
  recentCoveredOccurrenceIDs: z.array(z.string()).max(RECENT_COVERAGE_LIMIT),
  consolidatedRollouts: z.array(ConsolidatedRolloutRef).default([]),
  droppedPendingCount: z.number().int().nonnegative(),
  availabilityGeneration: z.number().int().nonnegative(),
  organizerLease: z
    .object({
      id: z.string().min(1),
      availabilityGeneration: z.number().int().nonnegative(),
      revision: z.number().int().nonnegative(),
      expiresAt: z.number().int().nonnegative(),
    })
    .optional(),
  notice: z
    .object({
      status: OrganizerStatus,
      message: z.string().min(1),
      generation: z.string().min(1),
      acknowledged: z.boolean(),
    })
    .optional(),
  timeCreated: z.number().int().nonnegative(),
  timeUpdated: z.number().int().nonnegative(),
})
export type DocumentEnvelope = z.infer<typeof DocumentEnvelope>

export const ProtectedProjectMemoryError = NamedError.create(
  "ProtectedProjectMemoryError",
  z.object({
    message: z.string(),
    code: z.literal("protected_project_memory"),
    fileID: z.string(),
  }),
)

function documentFileID(projectID: string) {
  return Identifier.deterministic("memory", `project-context\0${projectID}`)
}

function documentChunkID(projectID: string) {
  return Identifier.deterministic("memchunk", `project-context\0${projectID}`)
}

function currentOrganizerLease(envelope: DocumentEnvelope, input: { leaseID: string; expectedRevision: number }) {
  const lease = envelope.organizerLease
  return lease &&
    lease.id === input.leaseID &&
    lease.availabilityGeneration === envelope.availabilityGeneration &&
    lease.revision === input.expectedRevision
    ? lease
    : undefined
}

function ownsOrganizerLease(
  envelope: DocumentEnvelope,
  input: { leaseID: string; expectedRevision: number; time: number },
) {
  const lease = currentOrganizerLease(envelope, input)
  return Boolean(lease && lease.expiresAt > input.time)
}

function initialEnvelope(now = Date.now()): DocumentEnvelope {
  return DocumentEnvelope.parse({
    version: DOCUMENT_VERSION,
    revision: 0,
    markdown: "",
    tokenCount: 0,
    status: "idle",
    recentCoveredOccurrenceIDs: [],
    consolidatedRollouts: [],
    droppedPendingCount: 0,
    availabilityGeneration: 0,
    timeCreated: now,
    timeUpdated: now,
  })
}

export interface RolloutConsolidationDiff {
  added: SessionRolloutMemory.ConsolidationSnapshotItem[]
  updated: SessionRolloutMemory.ConsolidationSnapshotItem[]
  removed: ConsolidatedRolloutRef[]
  hasChanges: boolean
}

export function computeRolloutDiff(
  previous: readonly ConsolidatedRolloutRef[],
  current: readonly SessionRolloutMemory.ConsolidationSnapshotItem[],
): RolloutConsolidationDiff {
  const prevMap = new Map(previous.map((item) => [item.sessionID, item]))
  const currMap = new Map(current.map((item) => [item.sessionID, item]))
  const added: SessionRolloutMemory.ConsolidationSnapshotItem[] = []
  const updated: SessionRolloutMemory.ConsolidationSnapshotItem[] = []
  const removed: ConsolidatedRolloutRef[] = []

  for (const item of current) {
    const old = prevMap.get(item.sessionID)
    if (!old) added.push(item)
    else if (old.digest !== item.digest) updated.push(item)
  }
  for (const old of previous) {
    if (!currMap.has(old.sessionID)) removed.push(old)
  }

  return {
    added,
    updated,
    removed,
    hasChanges: added.length > 0 || updated.length > 0 || removed.length > 0,
  }
}

function storedEnvelope(db: Database.TxOrDb, projectID: string): DocumentEnvelope | undefined {
  const id = documentFileID(projectID)
  const cid = documentChunkID(projectID)
  const file = db.select().from(MemoryFileTable).where(eq(MemoryFileTable.id, id)).get()
  const chunk = db.select().from(MemoryChunkTable).where(eq(MemoryChunkTable.id, cid)).get()
  assertFileOwnership(file, {
    id,
    projectID,
    source: "reflection",
    kind: "project_context",
    key: "project-memory-document",
    occurrenceID: "project-context",
  })
  assertChunkOwnership(chunk, { id: cid, fileID: id, projectID, occurrenceID: "project-context" })
  if (chunk) return DocumentEnvelope.parse(JSON.parse(chunk.content))
}

function envelopeInTransaction(db: Database.TxOrDb, projectID: string): DocumentEnvelope {
  const current = storedEnvelope(db, projectID)
  if (current) return current
  const id = documentFileID(projectID)
  const cid = documentChunkID(projectID)
  const envelope = initialEnvelope()
  const content = JSON.stringify(envelope)
  db.insert(MemoryFileTable)
    .values({
      id,
      project_id: projectID,
      title: "Project MEMORY.MD",
      source: "reflection",
      kind: "project_context",
      key: "project-memory-document",
      importance: 100,
      confidence: 100,
      time_created: envelope.timeCreated,
      time_updated: envelope.timeUpdated,
    })
    .onConflictDoNothing()
    .run()
  db.insert(MemoryChunkTable)
    .values({
      id: cid,
      file_id: id,
      project_id: projectID,
      content,
      token_count: 0,
      time_created: envelope.timeCreated,
      time_updated: envelope.timeUpdated,
    })
    .onConflictDoNothing()
    .run()
  const stored = db
    .select({ content: MemoryChunkTable.content })
    .from(MemoryChunkTable)
    .where(eq(MemoryChunkTable.id, cid))
    .get()
  if (!stored) throw new Error(`Project MEMORY.MD envelope could not be initialized for ${projectID}`)
  return DocumentEnvelope.parse(JSON.parse(stored.content))
}

/** Keep established documents on a read snapshot. Only first access needs
 * a writer, and the creator must check again after acquiring that reservation. */
function withDocument<T>(
  projectID: string,
  select: (db: Database.TxOrDb, envelope: DocumentEnvelope) => T,
): T {
  const existing = Database.transaction((db) => {
    const envelope = storedEnvelope(db, projectID)
    if (envelope) return { value: select(db, envelope) }
  })
  if (existing) return existing.value
  return Database.immediateTransaction((db) => ({ value: select(db, envelopeInTransaction(db, projectID)) })).value
}

function writeEnvelope(db: Database.TxOrDb, projectID: string, envelope: DocumentEnvelope) {
  const parsed = DocumentEnvelope.parse(envelope)
  db.update(MemoryChunkTable)
    .set({ content: JSON.stringify(parsed), token_count: parsed.tokenCount, time_updated: parsed.timeUpdated })
    .where(and(eq(MemoryChunkTable.id, documentChunkID(projectID)), eq(MemoryChunkTable.project_id, projectID)))
    .run()
  db.update(MemoryFileTable)
    .set({ time_updated: parsed.timeUpdated })
    .where(and(eq(MemoryFileTable.id, documentFileID(projectID)), eq(MemoryFileTable.project_id, projectID)))
    .run()
}

function inboxOwners(db: Database.TxOrDb, kind: "task" | "session", ids: Set<string>) {
  const result = new Map<string, { projectID: string; deleted: number }>()
  if (ids.size === 0) return result
  const table = kind === "task" ? EngineTaskTable : SessionTable
  const rows = db.all<{ id: string; projectID: string; deleted: number }>(sql`
    SELECT owner.id, owner.project_id AS projectID, EXISTS (
      SELECT 1 FROM ${ProtocolEventTable} AS event
      WHERE event.aggregate_type = ${kind} AND event.aggregate_id = owner.id AND event.type = ${kind + ".deleted"}
    ) AS deleted
    FROM ${table} AS owner
    WHERE owner.id IN (SELECT value FROM json_each(${JSON.stringify([...ids])}))
  `)
  for (const row of rows) result.set(row.id, row)
  return result
}

function inboxRows(db: Database.TxOrDb, projectID: string, occurrenceID?: string) {
  const candidates = occurrenceID === undefined
    ? undefined
    : Entry.shape.occurrenceKind.options.map((kind) => fileID(projectID, kind, occurrenceID))
  const taskIDs = new Set<string>()
  const sessionIDs = new Set<string>()
  const rows = db
    .select({ id: MemoryFileTable.id, content: MemoryChunkTable.content })
    .from(MemoryFileTable)
    .innerJoin(MemoryChunkTable, eq(MemoryChunkTable.file_id, MemoryFileTable.id))
    .where(
      and(
        eq(MemoryFileTable.project_id, projectID),
        eq(MemoryFileTable.kind, "user_message"),
        candidates && inArray(MemoryFileTable.id, candidates),
      ),
    )
    // Source clocks can tie or run behind an in-flight prefix. Compare only live insertions
    // within this read. Occurrence IDs, never row numbers, fence the subsequent commit.
    .orderBy(asc(sql<number>`${MemoryFileTable}.rowid`))
    .all()
    .map((row) => {
      const entry = Entry.parse(JSON.parse(row.content))
      if (entry.ownerKind === "task") taskIDs.add(entry.ownerID)
      else sessionIDs.add(entry.ownerID)
      if (entry.sessionID) sessionIDs.add(entry.sessionID)
      return { fileID: row.id, content: row.content, entry }
    })

  // Keep ownership and tombstones local to this read. Settlement checks the live inbox again.
  const tasks = inboxOwners(db, "task", taskIDs)
  const sessions = inboxOwners(db, "session", sessionIDs)
  return rows.map(({ fileID, content, entry }) => {
    const owner = (entry.ownerKind === "task" ? tasks : sessions).get(entry.ownerID)
    const source = entry.sessionID ? sessions.get(entry.sessionID) : undefined
    const { occurrenceID } = entry
    if (entry.projectID !== projectID)
      throw new ProjectMemoryInvariantError({
        message: `Project memory occurrence ${occurrenceID} has a conflicting source Project`,
        occurrenceID,
        fileID,
      })
    if (owner && owner.projectID !== projectID)
      throw new ProjectMemoryInvariantError({
        message: `Project memory occurrence ${occurrenceID} has a conflicting owner Project`,
        occurrenceID,
        fileID,
      })
    if (source && source.projectID !== projectID)
      throw new ProjectMemoryInvariantError({
        message: `Project memory occurrence ${occurrenceID} has a conflicting source Session Project`,
        occurrenceID,
        fileID,
      })
    return {
      fileID,
      content,
      entry,
      unresolved:
        entry.recovery?.ownerResolution === "unresolved" ||
        !owner ||
        Boolean(owner.deleted) ||
        Boolean(entry.sessionID && (!source || source.deleted)),
    }
  })
}

function pendingRows(db: Database.TxOrDb, projectID: string) {
  return inboxRows(db, projectID).filter((row) => !row.unresolved)
}

function pendingEntries(db: Database.TxOrDb, projectID: string) {
  return pendingRows(db, projectID).map((row) => row.entry)
}

function safeAttachment(
  input: { url: string; mime: string; filename?: string; size?: number },
  index: number,
  projectID?: string,
) {
  const located = AttachmentStore.nameFromUrl(input.url)
  return Attachment.parse({
    filename: safeMetadata(
      AttachmentStore.displayFilename({ filename: input.filename, mime: input.mime, index }),
      `attachment-${index + 1}`,
    ),
    mime: safeMetadata(input.mime, "application/octet-stream"),
    reference:
      located && (!projectID || located.projectID === projectID)
        ? `/attachment/${located.projectID}/${located.name}`
        : "<external-reference-omitted>",
    ...(input.size === undefined ? {} : { size: input.size }),
  })
}

function snapshot(info: Message.Info, parts: Message.Part[], projectID?: string): z.infer<typeof Snapshot> {
  const attachments = parts
    .filter((part): part is Message.FilePart => part.type === "file")
    .map((part, index) => safeAttachment(part, index, projectID))
  return Snapshot.parse({
    messageID: info.id,
    role: info.role,
    author: info.author,
    text: sanitizeText(
      parts
        .filter((part): part is Message.TextPart => part.type === "text" && part.kind !== "context")
        .map((part) => part.text)
        .join("\n\n"),
    ),
    attachments,
  })
}

function persistedMessage(row: typeof MessageTable.$inferSelect, parts: Array<typeof PartTable.$inferSelect>) {
  const info = Message.Info.parse({ ...row.data, id: row.id, sessionID: row.session_id })
  const parsedParts = parts.map((part) =>
    Message.Part.parse({
      ...part.data,
      id: part.id,
      messageID: part.message_id,
      sessionID: row.session_id,
    }),
  )
  return { info, parts: parsedParts }
}

function previousContext(
  db: Database.TxOrDb,
  sessionID: string,
  before?: { messageID: string; timeCreated: number },
  projectID?: string,
) {
  const rows = db
    .select()
    .from(MessageTable)
    .where(
      before
        ? and(
            eq(MessageTable.session_id, sessionID),
            or(
              lt(MessageTable.time_created, before.timeCreated),
              and(eq(MessageTable.time_created, before.timeCreated), lt(MessageTable.id, before.messageID)),
            ),
          )
        : eq(MessageTable.session_id, sessionID),
    )
    .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
    .limit(2)
    .all()
    .reverse()
  const read = (row: typeof MessageTable.$inferSelect) => {
    const parts = db
      .select()
      .from(PartTable)
      .where(eq(PartTable.message_id, row.id))
      .orderBy(asc(PartTable.time_created), asc(PartTable.id))
      .all()
    return persistedMessage(row, parts)
  }
  const messages = rows.map(read)
  const context = messages.map(({ info, parts }) => snapshot(info, parts, projectID))
  const [first, last] = messages
  if (
    first?.info.role !== "assistant" ||
    last?.info.role !== "assistant" ||
    first.info.parentID !== last.info.parentID
  ) return context

  // A tool loop can occupy both slots with steps from a single request.
  // A step with no projected text or files can give its slot to that request.
  const empty = context.findIndex((item) => !item.text.trim() && item.attachments.length === 0)
  if (empty === -1) return context
  const parent = db
    .select()
    .from(MessageTable)
    .where(and(eq(MessageTable.id, first.info.parentID), eq(MessageTable.session_id, sessionID)))
    .get()
  if (!parent || parent.data.role !== "user" || parent.time_created > rows[0]!.time_created) return context
  const request = read(parent)
  if (request.info.role !== "user" || !UserInputProvenance.read(request.info.extra)) return context
  return [snapshot(request.info, request.parts, projectID), context[empty === 0 ? 1 : 0]!]
}

function owner(db: Database.TxOrDb, input: { sessionID?: string; taskID?: string; text: string }) {
  if (input.taskID) {
    const task = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, input.taskID)).get()
    if (!task) throw new Error(`Project memory Task owner not found: ${input.taskID}`)
    return {
      ownerKind: "task" as const,
      ownerID: task.id,
      ownerNameAtCapture: safeMetadata(task.title, "Untitled task"),
    }
  }
  if (!input.sessionID) throw new Error("Project memory occurrence requires a Task or Session owner")
  let current: string | undefined = input.sessionID
  const visited = new Set<string>()
  while (current && !visited.has(current)) {
    visited.add(current)
    const task = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.session_id, current)).get()
    if (task)
      return {
        ownerKind: "task" as const,
        ownerID: task.id,
        ownerNameAtCapture: safeMetadata(task.title, "Untitled task"),
      }
    const session = db.select().from(SessionTable).where(eq(SessionTable.id, current)).get()
    if (!session) break
    if (current === input.sessionID) {
      const defaultTitle = ["Chat", "Work", "Mission Control"].includes(session.title)
      const title = defaultTitle && input.text.trim() ? deriveTitle(sanitizeText(input.text)) : session.title
      if (!session.parent_id) {
        return {
          ownerKind: "conversation" as const,
          ownerID: session.id,
          ownerNameAtCapture: safeMetadata(title, "Untitled conversation"),
        }
      }
    }
    current = session.parent_id ?? undefined
  }
  const session = db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
  if (!session) throw new Error(`Project memory Session owner not found: ${input.sessionID}`)
  return {
    ownerKind: "conversation" as const,
    ownerID: session.id,
    ownerNameAtCapture: safeMetadata(session.title, "Untitled conversation"),
  }
}

function insert(db: Database.TxOrDb, entry: Entry) {
  const { created, ...result } = insertEntry(db, entry)
  if (created) Bus.publishOwnedInTransaction(OrganizationRequested, { projectID: entry.projectID })
  return result
}

export namespace ProjectMemory {
  export const Event = { OrganizationRequested, NoticeChanged }
  export const filename = "MEMORY.MD" as const
  export const scope = "project" as const
  export const documentTokenLimit = DEFAULT_DOCUMENT_TOKEN_LIMIT

  // The notice and its publication commit together. A local bus delivery
  // and an external database wake may both cover the same publication.
  export function createNoticeReader() {
    const publication = BusPublicationOutboxTable
    const owner = BusPublicationOwnerTable
    const row = sql<number>`${publication}.rowid`
    const tip = () => Database.use((db) =>
      db.select({ position: row }).from(publication).orderBy(desc(row)).limit(1).get()?.position ?? 0,
    )
    let position = tip()
    const epoch = Database.physicalConnectionEpoch()
    return () => {
      if (Database.physicalConnectionEpoch() !== epoch) throw new Error("Project memory stream database changed")
      const end = tip()
      if (end < position) throw new Error("Project memory publication cursor invalidated")
      if (end === position) return []
      const changes = Database.use((db) => db
        .select({ projectID: publication.project_id, sequence: sql<number>`max(${publication.time_created})` })
        .from(publication)
        .innerJoin(owner, eq(publication.occurrence_id, owner.occurrence_id))
        .innerJoin(ProjectTable, and(
          eq(ProjectTable.id, publication.project_id),
          eq(ProjectTable.generation, owner.project_generation),
        ))
        .where(and(gt(row, position), lte(row, end), eq(publication.event_type, NoticeChanged.type)))
        .groupBy(publication.project_id)
        .all())
      position = end
      return changes
    }
  }

  export const TestHooks = {
    userFile: fileID,
    userChunk: (projectID: string, kind: Entry["occurrenceKind"], occurrenceID: string) =>
      chunkID(fileID(projectID, kind, occurrenceID)),
    documentFile: documentFileID,
    documentChunk: documentChunkID,
  }

  export const userInputExtra = UserInputProvenance.create

  export function captureMessageInTransaction(
    db: Database.TxOrDb,
    input: { info: Message.Info; parts: Message.Part[] },
  ) {
    const marker = input.info.role === "user" ? UserInputProvenance.read(input.info.extra) : undefined
    if (!marker) return { classification: "runtime_internal" as const, messageID: input.info.id }
    if (input.info.copySources !== undefined)
      return { classification: "copied_context" as const, messageID: input.info.id }
    const session = db.select().from(SessionTable).where(eq(SessionTable.id, input.info.sessionID)).get()
    if (!session) throw new Error(`Project memory Session not found: ${input.info.sessionID}`)
    const literal = marker.literalText
    const resolvedOwner = owner(db, { sessionID: session.id, text: literal })
    return insert(
      db,
      Entry.parse({
        version: SEMANTIC_VERSION,
        occurrenceKind: "message",
        occurrenceID: input.info.id,
        projectID: session.project_id,
        sessionID: session.id,
        ...(resolvedOwner.ownerKind === "task" ? { taskID: resolvedOwner.ownerID } : {}),
        ...resolvedOwner,
        surface: marker.surface,
        timeCreated: input.info.time.created,
        text: sanitizeText(literal),
        attachments: input.parts
          .filter((part): part is Message.FilePart => part.type === "file")
          .map((part, index) => safeAttachment(part, index, session.project_id)),
        context: previousContext(
          db,
          session.id,
          {
            messageID: input.info.id,
            timeCreated: input.info.time.created,
          },
          session.project_id,
        ),
      }),
    )
  }

  export function captureOccurrenceInTransaction(
    db: Database.TxOrDb,
    input: {
      occurrenceKind: Exclude<Entry["occurrenceKind"], "message">
      occurrenceID: string
      projectID: string
      sessionID?: string
      taskID?: string
      surface: string
      timeCreated: number
      text: string
      structured?: Record<string, z.infer<typeof z.json>>
      attachments?: Array<{ url: string; mime: string; filename?: string; size?: number }>
    },
  ) {
    const resolvedOwner = owner(db, { sessionID: input.sessionID, taskID: input.taskID, text: input.text })
    return insert(
      db,
      Entry.parse({
        version: SEMANTIC_VERSION,
        ...input,
        ...resolvedOwner,
        text: sanitizeText(input.text),
        ...(input.structured ? { structured: sanitizeJSON(z.json().parse(input.structured)) } : {}),
        attachments: (input.attachments ?? []).map((item, index) => safeAttachment(item, index, input.projectID)),
        context: input.sessionID ? previousContext(db, input.sessionID, undefined, input.projectID) : [],
      }),
    )
  }

  function promptDocument(envelope: DocumentEnvelope) {
    return {
      content: envelope.markdown,
      revision: envelope.revision,
      tokenCount: envelope.tokenCount,
      notice: envelope.notice,
    }
  }

  /** A new prefix needs only the committed document and its current notice. */
  export function readForPrompt(projectID: string) {
    return withDocument(projectID, (_, envelope) => promptDocument(envelope))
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
          chunk: sql<string | null>`min(${MemoryChunkTable.id}) filter (where ${MemoryChunkTable.project_id} = ${MemoryFileTable.project_id})`,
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
      return canonicalDigestSource("project-memory-change", {
        projectID,
        markdown: envelope.markdown.trim(),
        notes,
        ...(rollouts.length > 0 ? { rollouts } : {}),
        ...(globalMarkdown ? { globalMarkdown } : {}),
      }).sha256
    })
  }

  export function readExcerptInTransaction(db: Database.TxOrDb, projectID: string, query: string) {
    const document = storedEnvelope(db, projectID)
    if (!document?.markdown) return
    const match = projectDocumentExcerpt(document.markdown, query)
    if (match) return { scope, filename, revision: document.revision, ...match }
  }

  export function read(projectID: string, input: { unresolvedOffset?: number } = {}) {
    return withDocument(projectID, (db, envelope) => documentView(db, projectID, envelope, input))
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
    const rolloutCount = db
      .select({ count: sql<number>`count(*)` })
      .from(MemoryRolloutSummaryTable)
      .where(SessionRolloutMemory.visibleInProject(projectID))
      .get()?.count ?? 0
    return {
      filename,
      scope,
      ...promptDocument(envelope),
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

  type RolloutSelection = { maxRollouts?: number; maxUnusedDays?: number }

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
  export function readRecovery(projectID: string, input: { occurrenceID: string; offset?: number; limit?: number }) {
    const offset = z
      .number()
      .int()
      .nonnegative()
      .parse(input.offset ?? 0)
    const limit = z
      .number()
      .int()
      .min(1)
      .max(4000)
      .parse(input.limit ?? 4000)
    return Database.transaction((db) => {
      const row = inboxRows(db, projectID, input.occurrenceID).find(
        (row) => row.entry.occurrenceID === input.occurrenceID && row.unresolved,
      )
      if (!row) return { status: "not_found" as const, occurrenceID: input.occurrenceID }
      let end = Math.min(row.content.length, offset + limit)
      // Preserve an explicit start and make progress even for a one-unit request.
      if (end - offset > 1 && splitsSurrogatePair(row.content, end)) end--
      return {
        status: "available" as const,
        occurrenceID: input.occurrenceID,
        ownerResolution: "unresolved" as const,
        offset,
        totalCharacters: row.content.length,
        content: row.content.slice(offset, end),
        nextOffset: end < row.content.length ? end : null,
      }
    })
  }

  export function requestOrganizationInTransaction(db: Database.TxOrDb, input: { projectID: string }) {
    if (pendingRows(db, input.projectID).length === 0) {
      // A synchronous wake cannot decide a configuration-dependent diff.
      // The Organizer compares the active ranking once under its project lock.
      const { projectID } = input
      if (!storedEnvelope(db, projectID)?.consolidatedRollouts.length &&
        !SessionRolloutMemory.hasVisibleInProject(db, projectID)) return false
    }
    Bus.publishOwnedInTransaction(OrganizationRequested, input)
    return true
  }

  export function organizerLeaseInTransaction(db: Database.TxOrDb, projectID: string) {
    const envelope = storedEnvelope(db, projectID)
    if (!envelope?.organizerLease || envelope.status !== "organizing") return
    return currentOrganizerLease(envelope, {
      leaseID: envelope.organizerLease.id,
      expectedRevision: envelope.revision,
    })
  }

  export function setStatusInTransaction(
    db: Database.TxOrDb,
    input: {
      projectID: string
      status: OrganizerStatus
      generation: string
      message?: string
      expectedRevision?: number
      leaseID?: string
      timeUpdated?: number
    },
  ) {
    const envelope = envelopeInTransaction(db, input.projectID)
    if (input.expectedRevision !== undefined && envelope.revision !== input.expectedRevision) return false
    const timeUpdated = input.timeUpdated ?? Date.now()
    if (input.leaseID) {
      if (
        !ownsOrganizerLease(envelope, {
          leaseID: input.leaseID,
          expectedRevision: input.expectedRevision ?? envelope.revision,
          time: timeUpdated,
        })
      )
        return false
    } else if (envelope.organizerLease) {
      return false
    }
    const nextNotice = input.message
      ? {
          status: input.status,
          message: safeMetadata(input.message, "Project MEMORY.MD requires attention"),
          generation: input.generation,
          acknowledged: false,
        }
      : undefined
    const noticeChanged = JSON.stringify(envelope.notice) !== JSON.stringify(nextNotice)
    writeEnvelope(
      db,
      input.projectID,
      DocumentEnvelope.parse({
        ...envelope,
        status: input.status,
        organizerLease: undefined,
        notice: nextNotice,
        timeUpdated,
      }),
    )
    if (nextNotice && noticeChanged) {
      Bus.publishOwnedInTransaction(NoticeChanged, {
        projectID: input.projectID,
        ...nextNotice,
      })
    }
    return true
  }

  export function beginOrganizerAttemptInTransaction(
    db: Database.TxOrDb,
    input: {
      projectID: string
      leaseID: string
      expectedRevision: number
      leaseTtlMs?: number
      timeUpdated?: number
    },
  ) {
    const envelope = envelopeInTransaction(db, input.projectID)
    if (envelope.revision !== input.expectedRevision) return undefined
    const timeUpdated = input.timeUpdated ?? Date.now()
    const current = currentOrganizerLease(envelope, { leaseID: input.leaseID, expectedRevision: envelope.revision })
    if (current) return current
    if (envelope.organizerLease && envelope.organizerLease.expiresAt > timeUpdated) return undefined
    const lease = {
      id: input.leaseID,
      availabilityGeneration: envelope.availabilityGeneration,
      revision: envelope.revision,
      expiresAt: timeUpdated + (input.leaseTtlMs ?? ORGANIZER_LEASE_TTL_MS),
    }
    writeEnvelope(
      db,
      input.projectID,
      DocumentEnvelope.parse({
        ...envelope,
        status: "organizing",
        organizerLease: lease,
        timeUpdated,
      }),
    )
    return lease
  }

  export function releaseOrganizerAttemptInTransaction(
    db: Database.TxOrDb,
    input: { projectID: string; leaseID: string; timeUpdated?: number },
  ) {
    const envelope = envelopeInTransaction(db, input.projectID)
    const timeUpdated = input.timeUpdated ?? Date.now()
    if (
      !currentOrganizerLease(envelope, {
        leaseID: input.leaseID,
        expectedRevision: envelope.revision,
      })
    )
      return false
    // Expiry fences semantic writes. A known failure still ends its exact
    // current attempt, so the persisted document accurately waits for retry.
    writeEnvelope(
      db,
      input.projectID,
      DocumentEnvelope.parse({
        ...envelope,
        organizerLease: undefined,
        status: "retry_wait",
        timeUpdated,
      }),
    )
    return true
  }

  export function invalidateOrganizerAvailabilityInTransaction(
    db: Database.TxOrDb,
    input: { projectID: string; timeUpdated?: number },
  ) {
    const envelope = envelopeInTransaction(db, input.projectID)
    const next = DocumentEnvelope.parse({
      ...envelope,
      availabilityGeneration: envelope.availabilityGeneration + 1,
      organizerLease: undefined,
      status: envelope.organizerLease || envelope.status === "unavailable" ? "retry_wait" : envelope.status,
      timeUpdated: input.timeUpdated ?? Date.now(),
    })
    writeEnvelope(db, input.projectID, next)
    return next.availabilityGeneration
  }

  export function acknowledgeNotice(input: { projectID: string; generation: string }) {
    return Database.immediateTransaction((db) => acknowledgeNoticeInTransaction(db, input))
  }

  export function acknowledgeNoticeInTransaction(
    db: Database.TxOrDb,
    input: { projectID: string; generation: string; timeUpdated?: number },
  ) {
    const envelope = envelopeInTransaction(db, input.projectID)
    if (!envelope.notice || envelope.notice.generation !== input.generation) return false
    if (envelope.notice.acknowledged) return true
    const notice = { ...envelope.notice, acknowledged: true }
    writeEnvelope(
      db,
      input.projectID,
      DocumentEnvelope.parse({ ...envelope, notice, timeUpdated: input.timeUpdated ?? Date.now() }),
    )
    Bus.publishOwnedInTransaction(NoticeChanged, { projectID: input.projectID, ...notice })
    return true
  }

  export function markUnavailableAndTrimInTransaction(
    db: Database.TxOrDb,
    input: {
      projectID: string
      leaseID: string
      generation: string
      expectedRevision: number
      expectedOccurrenceIDs: string[]
      pendingAvailabilityLimit: number
      allowTrim: boolean
      message: string
      timeUpdated?: number
    },
  ) {
    const envelope = envelopeInTransaction(db, input.projectID)
    const pending = pendingRows(db, input.projectID)
    const pendingIDs = pending.map((item) => item.entry.occurrenceID)
    const timeUpdated = input.timeUpdated ?? Date.now()
    if (
      envelope.revision !== input.expectedRevision ||
      !ownsOrganizerLease(envelope, {
        leaseID: input.leaseID,
        expectedRevision: input.expectedRevision,
        time: timeUpdated,
      }) ||
      pendingIDs.join("\0") !== input.expectedOccurrenceIDs.join("\0")
    ) {
      return { applied: false as const, droppedOccurrenceIDs: [] as string[] }
    }
    // One unavailable generation proves only the current FIFO head's owner and
    // configuration. Never use that proof to discard a later owner's evidence.
    const excess = input.allowTrim && pending.length > input.pendingAvailabilityLimit ? 1 : 0
    const dropped = pending.slice(0, excess)
    const droppedOccurrenceIDs = dropped.map((item) => item.entry.occurrenceID)
    const message =
      excess > 0
        ? `${input.message} ${excess} oldest pending input(s) were removed by the unavailable-only FIFO limit.`
        : input.message
    writeEnvelope(
      db,
      input.projectID,
      DocumentEnvelope.parse({
        ...envelope,
        status: "unavailable",
        organizerLease: undefined,
        droppedPendingCount: envelope.droppedPendingCount + excess,
        notice: {
          status: "unavailable",
          message: safeMetadata(message, "Project MEMORY.MD Organizer is unavailable"),
          generation: input.generation,
          acknowledged: false,
        },
        timeUpdated,
      }),
    )
    Bus.publishOwnedInTransaction(NoticeChanged, {
      projectID: input.projectID,
      status: "unavailable",
      message: safeMetadata(message, "Project MEMORY.MD Organizer is unavailable"),
      generation: input.generation,
      acknowledged: false,
    })
    if (dropped.length > 0) {
      const ids = dropped.map((item) => item.fileID)
      db.delete(MemoryChunkTable)
        .where(and(eq(MemoryChunkTable.project_id, input.projectID), inArray(MemoryChunkTable.file_id, ids)))
        .run()
      db.delete(MemoryFileTable)
        .where(and(eq(MemoryFileTable.project_id, input.projectID), inArray(MemoryFileTable.id, ids)))
        .run()
    }
    return { applied: true as const, droppedOccurrenceIDs }
  }

  export function commitOrganizationInTransaction(
    db: Database.TxOrDb,
    input: {
      projectID: string
      leaseID: string
      baseRevision: number
      coveredOccurrenceIDs: string[]
      /** A null decision retains the committed document, including its initial empty state. */
      markdown: string | null
      rollouts?: { refs: ConsolidatedRolloutRef[]; selection: RolloutSelection }
      allowEmptyMarkdown?: boolean
      documentTokenLimit?: number
      timeUpdated?: number
    },
  ) {
    const envelope = envelopeInTransaction(db, input.projectID)
    const trimmedInput = input.markdown === null ? null : input.markdown.trim()
    const normalizedMarkdown =
      trimmedInput === null ? envelope.markdown : trimmedInput.length > 0 ? `${trimmedInput}\n` : ""
    const replayedCoverage =
      input.coveredOccurrenceIDs.length > 0 &&
      input.coveredOccurrenceIDs.every(
        (id, index) =>
          envelope.recentCoveredOccurrenceIDs[
            envelope.recentCoveredOccurrenceIDs.length - input.coveredOccurrenceIDs.length + index
          ] === id,
      )
    if (envelope.revision === input.baseRevision + 1 && replayedCoverage && envelope.markdown === normalizedMarkdown) {
      return {
        status: envelope.status,
        revision: envelope.revision,
        tokenCount: envelope.tokenCount,
        coveredOccurrenceIDs: input.coveredOccurrenceIDs,
      }
    }
    if (
      !ownsOrganizerLease(envelope, {
        leaseID: input.leaseID,
        expectedRevision: input.baseRevision,
        time: input.timeUpdated ?? Date.now(),
      })
    ) {
      throw new ProjectMemoryInvariantError({
        message: `Project MEMORY.MD organization lease is stale for revision ${input.baseRevision}`,
        occurrenceID: input.coveredOccurrenceIDs[0] ?? "<empty-prefix>",
        fileID: documentFileID(input.projectID),
      })
    }
    const pending = pendingRows(db, input.projectID)
    const expected = pending.slice(0, input.coveredOccurrenceIDs.length)
    const expectedIDs = expected.map((item) => item.entry.occurrenceID)
    if (envelope.revision !== input.baseRevision || expectedIDs.join("\0") !== input.coveredOccurrenceIDs.join("\0")) {
      throw new ProjectMemoryInvariantError({
        message: `Project MEMORY.MD organization candidate is stale for revision ${input.baseRevision}`,
        occurrenceID: input.coveredOccurrenceIDs[0] ?? "<empty-prefix>",
        fileID: documentFileID(input.projectID),
      })
    }
    if (expected.length === 0 && !input.rollouts) {
      throw new ProjectMemoryInvariantError({
        message: "Project MEMORY.MD organization must cover a nonempty pending prefix",
        occurrenceID: "<empty-prefix>",
        fileID: documentFileID(input.projectID),
      })
    }
    // The document lease protects the writer, not the handoffs used by
    // the model. Retire stale evidence before consuming any pending input.
    let addedDuringRun = false
    if (input.rollouts) {
      const projectID = input.projectID
      const current = SessionRolloutMemory.selectForConsolidationInTransaction(db, { ...input.rollouts.selection, projectID })
      const drift = computeRolloutDiff(input.rollouts.refs, current)
      const baseline = new Set(envelope.consolidatedRollouts.map(ref => ref.sessionID))
      if (drift.removed.length || drift.updated.length || drift.added.some(item => baseline.has(item.sessionID))) {
        const retry = pending.length > 0 || computeRolloutDiff(envelope.consolidatedRollouts, current).hasChanges
        const status = retry ? "retry_wait" : "idle"
        writeEnvelope(db, projectID, {
          ...envelope, status, organizerLease: undefined, timeUpdated: input.timeUpdated ?? Date.now(),
        })
        if (retry) Bus.publishOwnedInTransaction(OrganizationRequested, { projectID })
        return { status, revision: envelope.revision, tokenCount: envelope.tokenCount, coveredOccurrenceIDs: [] } as const
      }
      addedDuringRun = drift.added.length > 0
    }
    const markdown = normalizedMarkdown
    const tokenCount = markdown ? Token.estimate(markdown) : 0
    const limit = input.documentTokenLimit ?? DEFAULT_DOCUMENT_TOKEN_LIMIT
    const emptyForbidden = input.markdown !== null && !markdown.trim() && !input.allowEmptyMarkdown
    if (emptyForbidden || tokenCount > limit || sanitizeText(markdown) !== markdown) {
      throw new ProjectMemoryInvariantError({
        message: `Project MEMORY.MD candidate failed structural or safety validation`,
        occurrenceID: input.coveredOccurrenceIDs[0] ?? "<rollout-consolidation>",
        fileID: documentFileID(input.projectID),
      })
    }
    const timeUpdated = input.timeUpdated ?? Date.now()
    const next = DocumentEnvelope.parse({
      ...envelope,
      revision: envelope.revision + 1,
      markdown,
      tokenCount,
      status: "idle",
      organizerLease: undefined,
      recentCoveredOccurrenceIDs: [...envelope.recentCoveredOccurrenceIDs, ...input.coveredOccurrenceIDs].slice(
        -RECENT_COVERAGE_LIMIT,
      ),
      consolidatedRollouts: input.rollouts?.refs ?? envelope.consolidatedRollouts,
      notice: undefined,
      timeUpdated,
    })
    writeEnvelope(db, input.projectID, next)
    if (envelope.notice) {
      Bus.publishOwnedInTransaction(NoticeChanged, {
        projectID: input.projectID,
        ...envelope.notice,
        acknowledged: true,
      })
    }
    const coveredFileIDs = expected.map((item) => item.fileID)
    if (coveredFileIDs.length > 0) {
      db.delete(MemoryChunkTable)
        .where(and(eq(MemoryChunkTable.project_id, input.projectID), inArray(MemoryChunkTable.file_id, coveredFileIDs)))
        .run()
      db.delete(MemoryFileTable)
        .where(and(eq(MemoryFileTable.project_id, input.projectID), inArray(MemoryFileTable.id, coveredFileIDs)))
        .run()
    }
    // Startup and coalesced requests can represent more than one model window.
    // Commit the next wake with the consumed prefix, including for unchanged documents
    // or when rollout diff consolidation was deferred behind a full user-input window.
    if (expected.length < pending.length || addedDuringRun) {
      Bus.publishOwnedInTransaction(OrganizationRequested, { projectID: input.projectID })
    } else if (!input.rollouts) {
      requestOrganizationInTransaction(db, { projectID: input.projectID })
    }
    return { status: next.status, revision: next.revision, tokenCount, coveredOccurrenceIDs: input.coveredOccurrenceIDs }
  }
}
