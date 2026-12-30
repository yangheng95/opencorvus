/**
 * QuickNote 服务层
 * 提供笔记创建、项目内列表/查询/编辑/删除及按项目清理操作
 */

import { and, asc, Database, eq, isNull, NotFoundError } from "@/storage/db"
import { NamedError } from "@opencorvus-ai/util/error"
import { unicodeSimpleCaseFold } from "@opencorvus-ai/util/unicode-search"
import z from "zod"
import { Identifier } from "@/id/id"
import { ProjectInstanceContext } from "@/project/instance-context"
import { ProjectTable } from "@/project/project.sql"
import { QuickNoteTable } from "./quicknote.sql"
import { extractTitle, QuickNoteContent, MAX_CONTENT_LENGTH } from "./text-processor"

export const QuickNoteRevisionConflictError = NamedError.create(
  "QuickNoteRevisionConflictError",
  z.object({
    noteID: z.string(),
    expectedRevision: z.number().int().positive(),
    currentRevision: z.number().int().positive(),
    message: z.string(),
  }),
)

export interface CreateNoteResult {
  note_id: string
  summary: string
  revision: number
}

export interface QuickNoteItem {
  id: string
  project_id: string | null
  content: string
  summary: string
  status: string
  revision: number
  time_created: number
  time_updated: number
}

function resolveProjectScope(projectID?: string): string | null {
  return projectID !== undefined ? projectID : (ProjectInstanceContext.tryUse()?.project.id ?? null)
}

function scopeCondition(projectID: string | null) {
  return projectID === null ? isNull(QuickNoteTable.project_id) : eq(QuickNoteTable.project_id, projectID)
}

function toQuickNoteItem(row: typeof QuickNoteTable.$inferSelect): QuickNoteItem {
  return {
    id: row.id,
    project_id: row.project_id,
    content: row.content,
    summary: row.summary,
    status: row.status,
    revision: row.revision,
    time_created: row.time_created,
    time_updated: row.time_updated,
  }
}

export function createNote(input: { content: string; projectID?: string }): CreateNoteResult {
  const { content } = input
  if (!content.trim()) {
    throw new Error("内容不能为空白字符")
  }
  if (!QuickNoteContent.safeParse(content).success) {
    throw new Error(`内容长度不能超过 ${MAX_CONTENT_LENGTH} 字符`)
  }

  const noteId = Identifier.ascending("note")
  const summary = extractTitle(content)
  const now = Date.now()
  const projectID = resolveProjectScope(input.projectID)

  Database.immediateTransaction((db) => {
    if (projectID !== null) {
      const owner = db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, projectID)).get()
      if (!owner) {
        throw new NotFoundError({ message: `Project not found: ${projectID}` })
      }
    }
    db.insert(QuickNoteTable)
      .values({
        id: noteId,
        project_id: projectID,
        content,
        summary,
        tags: "[]",
        status: "draft",
        revision: 1,
        time_created: now,
        time_updated: now,
      })
      .run()
  })

  return { note_id: noteId, summary, revision: 1 }
}

function canonicalQuickNoteSearchKey(value: string): string {
  return unicodeSimpleCaseFold(value.normalize("NFC"))
}

export function listNotes(input?: { projectID?: string; query?: string }): QuickNoteItem[] {
  const projectID = resolveProjectScope(input?.projectID)
  const query = canonicalQuickNoteSearchKey(input?.query?.trim() ?? "")
  const items = Database.use((db) =>
    db
      .select()
      .from(QuickNoteTable)
      .where(scopeCondition(projectID))
      .orderBy(asc(QuickNoteTable.time_created), asc(QuickNoteTable.id))
      .all()
      .map(toQuickNoteItem),
  )
  if (!query) return items
  return items.filter(
    (item) => canonicalQuickNoteSearchKey(item.content).includes(query) || canonicalQuickNoteSearchKey(item.summary).includes(query),
  )
}

export function getNote(input: { noteID: string; projectID?: string }): QuickNoteItem {
  const projectID = resolveProjectScope(input.projectID)
  const row = Database.use((db) =>
    db
      .select()
      .from(QuickNoteTable)
      .where(and(eq(QuickNoteTable.id, input.noteID), scopeCondition(projectID)))
      .get(),
  )
  if (!row) {
    throw new NotFoundError({ message: `QuickNote not found: ${input.noteID}` })
  }
  return toQuickNoteItem(row)
}

export function updateNote(input: {
  noteID: string
  content: string
  expectedRevision?: number
  projectID?: string
}): QuickNoteItem {
  const { content, expectedRevision } = input
  if (!content.trim()) {
    throw new Error("内容不能为空白字符")
  }
  if (!QuickNoteContent.safeParse(content).success) {
    throw new Error(`内容长度不能超过 ${MAX_CONTENT_LENGTH} 字符`)
  }
  const projectID = resolveProjectScope(input.projectID)
  const summary = extractTitle(content)
  const now = Date.now()
  return Database.immediateTransaction((db) => {
    const existing = db
      .select()
      .from(QuickNoteTable)
      .where(and(eq(QuickNoteTable.id, input.noteID), scopeCondition(projectID)))
      .get()
    if (!existing) {
      throw new NotFoundError({ message: `QuickNote not found: ${input.noteID}` })
    }
    if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
      throw new QuickNoteRevisionConflictError({
        noteID: input.noteID,
        expectedRevision,
        currentRevision: existing.revision,
        message: `QuickNote ${input.noteID} revision mismatch: expected ${expectedRevision}, current ${existing.revision}`,
      })
    }
    const nextRevision = existing.revision + 1
    const updatedAt = Math.max(now, existing.time_updated)
    db.update(QuickNoteTable)
      .set({ content, summary, revision: nextRevision, time_updated: updatedAt })
      .where(
        and(
          eq(QuickNoteTable.id, input.noteID),
          scopeCondition(projectID),
          eq(QuickNoteTable.revision, existing.revision),
        ),
      )
      .run()
    return toQuickNoteItem({
      ...existing,
      content,
      summary,
      revision: nextRevision,
      time_updated: updatedAt,
    })
  })
}

export function deleteNote(input: {
  noteID: string
  expectedRevision?: number
  projectID?: string
}): { note_id: string; deleted: true } {
  const projectID = resolveProjectScope(input.projectID)
  return Database.immediateTransaction((db) => {
    const existing = db
      .select({ id: QuickNoteTable.id, revision: QuickNoteTable.revision })
      .from(QuickNoteTable)
      .where(and(eq(QuickNoteTable.id, input.noteID), scopeCondition(projectID)))
      .get()
    if (!existing) {
      throw new NotFoundError({ message: `QuickNote not found: ${input.noteID}` })
    }
    if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
      throw new QuickNoteRevisionConflictError({
        noteID: input.noteID,
        expectedRevision: input.expectedRevision,
        currentRevision: existing.revision,
        message: `QuickNote ${input.noteID} revision mismatch: expected ${input.expectedRevision}, current ${existing.revision}`,
      })
    }
    db.delete(QuickNoteTable)
      .where(
        and(
          eq(QuickNoteTable.id, input.noteID),
          scopeCondition(projectID),
          eq(QuickNoteTable.revision, existing.revision),
        ),
      )
      .run()
    return { note_id: input.noteID, deleted: true as const }
  })
}

export function deleteProjectNotes(input: { projectID: string }, db?: Database.TxOrDb): void {
  const write = (target: Database.TxOrDb) =>
    target.delete(QuickNoteTable).where(eq(QuickNoteTable.project_id, input.projectID)).run()
  if (db) {
    write(db)
    return
  }
  Database.use(write)
}
