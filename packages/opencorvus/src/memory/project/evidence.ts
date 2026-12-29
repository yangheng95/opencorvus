import { AttachmentStore } from "@/storage/attachment-store"
import { Attachment, safeMetadata, Snapshot, sanitizeText, Entry, insertEntry } from "../project-memory-entry"
import { Message } from "@/session/message"
import { CompactionHandoff } from "@/session/compaction-handoff"
import z from "zod"
import { MessageTable, PartTable, SessionTable } from "@/session/session.sql"
import { Database, and, eq, sql, desc, asc } from "@/storage/db"
import { UserInputProvenance } from "../user-input-provenance"
import { EngineTaskTable } from "@/engine/engine.sql"
import { deriveTitle } from "@/title/derive"
import { Bus } from "@/bus"
import { OrganizationRequested } from "./contracts"

export function safeAttachment(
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

function persistedInfo(row: typeof MessageTable.$inferSelect) {
  return Message.Info.parse({ ...row.data, id: row.id, sessionID: row.session_id })
}

function persistedMessage(info: Message.Info, parts: Array<typeof PartTable.$inferSelect>) {
  const parsedParts = parts.map((part) =>
    Message.Part.parse({
      ...part.data,
      id: part.id,
      messageID: part.message_id,
      sessionID: info.sessionID,
    }),
  )
  return { info, parts: parsedParts }
}

export function previousContext(
  db: Database.TxOrDb,
  sessionID: string,
  before?: { messageID: string; timeCreated: number },
  projectID?: string,
) {
  const rows: Message.Info[] = []
  let cursor = before
  while (rows.length < 2) {
    const page = db.select().from(MessageTable).where(and(
      eq(MessageTable.session_id, sessionID),
      cursor && sql`(${MessageTable.time_created}, ${MessageTable.id}) < (${cursor.timeCreated}, ${cursor.messageID})`,
    )).orderBy(desc(MessageTable.time_created), desc(MessageTable.id)).limit(2).all()
    for (const row of page) {
      const info = persistedInfo(row)
      if (info.role === "assistant" && CompactionHandoff.isRejectedAttemptMessage(info)) continue
      rows.push(info)
      if (rows.length === 2) break
    }
    if (page.length < 2) break
    const last = page.at(-1)!
    cursor = { timeCreated: last.time_created, messageID: last.id }
  }
  rows.reverse()
  const read = (info: Message.Info) => {
    const parts = db
      .select()
      .from(PartTable)
      .where(eq(PartTable.message_id, info.id))
      .orderBy(asc(PartTable.time_created), asc(PartTable.id))
      .all()
    return persistedMessage(info, parts)
  }
  const messages = rows.map(read)
  const context = messages.map(({ info, parts }) => snapshot(info, parts, projectID))
  const [first, last] = messages
  if (first?.info.role !== "assistant" || last?.info.role !== "assistant" || first.info.parentID !== last.info.parentID)
    return context

  // A tool loop can occupy both slots with steps from a single request.
  // A step with no projected text or files can give its slot to that request.
  const empty = context.findIndex((item) => !item.text.trim() && item.attachments.length === 0)
  if (empty === -1) return context
  const parent = db
    .select()
    .from(MessageTable)
    .where(and(eq(MessageTable.id, first.info.parentID), eq(MessageTable.session_id, sessionID)))
    .get()
  if (!parent || parent.data.role !== "user" || parent.time_created > first.info.time.created) return context
  const request = read(persistedInfo(parent))
  if (request.info.role !== "user" || !UserInputProvenance.read(request.info.extra)) return context
  return [snapshot(request.info, request.parts, projectID), context[empty === 0 ? 1 : 0]!]
}

export function owner(db: Database.TxOrDb, input: { sessionID?: string; taskID?: string; text: string }) {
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

export function insert(db: Database.TxOrDb, entry: Entry) {
  const { created, ...result } = insertEntry(db, entry)
  if (created) Bus.publishOwnedInTransaction(OrganizationRequested, { projectID: entry.projectID })
  return result
}
