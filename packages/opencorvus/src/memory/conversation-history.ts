import { Database, and, asc, desc, eq, inArray, sql } from "@/storage/db"
import path from "node:path"
import z from "zod"
import { attachmentNameFromUrl, conversationAttachmentWriteChange, recordedAttachmentEndpoint } from "@opencorvus-ai/transport-protocol"
import { attachmentLocator, attachmentLocatorPattern } from "@/session/attachment-index"
import { recordedAttachmentWrites } from "@/session/tool-attachment-facts"
import { readInputPaths } from "@/session/tool-input-norm"
import { inspectedImageRead } from "@/util/image-region"
import {
  MessageTable,
  PartTable,
  SessionTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable,
  type PartData,
  type SessionKind,
} from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Log } from "@/util/log"
import { sliceUtf16, splitsSurrogatePair } from "@/util/utf8"
import { memoryExcerptMarkers, memoryFtsQuery, memoryIndexTextV1, memorySourceExcerpt } from "./search-text"
import { sanitizeConversationSearchText, sanitizeMemoryText } from "./sanitize-text"
import { historyCitation, isOriginalUserMessage, isUserTextPart } from "@opencorvus-ai/util/conversation-history"

export namespace ConversationHistory {
  const log = Log.create({ service: "memory.conversation-history" })

  export const HISTORICAL_EVIDENCE_AUTHORITY = "historical_evidence_only" as const
  /** Keep every serialized history JSON response well below Truncate.MAX_BYTES (50 KiB). */
  export const MAX_RESPONSE_BYTES = 32 * 1024
  const MAX_METADATA_PREVIEW_CHARS = 200
  const MAX_ECHOED_QUERY_CHARS = 500
  const MAX_FTS_QUERY_TOKENS = 64
  const DEFAULT_SEARCH_LIMIT = 8
  const MAX_SEARCH_LIMIT = 20
  const DEFAULT_CONTEXT_WINDOW = 1
  const MAX_CONTEXT_WINDOW = 3
  const SEARCH_CONTEXT_MAX_CHARS = 500
  const DEFAULT_READ_BEFORE = 2
  const DEFAULT_READ_AFTER = 4
  const MAX_READ_NEIGHBORS = 10
  const DEFAULT_READ_MAX_CHARS = 1500
  const MIN_READ_MAX_CHARS = 200
  const MAX_READ_MAX_CHARS = 4000
  const PART_SEPARATOR = "\n\n"

  // Project only recorded pixel geometry. The nested detail endpoint already
  // has its own verified reference, and requested zoom can exceed the pixel budget.
  const dimension = z.number().int().positive()
  const recordedRegion = z.object({
    sourceWidth: dimension, sourceHeight: dimension,
    left: z.number().int().nonnegative(), top: z.number().int().nonnegative(),
    width: dimension, height: dimension,
    outputWidth: dimension, outputHeight: dimension,
  }).refine(r => r.left + r.width <= r.sourceWidth && r.top + r.height <= r.sourceHeight)

  export type AttachmentRef = {
    partID: string
    locator?: string
    read?: ReturnType<typeof inspectedImageRead>
    url: string
    filename?: string
    tool?: string
    role?: "before" | "after" | "original" | "region"
    fileIndex?: number
    filePath?: string
    bytes?: number
    imageRegion?: z.infer<typeof recordedRegion>
  }

  type AttachmentScope = { projectID: string; directory: string; toolPartID?: string }
  type AttachmentSource = Pick<AttachmentRef, "url" | "filename" | "locator">
  type Observation = Pick<AttachmentRef, "role" | "fileIndex" | "filePath" | "bytes" | "imageRegion"> & {
    inspectedMime?: string
  }

  export type ContextMessage = {
    messageID: string
    role: string
    author: string
    timeCreated: number
    isTarget?: boolean
    offset?: number
    nextOffset?: number | null
    text: string
    truncated: boolean
    totalChars: number
    toolNames?: string[]
    attachments?: string[]
    attachmentRefs?: AttachmentRef[]
    attachmentOffset?: number
    nextAttachmentOffset?: number | null
    attachmentRefCount?: number
    metadataTruncated?: boolean
    authorTotalChars?: number
    attachmentCount?: number
    toolNameCount?: number
  }

