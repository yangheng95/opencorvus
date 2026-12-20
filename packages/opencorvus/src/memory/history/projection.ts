import { Database, sql, eq, and, inArray, asc } from "@/storage/db"
import {
  type MessageDataLike,
  type PartDataLike,
  MAX_METADATA_PREVIEW_CHARS,
  type Observation,
  type AttachmentSource,
  type AttachmentScope,
  type ContextMessage,
  type AttachmentRef,
  PART_SEPARATOR,
} from "./contracts"
import {
  type PartData,
  SessionTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable,
  MessageTable,
  PartTable,
} from "@/session/session.sql"
import { isOriginalUserMessage, isUserTextPart } from "@opencorvus-ai/util/conversation-history"
import { sanitizeConversationSearchText, sanitizeMemoryText } from "../sanitize-text"
import { memoryIndexTextV1 } from "../search-text"
import path from "node:path"
import { truncateUtf16Safe } from "./budget"
import {
  attachmentNameFromUrl,
  conversationAttachmentWriteChange,
  recordedAttachmentEndpoint,
} from "@opencorvus-ai/transport-protocol"
import { attachmentLocator, recordedReadBindings } from "@/session/attachment-index"
import { VISIBLE_PART_TYPE } from "@/session/part-types"
import { inspectedImageRead } from "@/util/image-region"
import { recordedAttachmentWrites } from "@/session/tool-attachment-facts"
import { readInputPaths } from "@/session/tool-input-norm"

/**
 * Synchronize one persisted Part row into the derived `conversation_user_fts`
 * index keyed by `part.rowid` inside the canonical Session write transaction.
 */
export function syncPartInTransaction(
  db: Database.TxOrDb,
  input: {
    partID: string
    messageID: string
    sessionID: string
    messageData: MessageDataLike
    partData: PartData | PartDataLike
    isNewPart?: boolean
  },
): void {
  if (input.messageData.role !== "user") return
  const partRow = db.all<{ rowid: number }>(sql`SELECT rowid FROM part WHERE id = ${input.partID} LIMIT 1`)[0]
  if (!partRow) return
  if (!input.isNewPart) {
    db.run(sql`DELETE FROM conversation_user_fts WHERE rowid = ${partRow.rowid}`)
  }
  if (!isOriginalUserMessage(input.messageData)) return
  const partData = input.partData as PartDataLike
  if (!isUserTextPart(partData)) return
  const session = db
    .select({ kind: SessionTable.kind })
    .from(SessionTable)
    .where(eq(SessionTable.id, input.sessionID))
    .get()
  if (!session || session.kind === "system") return
  const sanitized = sanitizeConversationSearchText(partData.text)
  if (!sanitized.trim()) return
  db.run(
    sql`INSERT INTO conversation_user_fts (rowid, content, part_id, message_id) VALUES (${partRow.rowid}, ${memoryIndexTextV1(sanitized)}, ${input.partID}, ${input.messageID})`,
  )
}

// A successful read may have a separate crop or only a snapshot.
function recordedReads() {
  const data = ToolPartOutcomeTable.data
  return sql<string | null>`CASE WHEN json_extract(${data}, '$.outcome') = 'completed'
      THEN CASE json_extract(${ToolPartRequestTable.data}, '$.tool')
        WHEN 'run_script' THEN json_extract(${data}, '$.metadata.snapshots')
        WHEN 'vision_inspect' THEN json_extract(${data}, '$.metadata.snapshots')
        WHEN 'read' THEN coalesce(json_extract(${data}, '$.metadata.snapshots'),
          CASE WHEN json_type(${data}, '$.metadata.source') = 'object' THEN json_object(
            'source', json_extract(${data}, '$.metadata.source'),
            'imageRegion', json_extract(${data}, '$.metadata.imageRegion')
          ) END)
      END END`
}

function historicalProjectPath(directory: string, filepath: string, readSources?: ReadonlySet<string>) {
  const paths = directory.startsWith("/") && !directory.startsWith("//") ? path.posix : path.win32
  const absolute = readSources ? paths.resolve(directory, filepath) : filepath
  if (readSources && !readSources.has(absolute)) return
  const relative = paths.relative(directory, absolute)
  if (!relative || paths.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + paths.sep)) return
  return truncateUtf16Safe(sanitizeMemoryText(relative.split(paths.sep).join("/")), MAX_METADATA_PREVIEW_CHARS).text
}

