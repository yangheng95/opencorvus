import type { ExportSessionResponse } from "@opencorvus-ai/sdk"
import { isConversationSourcePart } from "../utils/conversation-source"
import { apiJson, mergeAbortSignals, type ApiAuthority } from "./api"
import { DEFAULT_REQUEST_TIMEOUT_MILLISECONDS } from "./host-transport"
import { directoryScopedPath } from "./task-path"
import { CONVERSATION_HISTORY_PAGE_LIMIT, conversationHistoryPath, olderCursor, type ConversationCursor } from "./conversation-history-path"

type SnapshotRequest = { authority: ApiAuthority; signal: AbortSignal }
export type ConversationSearchTarget = { kind: "session" | "task"; id: string; directory: string }

function loadSnapshot<T>(path: string, request: SnapshotRequest): Promise<T> {
  const deadline = AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MILLISECONDS)
  return apiJson<T>(path, { authority: request.authority, signal: mergeAbortSignals(request.signal, deadline) })
}

export function loadConversationSessionExport(sessionID: string, directory: string, request: SnapshotRequest) {
  const path = directoryScopedPath(`export/session/${encodeURIComponent(sessionID)}`, directory, "loadConversationSessionExport")
  return loadSnapshot<ExportSessionResponse>(path, request)
}

export async function loadConversationSearchSnapshot(
  target: ConversationSearchTarget,
  request: SnapshotRequest,
  cursor?: ConversationCursor,
): Promise<ConversationSearchSnapshot> {
  const path = conversationHistoryPath(target, {
    directory: target.directory,
    limit: CONVERSATION_HISTORY_PAGE_LIMIT,
    scope: target.kind === "session" ? "session" : undefined,
    ...(cursor ?? { before: undefined }),
  })
  const page = record(await loadSnapshot<unknown>(path, request), "history page")
  return {
    messages: target.kind === "session" ? readSnapshotMessages(page.transcript, target.id) : readTaskConversationSnapshot(page.transcript).messages,
    older: olderCursor(page.history),
  }
}

export class ConversationExportError extends Error {
  constructor(readonly code: "INVALID_CONVERSATION_EXPORT" | "CONVERSATION_EXPORT_IDENTITY_MISMATCH", readonly field: string) {
    super(`Conversation export ${code}: ${field}`)
    this.name = "ConversationExportError"
  }
}

function invalid(field: string): never {
  throw new ConversationExportError("INVALID_CONVERSATION_EXPORT", field)
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(field)
  return value as Record<string, unknown>
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) return invalid(field)
  return value
}

function timestamp(value: unknown, field: string): number {
  if (typeof value !== "number" || value <= 0 || !Number.isFinite(new Date(value).getTime())) return invalid(field)
  return value
}

function readFilePart(part: Record<string, unknown>, field: string): void {
  if (part.type !== "file") return invalid(`${field}.type`)
  text(part.url, `${field}.url`)
  text(part.mime, `${field}.mime`)
  if (part.filename !== undefined && typeof part.filename !== "string") return invalid(`${field}.filename`)
}

export function readConversationSnapshot(exported: unknown, expectedSessionID: string) {
  const snapshot = record(exported, "export")
  const session = record(snapshot.session, "session")
  const sessionID = text(session.id, "session.id")
  if (sessionID !== expectedSessionID) throw new ConversationExportError("CONVERSATION_EXPORT_IDENTITY_MISMATCH", "session.id")
  if (typeof session.title !== "string") return invalid("session.title")
  const time = record(session.time, "session.time")
  const created = timestamp(time.created, "session.time.created")
  const updated = timestamp(time.updated, "session.time.updated")
  const messages = readSnapshotMessages(snapshot.messages, sessionID)
  return { session, sessionID, title: session.title as string, created, updated, messages }
}

export function readTaskConversationSnapshot(transcript: unknown) {
  return { messages: readSnapshotMessages(transcript, null) }
}

export type ConversationSearchSnapshot = Pick<ReturnType<typeof readConversationSnapshot>, "messages"> & { older?: ConversationCursor }

function readSnapshotMessages(value: unknown, sessionID: string | null) {
  if (!Array.isArray(value)) return invalid("messages")
  const ids = new Set<string>()
  return value.map((value, index) => {
    const field = `messages[${index}]`
    const original = record(value, field)
    const info = record(original.info, `${field}.info`)
    const id = text(info.id, `${field}.info.id`)
    if (ids.has(id)) return invalid(`${field}.info.id`)
    ids.add(id)
    if (sessionID !== null && info.sessionID !== sessionID) throw new ConversationExportError("CONVERSATION_EXPORT_IDENTITY_MISMATCH", `${field}.info.sessionID`)
    text(info.sessionID, `${field}.info.sessionID`)
    const role = info.role
    if (role !== "user" && role !== "assistant") return invalid(`${field}.info.role`)
    const author = text(info.author, `${field}.info.author`)
    const created = timestamp(record(info.time, `${field}.info.time`).created, `${field}.info.time.created`)
    if (!Array.isArray(original.parts)) return invalid(`${field}.parts`)
    const parts = original.parts.map((value, partIndex) => {
      const part = record(value, `${field}.parts[${partIndex}]`)
      text(part.type, `${field}.parts[${partIndex}].type`)
      if (part.type === "text" && typeof part.text !== "string") return invalid(`${field}.parts[${partIndex}].text`)
      if (part.type === "file") readFilePart(part, `${field}.parts[${partIndex}]`)
      if (part.type === "tool" && part.state && typeof part.state === "object" && !Array.isArray(part.state)) {
        const state = part.state as Record<string, unknown>
        if (state.status === "completed" && state.attachments !== undefined) {
          const attachmentsField = `${field}.parts[${partIndex}].state.attachments`
          if (!Array.isArray(state.attachments)) return invalid(attachmentsField)
          state.attachments.forEach((attachment, index) => {
            const attachmentField = `${attachmentsField}[${index}]`
            readFilePart(record(attachment, attachmentField), attachmentField)
          })
        }
      }
      if (isConversationSourcePart(part)) {
        const sourceField = `${field}.parts[${partIndex}]`
        text(part.sourceId, `${sourceField}.sourceId`)
        if (part.type === "source-url") text(part.url, `${sourceField}.url`)
        if (part.type === "source-file") text(part.path, `${sourceField}.path`)
        for (const key of ["title", "filename", "snippet", "author", "provider", "publishedAt", "mediaType"]) {
          if (part[key] !== undefined && typeof part[key] !== "string") return invalid(`${sourceField}.${key}`)
        }
        if (part.range !== undefined) {
          const range = record(part.range, `${sourceField}.range`)
          for (const key of ["startLine", "endLine", ...(range.startColumn === undefined ? [] : ["startColumn"])]) {
            if (!Number.isSafeInteger(range[key]) || Number(range[key]) < 1) return invalid(`${sourceField}.range.${key}`)
          }
          if (Number(range.endLine) < Number(range.startLine)) return invalid(`${sourceField}.range.endLine`)
          if (range.startColumn !== undefined && range.startLine !== range.endLine) return invalid(`${sourceField}.range.startColumn`)
        }
      }
      return part
    })
    return { original, info, id, role, author, created, parts }
  })
}