  export type SearchResultItem = {
    sessionID: string
    sessionTitle: string
    sessionTitleTruncated?: boolean
    sessionTitleTotalChars?: number
    sessionKind: SessionKind
    sessionArchived: boolean
    messageID: string
    partID: string
    timeCreated: number
    score: number
    excerpt: string
    textCoverage: "full_message" | "excerpt"
    matchOffset?: number
    totalChars?: number
    citation: string
    context: {
      before: ContextMessage[]
      after: ContextMessage[]
      hasOlder: boolean
      hasNewer: boolean
    }
  }

  export type SearchResponse = {
    authority: typeof HISTORICAL_EVIDENCE_AUTHORITY
    query: string
    truncated?: boolean
    results: SearchResultItem[]
  }

  export type ContextResponse = {
    authority: typeof HISTORICAL_EVIDENCE_AUTHORITY
    session: {
      id: string
      title: string
      titleTruncated?: boolean
      titleTotalChars?: number
      kind: SessionKind
      archived: boolean
      timeCreated: number
      timeUpdated: number
    }
    targetMessageID: string
    hasOlder: boolean
    hasNewer: boolean
    truncated?: boolean
    oldestMessageID: string | null
    newestMessageID: string | null
    messages: ContextMessage[]
  }

  type MessageDataLike = {
    role?: unknown
    author?: unknown
    path?: { cwd: string }
    copySources?: unknown
    summary?: unknown
  }

  type PartDataLike = {
    type?: unknown
    text?: unknown
    kind?: unknown
    source?: unknown
    filename?: unknown
    url?: unknown
    mime?: unknown
  }

  function bm25RankToScore(rank: number): number {
    const value = Math.abs(rank)
    return 1 / (1 + Math.exp(-(value - 1) * 1.5))
  }

