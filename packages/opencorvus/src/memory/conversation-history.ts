import { Database, and, asc, desc, eq, gt, lt, or, sql } from "@/storage/db"
import {
  MessageTable,
  PartTable,
  SessionTable,
  ToolPartRequestTable,
  type PartData,
  type SessionKind,
} from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Log } from "@/util/log"
import { memoryExcerptMarkers, memoryIndexTextV1, memorySourceExcerpt } from "./search-text"
import { sanitizeMemoryText } from "./sanitize-text"

export namespace ConversationHistory {
  const log = Log.create({ service: "memory.conversation-history" })

  export const HISTORICAL_EVIDENCE_AUTHORITY = "historical_evidence_only" as const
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

  export type ContextMessage = {
    messageID: string
    role: string
    author: string
    timeCreated: number
    isTarget?: boolean
    text: string
    truncated: boolean
    totalChars: number
    toolNames?: string[]
    attachments?: string[]
  }

  export type SearchResultItem = {
    sessionID: string
    sessionTitle: string
    sessionKind: SessionKind
    sessionArchived: boolean
    messageID: string
    partID: string
    timeCreated: number
    score: number
    excerpt: string
    citation: string
    context: {
      before: ContextMessage[]
      after: ContextMessage[]
    }
  }

  export type SearchResponse = {
    authority: typeof HISTORICAL_EVIDENCE_AUTHORITY
    query: string
    results: SearchResultItem[]
  }

  export type ContextResponse = {
    authority: typeof HISTORICAL_EVIDENCE_AUTHORITY
    session: {
      id: string
      title: string
      kind: SessionKind
      archived: boolean
      timeCreated: number
      timeUpdated: number
    }
    targetMessageID: string
    hasOlder: boolean
    hasNewer: boolean
    oldestMessageID: string | null
    newestMessageID: string | null
    messages: ContextMessage[]
  }

  type MessageDataLike = {
    role?: unknown
    author?: unknown
    copySources?: unknown
    summary?: unknown
  }

  type PartDataLike = {
    type?: unknown
    text?: unknown
    kind?: unknown
    source?: unknown
    filename?: unknown
    mime?: unknown
  }

  function isEligibleUserMessageData(data: MessageDataLike | null | undefined): boolean {
    return (
      Boolean(data) &&
      data?.role === "user" &&
      data?.author === "user" &&
      (data?.copySources === undefined || data?.copySources === null)
    )
  }

  function isEligibleUserTextPartData(data: PartDataLike | null | undefined): data is { type: "text"; text: string } {
    if (!data || data.type !== "text" || typeof data.text !== "string") return false
    if (data.kind !== undefined && data.kind !== null && data.kind !== "user_content") return false
    if (data.source !== undefined && data.source !== null && data.source !== "user") return false
    return true
  }

  function buildFtsQuery(raw: string): string {
    const tokens = raw.match(/[\p{L}\p{N}_]+/gu)
    if (!tokens || tokens.length === 0) return ""
    return tokens.map((token) => `"${memoryIndexTextV1(token)}"`).join(" ")
  }

  function bm25RankToScore(rank: number): number {
    const value = Math.abs(rank)
    return 1 / (1 + Math.exp(-(value - 1) * 1.5))
  }

