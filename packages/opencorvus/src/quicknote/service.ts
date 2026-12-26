/**
 * QuickNote 服务层
 * 提供笔记创建和按项目清理操作
 */

import { Database, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { ProjectInstanceContext } from "@/project/instance-context"
import { QuickNoteTable } from "./quicknote.sql"
import { extractTitle, QuickNoteContent, MAX_CONTENT_LENGTH } from "./text-processor"

interface CreateNoteResult {
  note_id: string
  summary: string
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
  const projectID = input.projectID ?? ProjectInstanceContext.tryUse()?.project.id ?? null

  Database.use((db) => {
    db.insert(QuickNoteTable)
      .values({
        id: noteId,
        project_id: projectID,
        content,
        summary,
        tags: "[]",
        status: "draft",
        time_created: now,
        time_updated: now,
      })
      .run()
  })

  return { note_id: noteId, summary }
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