  function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback
    return Math.max(min, Math.min(max, Math.trunc(value)))
  }

  function serializedByteLength(value: unknown): number {
    return Buffer.byteLength(JSON.stringify(value), "utf8")
  }

  function truncateUtf16Safe(text: string, maxChars: number): { text: string; truncated: boolean; totalChars: number } {
    const totalChars = text.length
    if (totalChars <= maxChars) return { text, truncated: false, totalChars }
    if (maxChars <= 0) return { text: "", truncated: true, totalChars }
    return { text: `${sliceUtf16(text, 0, maxChars - 1)}…`, truncated: true, totalChars }
  }

  function targetPage(source: ContextMessage, start: number, maxChars: number): ContextMessage {
    const { text, totalChars } = source
    let offset = start < 0 ? Math.max(0, totalChars + start) : Math.min(totalChars, start)
    if (splitsSurrogatePair(text, offset)) offset += start < 0 ? 1 : -1
    const page = sliceUtf16(text, offset, offset + maxChars)
    const end = offset + page.length
    return {
      ...source,
      isTarget: true,
      text: page,
      offset,
      nextOffset: end < totalChars ? end : null,
      truncated: offset > 0 || end < totalChars,
    }
  }

  function safeSessionTitle(title: string): string {
    const cleaned = sanitizeConversationSearchText(title)
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim()
    return cleaned || "Untitled session"
  }

  function projectMessageMetadata(message: ContextMessage, maxChars: number): ContextMessage {
    const author = truncateUtf16Safe(message.author, maxChars)
    const projectLabels = (labels: string[] | undefined) =>
      labels?.slice(0, maxChars).map((label) => truncateUtf16Safe(label, maxChars).text)
    const attachments = projectLabels(message.attachments)
    // Keep whole identities and a usable first reference even under byte pressure.
    const refs = message.attachmentRefs?.slice(0, Math.max(1, maxChars))
    const shortenedRefs = refs?.length !== message.attachmentRefs?.length
    const toolNames = projectLabels(message.toolNames)
    const changed =
      author.truncated ||
      shortenedRefs ||
      (message.attachments !== undefined &&
        (attachments!.length !== message.attachments.length ||
          attachments!.some((label, index) => label !== message.attachments![index]))) ||
      (message.toolNames !== undefined &&
        (toolNames!.length !== message.toolNames.length ||
          toolNames!.some((label, index) => label !== message.toolNames![index])))
    if (!changed) return message
    return {
      ...message,
      author: author.text,
      ...(attachments ? { attachments, attachmentCount: message.attachmentCount ?? message.attachments!.length } : {}),
      ...(shortenedRefs && refs ? {
        attachmentRefs: refs,
        nextAttachmentOffset: (message.attachmentOffset ?? 0) + refs.length,
      } : {}),
      ...(toolNames ? { toolNames, toolNameCount: message.toolNameCount ?? message.toolNames!.length } : {}),
      ...(author.truncated ? { authorTotalChars: message.authorTotalChars ?? author.totalChars } : {}),
      metadataTruncated: true,
    }
  }

  /** Fit variable display metadata against the actual complete JSON page, preserving canonical identities and text. */
  function fitResponseMetadata<T extends SearchResponse | ContextResponse>(payload: T, neighbor?: ContextMessage): T | undefined {
    if (serializedByteLength(payload) <= MAX_RESPONSE_BYTES) return payload
    const project = (limit: number): T =>
      ({
        ...payload,
        truncated: true,
        ...("results" in payload
          ? {
              results: payload.results.map((item) => ({
                ...item,
                context: {
                  ...item.context,
                  before: item.context.before.map((message) => projectMessageMetadata(message, limit)),
                  after: item.context.after.map((message) => projectMessageMetadata(message, limit)),
                },
              })),
            }
          : {
              messages: payload.messages.map((message) =>
                neighbor && message !== neighbor ? message : projectMessageMetadata(message, limit)),
            }),
      }) as T
    const preview = project(MAX_METADATA_PREVIEW_CHARS)
    if (serializedByteLength(preview) <= MAX_RESPONSE_BYTES) return preview
    let best = project(0)
    if (serializedByteLength(best) > MAX_RESPONSE_BYTES) return undefined
    let low = 0,
      high = MAX_METADATA_PREVIEW_CHARS - 1
    while (low <= high) {
      const middle = Math.floor((low + high) / 2),
        candidate = project(middle)
      if (serializedByteLength(candidate) <= MAX_RESPONSE_BYTES) {
        best = candidate
        low = middle + 1
      } else high = middle - 1
    }
    return best
  }

  function requireResponseBudget<T extends SearchResponse | ContextResponse>(payload: T): T {
    const fitted = fitResponseMetadata(payload)
    if (!fitted) throw new RangeError("Historical evidence identity and target text exceed the response byte budget")
    return fitted
  }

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
          CASE WHEN json_type(${data}, '$.metadata.source') = 'object' THEN json_array(json_object(
            'index', 0, 'single', 1, 'source', json_extract(${data}, '$.metadata.source'),
            'imageRegion', json_extract(${data}, '$.metadata.imageRegion')
          )) END)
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

  function attachmentSource(
    projectID: string, partID: string, file: PartDataLike,
    role: "file" | "result" | NonNullable<Observation["role"]>, position: number,
  ): AttachmentSource | undefined {
    if (role === "file" && file.type !== "file") return
    if (typeof file.url !== "string" || attachmentNameFromUrl(file.url)?.projectID !== projectID) return
    return {
      url: file.url,
      filename: typeof file.filename === "string" ? file.filename : undefined,
      locator: attachmentLocator(partID, file.url, role, position),
    }
  }

  function projectVisibleMessage(
    db: Database.TxOrDb,
    row: { id: string; time_created: number; data: MessageDataLike },
    previewChars?: number,
    scope?: AttachmentScope,
    attachmentOffset = 0,
  ): ContextMessage {
    const role = typeof row.data.role === "string" ? row.data.role : "unknown"
    const author = typeof row.data.author === "string" ? row.data.author : role
    const parts = scope?.toolPartID ? [] : db
      .select({ id: PartTable.id, data: PartTable.data })
      .from(PartTable)
      .where(eq(PartTable.message_id, row.id))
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
      const label = scope.toolPartID ? source.filename
        : truncateUtf16Safe(sanitizeMemoryText(source.filename?.trim() ?? ""), MAX_METADATA_PREVIEW_CHARS).text
      const { inspectedMime, ...facts } = observation ?? {}
      refs.push({
        partID,
        ...(source.locator ? { locator: source.locator } : {}),
        ...(!scope.toolPartID && source.locator && inspectedMime
          ? { read: inspectedImageRead(source.locator, inspectedMime) } : {}),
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
          read: scope && !scope.toolPartID ? sql<string | null>`CASE
            WHEN json_extract(${ToolPartRequestTable.data}, '$.tool') = 'read'
              AND json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'completed'
            THEN json_object('input', json_extract(${ToolPartRequestTable.data}, '$.input'),
              'redirected', json_extract(${ToolPartOutcomeTable.data}, '$.metadata.redirectedReadPaths'))
            END` : sql<null>`null`,
        })
        .from(ToolPartRequestTable)
        .leftJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
        .where(and(eq(ToolPartRequestTable.message_id, row.id), scope?.toolPartID ? eq(ToolPartRequestTable.id, scope.toolPartID) : undefined))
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
        const readLabel = (file: unknown) => typeof file === "string" && cwd && !scope.toolPartID
          ? historicalProjectPath(cwd, file, readSources) : undefined
        const matched = new Map<number, Observation>()
        const extra: { file: PartDataLike; observation: Observation }[] = []
        if (Array.isArray(snapshots)) for (const snapshot of snapshots) {
          const fileIndex = snapshot?.index
          const source = recordedAttachmentEndpoint(snapshot?.source)
          if (!Number.isSafeInteger(fileIndex) || fileIndex < 0 || source?.projectID !== scope.projectID) continue
          const detail = recordedAttachmentEndpoint(snapshot.imageRegion?.detail)
          const region = detail?.projectID === scope.projectID && !scope.toolPartID
            ? recordedRegion.safeParse(snapshot.imageRegion) : undefined
          const returned = detail ?? source
          // Only a standalone read can match a source by URL. Script siblings
          // and generated visualizations have independent media slots.
          const standaloneRead = request.tool === "read"
          const at = !standaloneRead ? snapshot.attachmentIndex
            : files.findIndex((file, i) => !matched.has(i) && file.url === returned.url)
          const filePath = readLabel(standaloneRead ? paths[fileIndex] : snapshot.filePath)
          const delivered = Number.isSafeInteger(at) && at >= 0 && !matched.has(at) && files[at]?.url === returned.url
          if (delivered) {
            const role = detail ? "region" : snapshot.single ? undefined : "original"
            const observation: Observation = { role, fileIndex, filePath, bytes: returned.bytes }
            if (region?.success) observation.imageRegion = region.data
            matched.set(at, observation)
          }
          if (detail || !delivered) {
            // A script can mix inspected images with arbitrary binary snapshots.
            // Only the producing operation can establish that decoding succeeded.
            const producer = request.tool === "run_script" ? snapshot.tool : request.tool
            const inspected = producer === "vision_inspect" || region?.success
            const inspectedMime = inspected && typeof snapshot.source.mime === "string" ? snapshot.source.mime : undefined
            extra.push({ file: source, observation: { role: "original", fileIndex, filePath, bytes: source.bytes, inspectedMime } })
          }
        }
        if (Array.isArray(writes)) for (const [index, row] of writes.entries()) {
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
      const uniqueTools = [
        ...new Set(toolRows.map((item) => item.tool).filter((name): name is string => Boolean(name))),
      ]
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
      ...(refs.length ? {
        attachmentRefs: refs.slice(attachmentOffset),
        attachmentRefCount: refs.length,
        attachmentOffset: Math.min(attachmentOffset, refs.length),
        nextAttachmentOffset: null,
      } : {}),
    }
  }

  function visibleConversationMessageCondition() {
    return sql`COALESCE(json_extract(${MessageTable.data}, '$.summary'), 0) != 1 AND COALESCE(json_extract(${MessageTable.data}, '$.author'), '') != 'compaction'`
  }

  function visibleProjectMessage(projectID: string) {
    return and(
      eq(SessionTable.project_id, projectID),
      sql`${SessionTable.kind} != 'system'`,
      sessionNotDeletedSql(SessionTable.id),
      visibleConversationMessageCondition(),
    )
  }

  /** Resolve the recorded endpoint, not a prefix of a content address. */
  export function resolveAttachmentLocator(locator: string, projectID: string): AttachmentSource {
    const match = attachmentLocatorPattern.exec(locator)
    if (!match) return { url: locator }
    const partID = match[1]!
    const unavailable = () => new Error(`Historical attachment unavailable in this project: ${locator}`)
    // The file Part is the entire endpoint. Bind visibility, ownership and
    // content in one statement, including when a batch repeats the Part.
    if (match[2] === "file") {
      const part = Database.use(db => db.select({ data: PartTable.data }).from(PartTable)
        .innerJoin(MessageTable, eq(PartTable.message_id, MessageTable.id))
        .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
        .where(and(eq(PartTable.id, partID), visibleProjectMessage(projectID)))
        .get())
      const source = part && attachmentSource(projectID, partID, part.data, "file", 0)
      if (source?.locator !== locator) throw unavailable()
      return source
    }
    return Database.transaction(db => {
      const source = db.select({
        id: MessageTable.id, data: MessageTable.data, time_created: MessageTable.time_created,
        directory: SessionTable.directory,
      }).from(ToolPartRequestTable)
        .innerJoin(MessageTable, eq(ToolPartRequestTable.message_id, MessageTable.id))
        .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
        .where(and(eq(ToolPartRequestTable.id, partID), visibleProjectMessage(projectID)))
        .get()
      const refs = source && projectVisibleMessage(db, source, 0, {
        projectID, directory: source.directory, toolPartID: partID,
      }).attachmentRefs?.filter(ref => ref.locator === locator)
      if (refs?.length !== 1) throw unavailable()
      const { url, filename } = refs[0]!
      return { url, filename, locator }
    })
  }

  function loadSurroundingMessages(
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
      .select({ id: MessageTable.id, time_created: MessageTable.time_created, data: MessageTable.data })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, input.sessionID),
          visibleFilter,
          sql`${position} < ${anchor}`,
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(input.before + 1)
      .all()

    const newerRows = db
      .select({ id: MessageTable.id, time_created: MessageTable.time_created, data: MessageTable.data })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, input.sessionID),
          visibleFilter,
          sql`${position} > ${anchor}`,
        ),
      )
      .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
      .limit(input.after + 1)
      .all()

    const hasOlder = olderRows.length > input.before
    const hasNewer = newerRows.length > input.after
    const before = olderRows
      .slice(0, input.before)
      .reverse()
      .map((row) => projectVisibleMessage(db, row, input.maxChars, input.scope))
    const after = newerRows.slice(0, input.after)
      .map((row) => projectVisibleMessage(db, row, input.maxChars, input.scope))

    return { before, after, hasOlder, hasNewer }
  }

  type CandidateRow = {
    part_id: string
    message_id: string
    session_id: string
    session_title: string
    session_kind: SessionKind
    time_archived: number | null
    time_created: number
    text: string
    rank: number
    highlighted: string
    has_other_content: number
  }

  function eligibleUserTextSql(alias: "p" | "sibling" | "part") {
    const data = sql.raw(`${alias}.data`)
    return sql`json_extract(${data}, '$.type') = 'text'
      AND json_type(${data}, '$.text') = 'text'
      AND COALESCE(json_extract(${data}, '$.kind'), 'user_content') = 'user_content'
      AND COALESCE(json_extract(${data}, '$.source'), 'user') = 'user'`
  }

  type TextSegment = { id: string; text: string }

  function loadMultipartText(db: Database.TxOrDb, rows: CandidateRow[]) {
    const ids = rows.filter((row) => row.has_other_content).map((row) => row.message_id)
    const groups = new Map<string, TextSegment[]>()
    if (!ids.length) return groups
    const parts = db
      .select({
        messageID: PartTable.message_id,
        id: PartTable.id,
        text: sql<string>`json_extract(${PartTable.data}, '$.text')`,
      })
      .from(PartTable)
      .where(and(inArray(PartTable.message_id, ids), eligibleUserTextSql("part")))
      .orderBy(asc(PartTable.message_id), asc(PartTable.time_created), asc(PartTable.id))
      .all()
    for (const part of parts) {
      const text = part.text.trim()
      if (!text) continue
      const segments = groups.get(part.messageID) ?? []
      segments.push({ id: part.id, text })
      groups.set(part.messageID, segments)
    }
    return groups
  }

  /** Map the indexed Part into the same joined, sanitized text returned by history_context. */
  function locateMatch(row: CandidateRow, sanitized: string, start: number, segments?: TextSegment[]) {
    const trimmed = row.text.trim()
    const leading = row.text.length - row.text.trimStart().length
    const trailing = row.text.length - row.text.trimEnd().length
    const body = sanitized.slice(leading, sanitized.length - trailing)
    if (trimmed !== row.text && sanitizeConversationSearchText(trimmed) !== body) return
    const local = start - leading
    if (local < 0 || local >= body.length) return
    if (!row.has_other_content) return { matchOffset: local, totalChars: body.length }
    if (!segments) return
    const matched = segments.findIndex((part) => part.id === row.part_id)
    if (matched < 0) return
    const text = segments.map((part) => part.text)
    const projected = text.map(sanitizeConversationSearchText)
    const joined = projected.join(PART_SEPARATOR)
    // Redaction may span Parts. Only advertise coordinates when both projections agree.
    if (projected[matched] !== body || sanitizeConversationSearchText(text.join(PART_SEPARATOR)) !== joined) return
    let matchOffset = local
    for (let i = 0; i < matched; i++) matchOffset += projected[i]!.length + PART_SEPARATOR.length
    return { matchOffset, totalChars: joined.length }
  }

  export function search(input: {
    query: string
    projectId: string
    sessionID?: string
    excludeSessionID?: string
    includeArchived?: boolean
    limit?: number
    contextWindow?: number
  }): SearchResponse {
    const query = sanitizeConversationSearchText(input.query)
    const echoedQuery = truncateUtf16Safe(query, MAX_ECHOED_QUERY_CHARS).text
    const { ftsQuery, tokenCount } = memoryFtsQuery(query, MAX_FTS_QUERY_TOKENS)
    if (!ftsQuery) {
      return { authority: HISTORICAL_EVIDENCE_AUTHORITY, query: echoedQuery, results: [] }
    }

    const limit = clampInt(input.limit, DEFAULT_SEARCH_LIMIT, 1, MAX_SEARCH_LIMIT)
    const contextWindow = clampInt(input.contextWindow, DEFAULT_CONTEXT_WINDOW, 0, MAX_CONTEXT_WINDOW)
    const includeArchived = input.includeArchived ?? true
    const markers = memoryExcerptMarkers()

    const sessionFilter = input.sessionID ? sql`AND s.id = ${input.sessionID}` : sql``
    const excludeSessionFilter = input.excludeSessionID ? sql`AND s.id != ${input.excludeSessionID}` : sql``
    const archivedFilter = includeArchived ? sql`` : sql`AND s.time_archived IS NULL`

    const candidates = Database.transaction((db) => {
      const rows = db.all<CandidateRow>(sql`
        WITH matches AS MATERIALIZED (
          SELECT
            conversation_user_fts.part_id,
            conversation_user_fts.message_id,
            m.session_id,
            m.time_created,
            conversation_user_fts.rank,
            conversation_user_fts.rowid AS fts_rowid
          FROM conversation_user_fts
          JOIN part p ON p.rowid = conversation_user_fts.rowid AND p.id = conversation_user_fts.part_id
            AND p.message_id = conversation_user_fts.message_id
          JOIN message m ON m.id = conversation_user_fts.message_id
          JOIN session s ON s.id = m.session_id
          WHERE conversation_user_fts MATCH ${ftsQuery}
            AND s.project_id = ${input.projectId}
            AND s.kind != 'system'
            AND ${sessionNotDeletedSql(sql.raw("s.id"))}
            AND json_extract(m.data, '$.role') = 'user'
            AND json_extract(m.data, '$.author') = 'user'
            AND json_extract(m.data, '$.copySources') IS NULL
            AND ${eligibleUserTextSql("p")}
            ${sessionFilter}
            ${excludeSessionFilter}
            ${archivedFilter}
        ),
        deduped AS (
          SELECT
            *,
            ROW_NUMBER() OVER (
              PARTITION BY message_id
              ORDER BY rank, time_created DESC, part_id
            ) AS message_position
          FROM matches
        ),
        top_hits AS (
          SELECT part_id, message_id, session_id, time_created, rank, fts_rowid
          FROM deduped
          WHERE message_position = 1
          ORDER BY rank, time_created DESC, message_id DESC
          LIMIT ${limit}
        )
        SELECT
          hit.part_id,
          hit.message_id,
          hit.session_id,
          s.title AS session_title,
          s.kind AS session_kind,
          s.time_archived,
          hit.time_created,
          json_extract(p.data, '$.text') AS text,
          hit.rank,
          EXISTS (
            SELECT 1 FROM part sibling
            WHERE sibling.message_id = hit.message_id AND sibling.id != hit.part_id
              AND (json_extract(sibling.data, '$.type') = 'file' OR (
                ${eligibleUserTextSql("sibling")} AND trim(json_extract(sibling.data, '$.text')) != ''
              ))
          ) AS has_other_content,
          (
            SELECT highlight(conversation_user_fts, 0, ${markers.start}, ${markers.end})
            FROM conversation_user_fts
            WHERE conversation_user_fts MATCH ${ftsQuery}
              AND conversation_user_fts.rowid = hit.fts_rowid
          ) AS highlighted
        FROM top_hits hit
        JOIN part p ON p.rowid = hit.fts_rowid AND p.id = hit.part_id
        JOIN session s ON s.id = hit.session_id
        ORDER BY hit.rank, hit.time_created DESC, hit.message_id DESC
      `)

      const multipart = loadMultipartText(db, rows)
      return rows.map((row): SearchResultItem => {
        const title = truncateUtf16Safe(safeSessionTitle(row.session_title), MAX_METADATA_PREVIEW_CHARS)
        const sanitized = sanitizeConversationSearchText(row.text)
        const { text: excerpt, matchOffset } = memorySourceExcerpt(sanitized, row.highlighted, markers)
        const full = !row.has_other_content && excerpt === sanitized
        return {
          sessionID: row.session_id,
          sessionTitle: title.text,
          ...(title.truncated ? { sessionTitleTruncated: true, sessionTitleTotalChars: title.totalChars } : {}),
          sessionKind: row.session_kind,
          sessionArchived: row.time_archived !== null,
          messageID: row.message_id,
          partID: row.part_id,
          timeCreated: row.time_created,
          score: Number(bm25RankToScore(row.rank).toFixed(4)),
          excerpt,
          textCoverage: full ? "full_message" : "excerpt",
          ...(full ? {} : locateMatch(row, sanitized, matchOffset, multipart.get(row.message_id))),
          citation: historyCitation({ sessionID: row.session_id, messageID: row.message_id }),
          context: loadSurroundingMessages(db, {
            sessionID: row.session_id,
            anchor: { id: row.message_id, time_created: row.time_created },
            before: contextWindow,
            after: contextWindow,
            maxChars: SEARCH_CONTEXT_MAX_CHARS,
          }),
        }
      })
    })

    const results: SearchResultItem[] = []
    let truncated = false
    for (const candidate of candidates) {
      // Reserve space for the optional `"truncated":true` field so setting it never crosses MAX_RESPONSE_BYTES.
      const trial: SearchResponse = {
        authority: HISTORICAL_EVIDENCE_AUTHORITY,
        query: echoedQuery,
        truncated: true,
        results: [...results, candidate],
      }
      const fitted = fitResponseMetadata(trial)
      if (fitted) {
        results.splice(0, results.length, ...fitted.results)
        truncated ||= fitted !== trial || Boolean(candidate.sessionTitleTruncated)
        continue
      }
      if (results.length === 0) {
        const { before, after, hasOlder, hasNewer } = candidate.context
        const compact: SearchResultItem = {
          ...candidate,
          context: {
            before: [],
            after: [],
            hasOlder: hasOlder || before.length > 0,
            hasNewer: hasNewer || after.length > 0,
          },
        }
        const compactTrial: SearchResponse = {
          authority: HISTORICAL_EVIDENCE_AUTHORITY,
          query: echoedQuery,
          truncated: true,
          results: [compact],
        }
        const fittedCompact =
          fitResponseMetadata(compactTrial) ??
          requireResponseBudget({
            ...compactTrial,
            results: [{ ...compact, excerpt: truncateUtf16Safe(compact.excerpt, 400).text, textCoverage: "excerpt" }],
          })
        results.push(...fittedCompact.results)
      }
      truncated = true
      break
    }

    log.info("historical conversation search", {
      projectId: input.projectId,
      queryLength: query.length,
      tokenCount,
      found: results.length,
      contextWindow,
      includeArchived,
      ...(truncated ? { truncated: true } : {}),
    })

    return requireResponseBudget({
      authority: HISTORICAL_EVIDENCE_AUTHORITY,
      query: echoedQuery,
      ...(truncated ? { truncated: true } : {}),
      results,
    })
  }

  export function readContext(input: {
    projectId: string
    sessionID?: string
    messageID: string
    targetOffset?: number
    attachmentOffset?: number
    before?: number
    after?: number
    maxCharsPerMessage?: number
  }): ContextResponse | null {
    const offset = clampInt(input.targetOffset, 0, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)
    const attachmentOffset = clampInt(input.attachmentOffset, 0, 0, Number.MAX_SAFE_INTEGER)
    const before = clampInt(input.before, offset || attachmentOffset ? 0 : DEFAULT_READ_BEFORE, 0, MAX_READ_NEIGHBORS)
    const after = clampInt(input.after, offset || attachmentOffset ? 0 : DEFAULT_READ_AFTER, 0, MAX_READ_NEIGHBORS)
    const maxCharsPerMessage = clampInt(
      input.maxCharsPerMessage,
      DEFAULT_READ_MAX_CHARS,
      MIN_READ_MAX_CHARS,
      MAX_READ_MAX_CHARS,
    )

    return Database.transaction((db) => {
      const sourceRow = db
        .select({
          target: { id: MessageTable.id, time_created: MessageTable.time_created, data: MessageTable.data },
          session: {
            id: SessionTable.id,
            directory: SessionTable.directory,
            title: SessionTable.title,
            kind: SessionTable.kind,
            time_archived: SessionTable.time_archived,
            time_created: SessionTable.time_created,
            time_updated: SessionTable.time_updated,
          },
        })
        .from(MessageTable)
        .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
        .where(
          and(
            eq(MessageTable.id, input.messageID),
            input.sessionID === undefined ? undefined : eq(SessionTable.id, input.sessionID),
            visibleProjectMessage(input.projectId),
          ),
        )
        .get()
      if (!sourceRow) return null
      const { session, target } = sourceRow
      const scope = { projectID: input.projectId, directory: session.directory }

      const surrounding = loadSurroundingMessages(db, {
        sessionID: session.id,
        anchor: { id: target.id, time_created: target.time_created },
        before,
        after,
        maxChars: maxCharsPerMessage,
        scope,
      })

      const title = truncateUtf16Safe(safeSessionTitle(session.title), MAX_METADATA_PREVIEW_CHARS)
      const sessionSummary = {
        id: session.id,
        title: title.text,
        ...(title.truncated ? { titleTruncated: true, titleTotalChars: title.totalChars } : {}),
        kind: session.kind,
        archived: session.time_archived !== null,
        timeCreated: session.time_created,
        timeUpdated: session.time_updated,
      }

      const buildPayload = (
        messages: ContextMessage[],
        hasOlder: boolean,
        hasNewer: boolean,
        truncated: boolean,
      ): ContextResponse => ({
        authority: HISTORICAL_EVIDENCE_AUTHORITY,
        session: sessionSummary,
        targetMessageID: target.id,
        hasOlder,
        hasNewer,
        ...(truncated ? { truncated: true } : {}),
        oldestMessageID: messages[0]?.messageID ?? null,
        newestMessageID: messages.at(-1)?.messageID ?? null,
        messages,
      })

      const source = projectVisibleMessage(db, target, undefined, scope, attachmentOffset)
      let targetMessage = targetPage(source, offset, maxCharsPerMessage)
      let byteBudgetTruncated = title.truncated
      // `false` is one serialized byte longer than `true`; reserve the largest final flags.
      let targetPayload = fitResponseMetadata(buildPayload([targetMessage], false, false, byteBudgetTruncated))
      if (!targetPayload) {
        targetMessage = targetPage(source, offset, MIN_READ_MAX_CHARS)
        targetPayload = requireResponseBudget(buildPayload([targetMessage], false, false, true))
        byteBudgetTruncated = true
      }
      targetMessage = targetPayload.messages[0]!
      byteBudgetTruncated ||= Boolean(targetPayload.truncated)

      const keptBeforeReversed: ContextMessage[] = []
      const keptAfter: ContextMessage[] = []
      let olderIdx = surrounding.before.length - 1
      let newerIdx = 0
      let olderBlocked = false
      let newerBlocked = false

      // Budget only the incoming neighbor. A large attachment list must not hide
      // its source message or displace an already selected page of the target.
      function fitNeighbor(incoming: ContextMessage, side: "before" | "after") {
        const messages = [...keptBeforeReversed.slice().reverse(), targetMessage, ...keptAfter]
        if (side === "before") messages.unshift(incoming)
        else messages.push(incoming)
        const page = fitResponseMetadata(buildPayload(messages, false, false, true), incoming)
        const fitted = page?.messages.at(side === "before" ? 0 : -1)
        if (fitted?.metadataTruncated) byteBudgetTruncated = true
        return fitted
      }

      // Expand outward from the target message while preserving a strictly contiguous timeline under MAX_RESPONSE_BYTES.
      while ((!olderBlocked && olderIdx >= 0) || (!newerBlocked && newerIdx < surrounding.after.length)) {
        if (!newerBlocked && newerIdx < surrounding.after.length) {
          const nextAfter = fitNeighbor(surrounding.after[newerIdx]!, "after")
          if (nextAfter) {
            keptAfter.push(nextAfter)
            newerIdx += 1
          } else {
            newerBlocked = true
            byteBudgetTruncated = true
          }
        }
        if (!olderBlocked && olderIdx >= 0) {
          const nextBefore = fitNeighbor(surrounding.before[olderIdx]!, "before")
          if (nextBefore) {
            keptBeforeReversed.push(nextBefore)
            olderIdx -= 1
          } else {
            olderBlocked = true
            byteBudgetTruncated = true
          }
        }
      }

      const messages = [...keptBeforeReversed.reverse(), targetMessage, ...keptAfter]
      const hasOlder = surrounding.hasOlder || olderIdx >= 0
      const hasNewer = surrounding.hasNewer || newerIdx < surrounding.after.length
      return requireResponseBudget(buildPayload(messages, hasOlder, hasNewer, byteBudgetTruncated))
    })
  }
}