  function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback
    return Math.max(min, Math.min(max, Math.trunc(value)))
  }

  function truncateUtf16Safe(text: string, maxChars: number): { text: string; truncated: boolean; totalChars: number } {
    const totalChars = text.length
    if (totalChars <= maxChars) return { text, truncated: false, totalChars }
    let end = maxChars
    if (end > 0) {
      const last = text.charCodeAt(end - 1)
      if (last >= 0xd800 && last <= 0xdbff) end -= 1
    }
    return { text: `${text.slice(0, end)}…`, truncated: true, totalChars }
  }

  function safeSessionTitle(title: string): string {
    const cleaned = sanitizeMemoryText(title)
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim()
    return cleaned || "Untitled session"
  }

  /**
   * Synchronize one persisted Part row into the derived `conversation_user_fts`
   * index inside the canonical Session write transaction.
   */
  export function syncPartInTransaction(
    db: Database.TxOrDb,
    input: {
      partID: string
      messageID: string
      sessionID: string
      messageData: MessageDataLike
      partData: PartData | PartDataLike
    },
  ): void {
    if (input.messageData.role !== "user") return
    db.run(sql`DELETE FROM conversation_user_fts WHERE part_id = ${input.partID}`)
    if (!isEligibleUserMessageData(input.messageData)) return
    const partData = input.partData as PartDataLike
    if (!isEligibleUserTextPartData(partData)) return
    const session = db
      .select({ projectID: SessionTable.project_id, kind: SessionTable.kind })
      .from(SessionTable)
      .where(eq(SessionTable.id, input.sessionID))
      .get()
    if (!session || session.kind === "system") return
    const sanitized = sanitizeMemoryText(partData.text)
    if (!sanitized.trim()) return
    db.run(
      sql`INSERT INTO conversation_user_fts (content, part_id, message_id, project_id) VALUES (${memoryIndexTextV1(sanitized)}, ${input.partID}, ${input.messageID}, ${session.projectID})`,
    )
  }

  function projectVisibleMessage(
    db: Database.TxOrDb,
    row: { id: string; time_created: number; data: MessageDataLike },
    maxChars: number,
    isTarget?: boolean,
  ): ContextMessage {
    const role = typeof row.data.role === "string" ? row.data.role : "unknown"
    const author = typeof row.data.author === "string" ? row.data.author : role
    const parts = db
      .select({ data: PartTable.data })
      .from(PartTable)
      .where(eq(PartTable.message_id, row.id))
      .orderBy(asc(PartTable.time_created), asc(PartTable.id))
      .all()

    const textSegments: string[] = []
    const attachments: string[] = []
    for (const part of parts) {
      const data = part.data as PartDataLike
      if (data.type === "text" && typeof data.text === "string") {
        if (role === "user" && !isEligibleUserTextPartData(data)) continue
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
      }
    }

    let toolNames: string[] | undefined
    if (role === "assistant") {
      const toolRows = db
        .select({ tool: sql<string>`json_extract(${ToolPartRequestTable.data}, '$.tool')` })
        .from(ToolPartRequestTable)
        .where(eq(ToolPartRequestTable.message_id, row.id))
        .orderBy(asc(ToolPartRequestTable.time_created), asc(ToolPartRequestTable.id))
        .all()
      const uniqueTools = [...new Set(toolRows.map((item) => item.tool).filter((name): name is string => Boolean(name)))]
      if (uniqueTools.length > 0) toolNames = uniqueTools
    }

    const sanitized = sanitizeMemoryText(textSegments.join("\n\n"))
    const bounded = truncateUtf16Safe(sanitized, maxChars)
    return {
      messageID: row.id,
      role,
      author,
      timeCreated: row.time_created,
      ...(isTarget === undefined ? {} : { isTarget }),
      text: bounded.text,
      truncated: bounded.truncated,
      totalChars: bounded.totalChars,
      ...(toolNames ? { toolNames } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    }
  }

  function visibleConversationMessageCondition() {
    return sql`COALESCE(json_extract(${MessageTable.data}, '$.summary'), 0) != 1 AND COALESCE(json_extract(${MessageTable.data}, '$.author'), '') != 'compaction'`
  }

  function loadSurroundingMessages(
    db: Database.TxOrDb,
    input: {
      sessionID: string
      anchor: { id: string; time_created: number }
      before: number
      after: number
      maxChars: number
    },
  ): {
    before: ContextMessage[]
    after: ContextMessage[]
    hasOlder: boolean
    hasNewer: boolean
  } {
    const visibleFilter = visibleConversationMessageCondition()
    const olderRows = db
      .select({ id: MessageTable.id, time_created: MessageTable.time_created, data: MessageTable.data })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, input.sessionID),
          visibleFilter,
          or(
            lt(MessageTable.time_created, input.anchor.time_created),
            and(eq(MessageTable.time_created, input.anchor.time_created), lt(MessageTable.id, input.anchor.id)),
          ),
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
          or(
            gt(MessageTable.time_created, input.anchor.time_created),
            and(eq(MessageTable.time_created, input.anchor.time_created), gt(MessageTable.id, input.anchor.id)),
          ),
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
      .map((row) => projectVisibleMessage(db, row, input.maxChars))
    const after = newerRows.slice(0, input.after).map((row) => projectVisibleMessage(db, row, input.maxChars))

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
    const query = sanitizeMemoryText(input.query)
    const ftsQuery = buildFtsQuery(query)
    if (!ftsQuery) {
      return { authority: HISTORICAL_EVIDENCE_AUTHORITY, query, results: [] }
    }

    const limit = clampInt(input.limit, DEFAULT_SEARCH_LIMIT, 1, MAX_SEARCH_LIMIT)
    const contextWindow = clampInt(input.contextWindow, DEFAULT_CONTEXT_WINDOW, 0, MAX_CONTEXT_WINDOW)
    const includeArchived = input.includeArchived ?? true
    const markers = memoryExcerptMarkers()

    const sessionFilter = input.sessionID ? sql`AND s.id = ${input.sessionID}` : sql``
    const excludeSessionFilter = input.excludeSessionID ? sql`AND s.id != ${input.excludeSessionID}` : sql``
    const archivedFilter = includeArchived ? sql`` : sql`AND s.time_archived IS NULL`

    const results = Database.use((db) => {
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
          JOIN part p ON p.id = conversation_user_fts.part_id
          JOIN message m ON m.id = conversation_user_fts.message_id
          JOIN session s ON s.id = m.session_id
          WHERE conversation_user_fts MATCH ${ftsQuery}
            AND conversation_user_fts.project_id = ${input.projectId}
            AND s.project_id = ${input.projectId}
            AND s.kind != 'system'
            AND ${sessionNotDeletedSql(sql.raw("s.id"))}
            AND json_extract(m.data, '$.role') = 'user'
            AND json_extract(m.data, '$.author') = 'user'
            AND json_extract(m.data, '$.copySources') IS NULL
            AND json_extract(p.data, '$.type') = 'text'
            AND json_type(p.data, '$.text') = 'text'
            AND (json_extract(p.data, '$.kind') IS NULL OR json_extract(p.data, '$.kind') = 'user_content')
            AND (json_extract(p.data, '$.source') IS NULL OR json_extract(p.data, '$.source') = 'user')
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
          (
            SELECT highlight(conversation_user_fts, 0, ${markers.start}, ${markers.end})
            FROM conversation_user_fts
            WHERE conversation_user_fts MATCH ${ftsQuery}
              AND conversation_user_fts.rowid = hit.fts_rowid
          ) AS highlighted
        FROM top_hits hit
        JOIN part p ON p.id = hit.part_id
        JOIN session s ON s.id = hit.session_id
        ORDER BY hit.rank, hit.time_created DESC, hit.message_id DESC
      `)

      return rows.map((row): SearchResultItem => {
        const sanitized = sanitizeMemoryText(row.text)
        const excerpt = memorySourceExcerpt(sanitized, row.highlighted, markers)
        const surrounding =
          contextWindow > 0
            ? loadSurroundingMessages(db, {
                sessionID: row.session_id,
                anchor: { id: row.message_id, time_created: row.time_created },
                before: contextWindow,
                after: contextWindow,
                maxChars: SEARCH_CONTEXT_MAX_CHARS,
              })
            : { before: [], after: [], hasOlder: false, hasNewer: false }
        return {
          sessionID: row.session_id,
          sessionTitle: safeSessionTitle(row.session_title),
          sessionKind: row.session_kind,
          sessionArchived: row.time_archived !== null,
          messageID: row.message_id,
          partID: row.part_id,
          timeCreated: row.time_created,
          score: Number(bm25RankToScore(row.rank).toFixed(4)),
          excerpt,
          citation: `history:${row.session_id}/${row.message_id}`,
          context: {
            before: surrounding.before,
            after: surrounding.after,
          },
        }
      })
    })

    log.info("historical conversation search", {
      projectId: input.projectId,
      query,
      found: results.length,
      contextWindow,
      includeArchived,
    })

    return {
      authority: HISTORICAL_EVIDENCE_AUTHORITY,
      query,
      results,
    }
  }

  export function readContext(input: {
    projectId: string
    sessionID: string
    messageID: string
    before?: number
    after?: number
    maxCharsPerMessage?: number
  }): ContextResponse | null {
    const before = clampInt(input.before, DEFAULT_READ_BEFORE, 0, MAX_READ_NEIGHBORS)
    const after = clampInt(input.after, DEFAULT_READ_AFTER, 0, MAX_READ_NEIGHBORS)
    const maxCharsPerMessage = clampInt(
      input.maxCharsPerMessage,
      DEFAULT_READ_MAX_CHARS,
      MIN_READ_MAX_CHARS,
      MAX_READ_MAX_CHARS,
    )

    return Database.use((db) => {
      const session = db
        .select({
          id: SessionTable.id,
          title: SessionTable.title,
          kind: SessionTable.kind,
          time_archived: SessionTable.time_archived,
          time_created: SessionTable.time_created,
          time_updated: SessionTable.time_updated,
        })
        .from(SessionTable)
        .where(
          and(
            eq(SessionTable.id, input.sessionID),
            eq(SessionTable.project_id, input.projectId),
            sql`${SessionTable.kind} != 'system'`,
            sessionNotDeletedSql(SessionTable.id),
          ),
        )
        .get()
      if (!session) return null

      const target = db
        .select({ id: MessageTable.id, time_created: MessageTable.time_created, data: MessageTable.data })
        .from(MessageTable)
        .where(
          and(
            eq(MessageTable.id, input.messageID),
            eq(MessageTable.session_id, session.id),
            visibleConversationMessageCondition(),
          ),
        )
        .get()
      if (!target) return null

      const surrounding = loadSurroundingMessages(db, {
        sessionID: session.id,
        anchor: { id: target.id, time_created: target.time_created },
        before,
        after,
        maxChars: maxCharsPerMessage,
      })

      const targetMessage = projectVisibleMessage(db, target, maxCharsPerMessage, true)
      const messages = [...surrounding.before, targetMessage, ...surrounding.after]

      return {
        authority: HISTORICAL_EVIDENCE_AUTHORITY,
        session: {
          id: session.id,
          title: safeSessionTitle(session.title),
          kind: session.kind,
          archived: session.time_archived !== null,
          timeCreated: session.time_created,
          timeUpdated: session.time_updated,
        },
        targetMessageID: target.id,
        hasOlder: surrounding.hasOlder,
        hasNewer: surrounding.hasNewer,
        oldestMessageID: messages[0]?.messageID ?? null,
        newestMessageID: messages.at(-1)?.messageID ?? null,
        messages,
      }
    })
  }
}
