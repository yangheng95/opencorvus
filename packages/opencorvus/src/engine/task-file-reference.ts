import { AttachmentStore } from "@/storage/attachment-store"
import { Database } from "@/storage/db"
import { requireTaskInCurrentProject } from "./task-project-read"
import { writeTaskUpdateInTransaction } from "./state"

export type TaskFileRef = AttachmentStore.Reference
export type TaskInputFileRef = TaskFileRef & { intent: "task_input"; source: "user-upload" }

/** Verify the original while preserving the name supplied for this use of the file. */
export async function verifyTaskFileRef(projectID: string, file: TaskFileRef): Promise<TaskFileRef> {
  const reference = await AttachmentStore.requireReference({ projectID, url: file.url, mime: file.mime })
  if (file.sha !== reference.sha || file.size !== reference.size) {
    throw new Error(`Task attachment identity does not match canonical metadata: ${file.url}`)
  }
  return {
    ...reference,
    ...(file.filename ? { filename: file.filename } : {}),
    ...(file.intent ? { intent: file.intent } : {}),
    ...(file.source ? { source: file.source } : {}),
  }
}

/** The upload owner has already verified these bytes. Merge under the same writer as the operator Message. */
export function appendTaskAttachmentsInTransaction(
  db: Database.TxOrDb,
  taskID: string,
  files: readonly TaskInputFileRef[],
) {
  Database.requireActiveTransaction("appendTaskAttachmentsInTransaction")
  const task = requireTaskInCurrentProject(taskID)
  const current = task.attachments ?? []
  const seen = new Set(current.map((item) => item.url))
  const additions: TaskInputFileRef[] = []
  for (const file of files) {
    if (file.intent !== "task_input" || file.source !== "user-upload") {
      throw new Error("appendTaskAttachment accepts only neutral task_input/user-upload references")
    }
    if (AttachmentStore.nameFromUrl(file.url)?.projectID !== task.project_id) {
      throw new Error(`Attachment ${file.url} does not belong to Task ${taskID}`)
    }
    if (seen.has(file.url)) continue
    seen.add(file.url)
    additions.push(file)
  }
  if (!additions.length) return current
  const attachments = [...current, ...additions]
  writeTaskUpdateInTransaction({ db, taskID, values: { attachments } })
  return attachments
}

export async function appendTaskAttachment(taskID: string, attachment: TaskInputFileRef) {
  const task = requireTaskInCurrentProject(taskID)
  const file = await verifyTaskFileRef(task.project_id, attachment)
  return Database.immediateTransaction((db) => appendTaskAttachmentsInTransaction(db, taskID, [
    { ...file, intent: attachment.intent, source: attachment.source },
  ]))
}

async function mergeSystemArtifact(taskID: string, artifact: TaskFileRef, replaceIntent?: string) {
  const task = requireTaskInCurrentProject(taskID)
  const file = await verifyTaskFileRef(task.project_id, artifact)
  return Database.immediateTransaction((db) => {
    const current = requireTaskInCurrentProject(taskID)
    const previous = current.system_artifacts
    if (replaceIntent === undefined && previous.some((item) => item.url === file.url)) return previous
    const retained = replaceIntent === undefined ? previous : previous.filter((item) => item.intent !== replaceIntent)
    const next = [...retained, file]
    writeTaskUpdateInTransaction({ db, taskID, values: { system_artifacts: next } })
    return next
  })
}

export async function appendTaskSystemArtifact(taskID: string, artifact: TaskFileRef) {
  return mergeSystemArtifact(taskID, artifact)
}

export async function replaceTaskSystemArtifactByIntent(taskID: string, intent: string, artifact: TaskFileRef) {
  if (artifact.intent !== intent) {
    throw new Error(
      `replaceTaskSystemArtifactByIntent: intent mismatch — slot=${intent} artifact.intent=${artifact.intent}`,
    )
  }
  return mergeSystemArtifact(taskID, artifact, intent)
}