export function attachmentSource(
  projectID: string,
  partID: string,
  file: PartDataLike,
  role: "file" | "result" | NonNullable<Observation["role"]>,
  position: number,
): AttachmentSource | undefined {
  if (role === "file" && file.type !== "file") return
  if (typeof file.url !== "string" || attachmentNameFromUrl(file.url)?.projectID !== projectID) return
  return {
    url: file.url,
    filename: typeof file.filename === "string" ? file.filename : undefined,
    locator: attachmentLocator(partID, file.url, role, position),
  }
}

// The visible body belongs to Parts. Only attachment labels need the original working directory.
export const visibleMessageFields = {
  id: MessageTable.id,
  time_created: MessageTable.time_created,
  data: sql`json_extract(${MessageTable.data}, '$.role', '$.author', '$.path.cwd')`.mapWith((raw: string) => {
    const [role, author, cwd]: unknown[] = JSON.parse(raw)
    return { role, author, path: typeof cwd === "string" ? { cwd } : undefined }
  }),
}

export function projectVisibleMessage(
  db: Database.TxOrDb,
  row: { id: string; time_created: number; data: MessageDataLike },
  previewChars?: number,
  scope?: AttachmentScope,
  attachmentOffset = 0,
): ContextMessage {
  const role = typeof row.data.role === "string" ? row.data.role : "unknown"
  const author = typeof row.data.author === "string" ? row.data.author : role
  const parts = scope?.toolPartID
    ? []
    : db
        .select({ id: PartTable.id, data: PartTable.data })
        .from(PartTable)
        .where(
          and(
            eq(PartTable.message_id, row.id),
            inArray(
              sql<string>`json_extract(${PartTable.data}, '$.type')`,
              scope
                ? [VISIBLE_PART_TYPE.text, VISIBLE_PART_TYPE.file, VISIBLE_PART_TYPE.sourceFile]
                : [VISIBLE_PART_TYPE.text, VISIBLE_PART_TYPE.file],
            ),
          ),
        )
        .orderBy(asc(PartTable.time_created), asc(PartTable.id))
        .all()

  const textSegments: string[] = []
  const attachments: string[] = []
  const refs: AttachmentRef[] = []
  const readSources = new Set<string>()
  function reference(file: PartDataLike, partID: string, tool?: string, observation?: Observation, position = 0) {
    if (!scope) return
    // Positions belong to the source Part, never to a filtered or paged
    // list. A returned crop and its original can share the same input index.
    const role = observation?.role ?? (tool ? "result" : "file")
    const source = attachmentSource(scope.projectID, partID, file, role, observation?.fileIndex ?? position)
    if (!source) return
    // Only exact resolution returns the original occurrence name. History
    // responses retain their redacted, bounded display labels.
    const label = scope.toolPartID
      ? source.filename
      : truncateUtf16Safe(sanitizeMemoryText(source.filename?.trim() ?? ""), MAX_METADATA_PREVIEW_CHARS).text
    const { inspectedMime, ...facts } = observation ?? {}
    refs.push({
      partID,
      ...(source.locator ? { locator: source.locator } : {}),
      ...(!scope.toolPartID && source.locator && inspectedMime
        ? { read: inspectedImageRead(source.locator, inspectedMime) }
        : {}),
      url: source.url,
      ...(label ? { filename: label } : {}),
      ...(tool ? { tool: truncateUtf16Safe(sanitizeMemoryText(tool), MAX_METADATA_PREVIEW_CHARS).text } : {}),
      ...facts,
    })
  }
  for (const part of parts) {
    const data = part.data as PartDataLike
    if (scope && part.data.type === "source-file" && part.data.origin !== "attachment") {
      // Citations are deduplicated within a message, even across Tool calls.
      readSources.add(part.data.path)
    }
    if (data.type === "text" && typeof data.text === "string") {
      if (role === "user" && !isUserTextPart(data)) continue
      const trimmed = data.text.trim()
      if (trimmed) textSegments.push(trimmed)
    } else if (data.type === "file") {
      const label =
        typeof data.filename === "string" && data.filename.trim()
          ? sanitizeMemoryText(data.filename.trim())
          : typeof data.mime === "string" && data.mime.trim()
            ? sanitizeMemoryText(data.mime.trim())
            : "attachment"
      attachments.push(label)
      reference(data, part.id)
    }
  }

  let toolNames: string[] | undefined
  if (role === "assistant") {
    const toolRows = db
      .select({
        id: ToolPartRequestTable.id,
        tool: sql<string>`json_extract(${ToolPartRequestTable.data}, '$.tool')`,
        files: scope
          ? sql<string | null>`json_extract(${ToolPartOutcomeTable.data}, '$.attachments')`
          : sql<null>`null`,
        writes: scope ? recordedAttachmentWrites() : sql<null>`null`,
        snapshots: scope ? recordedReads() : sql<null>`null`,
        read:
          scope && !scope.toolPartID
            ? sql<string | null>`CASE
            WHEN json_extract(${ToolPartRequestTable.data}, '$.tool') = 'read'
              AND json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'completed'
            THEN json_object('input', json_extract(${ToolPartRequestTable.data}, '$.input'),
              'redirected', json_extract(${ToolPartOutcomeTable.data}, '$.metadata.redirectedReadPaths'))
            END`
            : sql<null>`null`,
      })
      .from(ToolPartRequestTable)
      .leftJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
      .where(
        and(
          eq(ToolPartRequestTable.message_id, row.id),
          scope?.toolPartID ? eq(ToolPartRequestTable.id, scope.toolPartID) : undefined,
        ),
      )
      .orderBy(asc(ToolPartRequestTable.time_created), asc(ToolPartRequestTable.id))
      .all()
    for (const request of toolRows) {
      if (!scope) continue
      const files: PartDataLike[] = request.files ? JSON.parse(request.files) : []
      const writes = request.writes ? JSON.parse(request.writes) : undefined
      const snapshots = request.snapshots ? JSON.parse(request.snapshots) : undefined
      const read = request.read ? JSON.parse(request.read) : undefined
      const cwd = row.data.path?.cwd
      const paths = read ? readInputPaths(read.input, read.redirected) : []
      const readLabel = (file: unknown) =>
        typeof file === "string" && cwd && !scope.toolPartID ? historicalProjectPath(cwd, file, readSources) : undefined
      const matched = new Map<number, Observation>()
      const extra: { file: PartDataLike; observation: Observation }[] = []
      for (const binding of recordedReadBindings(request.tool, snapshots, files, scope.projectID)) {
        const { fileIndex, evidence, attachmentIndex, role } = binding
        const { source, detail, region, inspectedMime } = evidence
        const filePath = readLabel(request.tool === "read" ? paths[fileIndex] : binding.filePath)
        if (attachmentIndex !== undefined) {
          const observation: Observation = {
            role: role === "result" ? undefined : role,
            fileIndex,
            filePath,
            bytes: (detail ?? source).bytes,
          }
          if (region && !scope.toolPartID) observation.imageRegion = region
          matched.set(attachmentIndex, observation)
        }
        if (detail || attachmentIndex === undefined) {
          extra.push({
            file: source,
            observation: { role: "original", fileIndex, filePath, bytes: source.bytes, inspectedMime },
          })
        }
      }
      if (Array.isArray(writes))
        for (const [index, row] of writes.entries()) {
          const change = conversationAttachmentWriteChange(row)
          if (!change) continue
          const filePath = historicalProjectPath(scope.directory, change.filePath)
          for (const role of ["before", "after"] as const) {
            const file = recordedAttachmentEndpoint(role === "before" ? row.previousSource : row.source)
            if (file?.projectID === scope.projectID) {
              extra.push({ file, observation: { role, fileIndex: index, filePath, bytes: file.bytes } })
            }
          }
        }
      // A full image or PDF can also be recorded solely in the media sequence.
      if (files.length === 1 && paths.length === 1 && !matched.has(0)) {
        const filePath = readLabel(paths[0])
        if (filePath) matched.set(0, { fileIndex: 0, filePath })
      }
      files.forEach((file, i) => reference(file, request.id, request.tool, matched.get(i), i))
      for (const { file, observation } of extra) reference(file, request.id, request.tool, observation)
    }
    const uniqueTools = [...new Set(toolRows.map((item) => item.tool).filter((name): name is string => Boolean(name)))]
    if (uniqueTools.length > 0) toolNames = uniqueTools
  }

  const sanitized = sanitizeConversationSearchText(textSegments.join(PART_SEPARATOR))
  return {
    messageID: row.id,
    role,
    author,
    timeCreated: row.time_created,
    ...truncateUtf16Safe(sanitized, previewChars ?? sanitized.length),
    ...(toolNames ? { toolNames } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(refs.length
      ? {
          attachmentRefs: refs.slice(attachmentOffset),
          attachmentRefCount: refs.length,
          attachmentOffset: Math.min(attachmentOffset, refs.length),
          nextAttachmentOffset: null,
        }
      : {}),
  }
}
