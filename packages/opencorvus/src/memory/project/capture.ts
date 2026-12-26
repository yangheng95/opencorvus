import { ProjectInstanceContext } from "@/project/instance-context"
import { stateSource } from "@/config/project"
import { memoryPolicy } from "../policy"
import { UserInputProvenance } from "../user-input-provenance"
import { Database, eq } from "@/storage/db"
import { Message } from "@/session/message"
import { SessionTable } from "@/session/session.sql"
import { owner, insert, safeAttachment, previousContext } from "./evidence"
import { Entry, sanitizeText, sanitizeJSON } from "../project-memory-entry"
import { SEMANTIC_VERSION } from "./contracts"
import z from "zod"

function captureEnabled(projectID: string) {
  const scope = ProjectInstanceContext.tryUse()
  if (!scope || scope.project.id !== projectID) return false
  return memoryPolicy(stateSource.peekResolved(scope.directory)?.config.experimental?.memory).enabled
}

export const userInputExtra = UserInputProvenance.create

export function captureMessageInTransaction(db: Database.TxOrDb, input: { info: Message.Info; parts: Message.Part[] }) {
  const marker = input.info.role === "user" ? UserInputProvenance.read(input.info.extra) : undefined
  if (!marker) return { classification: "runtime_internal" as const, messageID: input.info.id }
  if (input.info.copySources !== undefined)
    return { classification: "copied_context" as const, messageID: input.info.id }
  const session = db.select().from(SessionTable).where(eq(SessionTable.id, input.info.sessionID)).get()
  if (!session) throw new Error(`Project memory Session not found: ${input.info.sessionID}`)
  if (!captureEnabled(session.project_id)) return { classification: "disabled" as const, messageID: input.info.id }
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
  if (!captureEnabled(input.projectID)) return { classification: "disabled" as const, occurrenceID: input.occurrenceID }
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
