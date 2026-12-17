import z from "zod"
import { Identifier } from "../id/id"
import { Database, NotFoundError, and, desc, eq, getColumns, inArray, isNull, lt, lte, or, sql } from "@/storage/db"
import { MessageTable, PartTable, ToolPartOutcomeTable, ToolPartRequestTable } from "./session.sql"
import { fn } from "@/util/fn"
import { Bus } from "@/bus"
import { compareTimelineOrderKeys, requireTimelineEntityOrderKey, timelineMessageOrderKey, timelineOrderKey } from "@/timeline/order"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { Message } from "./message"
import { VISIBLE_PART_TYPE } from "./part-types"
import { projectToolPartInTransaction, projectToolPartsInTransaction, type CopiedToolFacts } from "./tool-part-facts"
import {
  CONVERSATION_AGENT_ACTIVITY_LIMIT,
  projectConversationAgentActivityPart,
  type ConversationAgentActivityItem,
} from "@opencorvus-ai/transport-protocol"

function persistedPartCorruption(row: typeof PartTable.$inferSelect, sessionID: string, error: z.ZodError): Message.PartErrorPart {
  const issues = error.issues.map((issue) => ({
    path: issue.path.join(".") || "<root>",
    message: issue.message,
  }))
  const issueText = issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")
  const data: Record<string, unknown> =
    row.data && typeof row.data === "object" && !Array.isArray(row.data) ? row.data : {}
  return {
    id: row.id,
    sessionID,
    messageID: row.message_id,
    orderKey: timelineOrderKey({
      domain: "part",
      time: row.time_created,
      id: row.id,
    }),
    type: "part-error",
    title: "Persisted message part is corrupt",
    message: `Persisted part ${row.id} violates Message.VisiblePart: ${issueText}`,
    issues,
    ...(typeof data.type === "string" ? { originalType: data.type } : {}),
    ...(typeof data.tool === "string" ? { originalTool: data.tool } : {}),
  }
}

function persistedPart(
  db: Database.TxOrDb,
  row: typeof PartTable.$inferSelect,
  knownSessionID?: string,
): Message.Part {
  const sessionID = knownSessionID || db.select({ sessionID: MessageTable.session_id }).from(MessageTable)
    .where(eq(MessageTable.id, row.message_id)).get()?.sessionID
  if (!sessionID) throw new Error(`Part ${row.id} has no parent Message`)
  const part = {
    ...row.data,
    id: row.id,
    sessionID,
    messageID: row.message_id,
    orderKey: timelineOrderKey({
      domain: "part",
      time: row.time_created,
      id: row.id,
    }),
  }
  const parsed = Message.VisiblePart.safeParse(part)
  if (!parsed.success) {
    return persistedPartCorruption(row, sessionID, parsed.error)
  }
  return parsed.data
}

type LoadedPartRow =
  | { kind: "part"; row: typeof PartTable.$inferSelect }
  | { kind: "tool"; row: typeof ToolPartRequestTable.$inferSelect }

type ConversationActivityQueryRow = {
  executionID: string
  sessionID: string
  id: string
  message_id: string
  time_created: number
  time_updated?: number
  data: unknown
}

type ConversationActivityQueryScope = {
  executionID: string
  sessionID: string
  inputMessageID?: string
  cursor?: { timeCreated: number; id: string }
}

type ConversationActivityMessageScope = {
  executionID: string
  sessionID: string
  messageID: string
}

const CONVERSATION_ACTIVITY_QUERY_SCOPE_CHUNK_SIZE = 64
const MESSAGE_STORE_QUERY_CHUNK_SIZE = 200

function conversationActivityChunks<T>(items: T[]): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += CONVERSATION_ACTIVITY_QUERY_SCOPE_CHUNK_SIZE) {
    chunks.push(items.slice(index, index + CONVERSATION_ACTIVITY_QUERY_SCOPE_CHUNK_SIZE))
  }
  return chunks
}

function loadPartRows(db: Database.TxOrDb, messageIDs: readonly string[], partIDs?: string[]): LoadedPartRow[] {
  if (messageIDs.length === 0 || partIDs?.length === 0) return []
  const parts: LoadedPartRow[] = []
  const tools: LoadedPartRow[] = []
  for (let index = 0; index < messageIDs.length; index += MESSAGE_STORE_QUERY_CHUNK_SIZE) {
    const chunk = messageIDs.slice(index, index + MESSAGE_STORE_QUERY_CHUNK_SIZE)
    for (const row of db.select().from(PartTable).where(and(
      inArray(PartTable.message_id, chunk),
      partIDs && inArray(PartTable.id, partIDs),
    )).all()) {
      parts.push({ kind: "part", row })
    }
    for (const row of db.select().from(ToolPartRequestTable).where(and(
      inArray(ToolPartRequestTable.message_id, chunk),
      partIDs && inArray(ToolPartRequestTable.id, partIDs),
    )).all()) {
      tools.push({ kind: "tool", row })
    }
  }
  return [...parts, ...tools].sort((left, right) =>
    compareCanonicalStrings(left.row.message_id, right.row.message_id) ||
    left.row.time_created - right.row.time_created ||
    compareCanonicalStrings(left.row.id, right.row.id),
  )
}

function orderedToolPart(
  row: typeof ToolPartRequestTable.$inferSelect,
  part: Message.ToolPart | undefined,
): Message.ToolPart {
  if (!part) throw new Error(`Tool request Part ${row.id} could not be projected`)
  return { ...part, orderKey: timelineOrderKey({ domain: "part", time: row.time_created, id: row.id }) }
}

function resolveSessionIDsForMessageIDs(
  db: Database.TxOrDb,
  messageIDs: readonly string[],
  knownSessionIDByMessageID?: ReadonlyMap<string, string>,
): Map<string, string> {
  const sessionIDByMessageID = new Map<string, string>(knownSessionIDByMessageID)
  const missing: string[] = []
  const seen = new Set<string>()
  for (const id of messageIDs) {
    if (!sessionIDByMessageID.has(id) && !seen.has(id)) {
      seen.add(id)
      missing.push(id)
    }
  }
  for (let index = 0; index < missing.length; index += MESSAGE_STORE_QUERY_CHUNK_SIZE) {
    const chunk = missing.slice(index, index + MESSAGE_STORE_QUERY_CHUNK_SIZE)
    const rows = db
      .select({ id: MessageTable.id, sessionID: MessageTable.session_id })
      .from(MessageTable)
      .where(inArray(MessageTable.id, chunk))
      .all()
    for (const row of rows) {
      sessionIDByMessageID.set(row.id, row.sessionID)
    }
  }
  return sessionIDByMessageID
}

function partsByMessageIDsInTransaction(
  db: Database.TxOrDb,
  messageIDs: readonly string[],
  knownSessionIDByMessageID?: ReadonlyMap<string, string>,
  options?: { copies?: Map<string, CopiedToolFacts>; partIDs?: string[] },
): Map<string, Message.Part[]> {
  const result = new Map<string, Message.Part[]>()
  if (messageIDs.length === 0) return result
  const loadedRows = loadPartRows(db, messageIDs, options?.partIDs)
  if (loadedRows.length === 0) return result

  const sessionIDByMessageID = resolveSessionIDsForMessageIDs(
    db,
    loadedRows.map((entry) => entry.row.message_id),
    knownSessionIDByMessageID,
  )
  const toolRows = loadedRows
    .filter((entry): entry is Extract<LoadedPartRow, { kind: "tool" }> => entry.kind === "tool")
    .map((entry) => entry.row)
  const { parts: projectedTools } = projectToolPartsInTransaction(db, toolRows, sessionIDByMessageID, options?.copies)

  for (const loaded of loadedRows) {
    const part: Message.Part =
      loaded.kind === "part"
        ? persistedPart(db, loaded.row, sessionIDByMessageID.get(loaded.row.message_id))
        : orderedToolPart(loaded.row, projectedTools.get(loaded.row.id))
    const list = result.get(loaded.row.message_id)
    if (list) list.push(part)
    else result.set(loaded.row.message_id, [part])
  }
  return result
}

function partsByMessageIDs(
  messageIDs: readonly string[],
  knownSessionIDByMessageID?: ReadonlyMap<string, string>,
): Map<string, Message.Part[]> {
  if (messageIDs.length === 0) return new Map()
  return Database.use((db) => partsByMessageIDsInTransaction(db, messageIDs, knownSessionIDByMessageID))
}

function conversationActivityMessageScopes(
  scopes: ConversationActivityQueryScope[],
): ConversationActivityMessageScope[] {
  if (scopes.length === 0) return []
  return Database.use((db) => conversationActivityChunks(scopes).flatMap((chunk) => {
    const requestedScopes = sql.join(
      chunk.map((scope) => sql`(${scope.executionID}, ${scope.sessionID}, ${scope.inputMessageID ?? null})`),
      sql`, `,
    )
    return db.all<ConversationActivityMessageScope>(sql`
      WITH requested_scope(execution_id, session_id, input_message_id) AS (
        VALUES ${requestedScopes}
      )
      SELECT
        scope.execution_id AS executionID,
        scope.session_id AS sessionID,
        m.id AS messageID
      FROM requested_scope scope
      JOIN message m ON m.session_id = scope.session_id
      WHERE json_extract(m.data, '$.role') = 'assistant'
        AND (scope.input_message_id IS NULL OR json_extract(m.data, '$.parentID') = scope.input_message_id)
      ORDER BY scope.execution_id, m.time_created, m.id
    `)
  }))
}

function conversationActivityRowsPage(input: {
  scopes: ConversationActivityQueryScope[]
  messagesByExecution: Map<string, ConversationActivityMessageScope[]>
  type: string
  beforeOrAt?: number | null
}): ConversationActivityQueryRow[] {
  if (input.scopes.length === 0) return []
  const requestedParts = input.scopes.flatMap((scope) =>
    (input.messagesByExecution.get(scope.executionID) ?? []).map((message) => ({ scope, message })),
  )
  if (requestedParts.length === 0) return []
  const rows = Database.use((db) => conversationActivityChunks(requestedParts).flatMap((chunk) => {
    const requestedScopes = sql.join(
      chunk.map(({ scope, message }) => sql`(
        ${message.executionID},
        ${message.sessionID},
        ${message.messageID},
        ${scope.cursor?.timeCreated ?? null},
        ${scope.cursor?.id ?? null}
      )`),
      sql`, `,
    )
    const rewind = typeof input.beforeOrAt === "number" ? sql`AND p.time_created <= ${input.beforeOrAt}` : sql.empty()
    const source = input.type === VISIBLE_PART_TYPE.tool
      ? sql`
          SELECT
            scope.execution_id,
            scope.session_id,
            p.id,
            p.message_id,
            p.time_created,
            NULL AS time_updated,
            p.data,
            ROW_NUMBER() OVER (
              PARTITION BY scope.execution_id
              ORDER BY p.time_created DESC, p.id DESC
            ) AS page_rank
          FROM requested_scope scope
          JOIN tool_part_request p ON p.message_id = scope.message_id
          WHERE 1 = 1
            ${rewind}
            AND (
              scope.cursor_time IS NULL OR
              p.time_created < scope.cursor_time OR
              (p.time_created = scope.cursor_time AND p.id < scope.cursor_id)
            )
        `
      : sql`
          SELECT
            scope.execution_id,
            scope.session_id,
            p.id,
            p.message_id,
            p.time_created,
            p.time_updated,
            p.data,
            ROW_NUMBER() OVER (
              PARTITION BY scope.execution_id
              ORDER BY p.time_created DESC, p.id DESC
            ) AS page_rank
          FROM requested_scope scope
          JOIN part p ON p.message_id = scope.message_id
          WHERE json_extract(p.data, '$.type') = ${input.type}
            ${rewind}
            AND (
              scope.cursor_time IS NULL OR
              p.time_created < scope.cursor_time OR
              (p.time_created = scope.cursor_time AND p.id < scope.cursor_id)
            )
        `
    return db.all<ConversationActivityQueryRow>(sql`
      WITH requested_scope(execution_id, session_id, message_id, cursor_time, cursor_id) AS (
        VALUES ${requestedScopes}
      ), ranked AS (${source})
      SELECT
        execution_id AS executionID,
        session_id AS sessionID,
        id,
        message_id,
        time_created,
        time_updated,
        data
      FROM ranked
      WHERE page_rank <= ${CONVERSATION_AGENT_ACTIVITY_LIMIT}
      ORDER BY execution_id, time_created DESC, id DESC
    `)
  }))
  const rowsByExecution = new Map<string, ConversationActivityQueryRow[]>()
  for (const row of rows) {
    const group = rowsByExecution.get(row.executionID)
    if (group) group.push(row)
    else rowsByExecution.set(row.executionID, [row])
  }
  return [...rowsByExecution.values()].flatMap((group) => group
    .sort((left, right) => right.time_created - left.time_created || compareCanonicalStrings(right.id, left.id))
    .slice(0, CONVERSATION_AGENT_ACTIVITY_LIMIT))
}

function projectConversationActivityRows(
  rows: ConversationActivityQueryRow[],
  type: string,
): Array<{ executionID: string; activity: ConversationAgentActivityItem | null }> {
  if (rows.length === 0) return []
  return Database.use((db) => {
    if (type === VISIBLE_PART_TYPE.tool) {
      const parsedRows = rows.map((row) => ({
        executionID: row.executionID,
        toolRow: {
          ...row,
          data: typeof row.data === "string" ? JSON.parse(row.data) : row.data,
        } as typeof ToolPartRequestTable.$inferSelect,
      }))
      const sessionIDByMessageID = new Map(rows.map((row) => [row.message_id, row.sessionID]))
      const { parts: projectedTools } = projectToolPartsInTransaction(
        db,
        parsedRows.map((entry) => entry.toolRow),
        sessionIDByMessageID,
      )
      return parsedRows.map(({ executionID, toolRow }) => ({
        executionID,
        activity: projectConversationAgentActivityPart(orderedToolPart(toolRow, projectedTools.get(toolRow.id))),
      }))
    }
    return rows.map((row) => {
      const data = typeof row.data === "string" ? JSON.parse(row.data) : row.data
      const part = persistedPart(db, { ...row, data } as typeof PartTable.$inferSelect, row.sessionID)
      return {
        executionID: row.executionID,
        activity: part ? projectConversationAgentActivityPart(part) : null,
      }
    })
  })
}

export namespace MessageStore {
  export function messageWithPersistedCreated(msg: Message.Info, timeCreated: number): Message.VisibleInfo {
    const persisted = {
      ...msg,
      time: {
        ...msg.time,
        created: timeCreated,
      },
    } as Message.Info
    const orderKey = timelineMessageOrderKey({ info: persisted })
    if (typeof msg.orderKey === "string" && msg.orderKey.length > 0 && msg.orderKey !== orderKey) {
      throw new Error(
        `Session.updateMessage: message ${msg.id} orderKey drift between payload and persisted row: payload=${msg.orderKey}, persisted=${orderKey}, payloadCreated=${msg.time.created}, persistedCreated=${timeCreated}`,
      )
    }
    return { ...persisted, orderKey } as Message.VisibleInfo
  }

  /** Keep missing and foreign IDs distinguishable for the caller's admission checks. */
  export function inputRowsByIDInTransaction(db: Database.TxOrDb, ids: readonly string[]) {
    const rows = db
      .select({ id: MessageTable.id, data: MessageTable.data, sessionID: MessageTable.session_id, timeCreated: MessageTable.time_created })
      .from(MessageTable)
      .where(sql`${MessageTable.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`)
      .all()
    return new Map(rows.map(row => [row.id, row]))
  }

  /** Both reply acceptance and explicit retirement remove only the queue marker. */
  export function clearPendingDeliveryInTransaction(
    db: Database.TxOrDb,
    input: Message.User,
    row: { data: typeof MessageTable.$inferSelect.data; timeCreated: number },
  ) {
    Database.requireActiveTransaction("MessageStore.clearPendingDeliveryInTransaction")
    if (input.pendingDelivery !== true) return
    const delivered = { ...input }
    delete delivered.pendingDelivery
    const persisted = messageWithPersistedCreated(delivered, row.timeCreated)
    // Preserve the stored authored payload byte-for-field: schema parsing
    // supplies validation and the visible event projection, but must not
    // strip historical extension fields while consuming this one marker.
    const { pendingDelivery: _pendingDelivery, ...data } = row.data as typeof row.data & {
      pendingDelivery?: boolean
    }
    db.update(MessageTable).set({ data }).where(eq(MessageTable.id, input.id)).run()
    Bus.publishOwnedInTransaction(Message.Event.Updated, { info: persisted })
  }

  /** Fork history belongs to its source, even if the copy carries a queue marker. */
  function pendingInput(sessionID: string) {
    return and(
      eq(MessageTable.session_id, sessionID),
      sql`json_extract(${MessageTable.data}, '$.pendingDelivery') = 1`,
      sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
      sql`json_type(${MessageTable.data}, '$.copySources') IS NULL`,
    )
  }

  /** Search from the tail, including arrivals older than the last assistant. */
  export function hasPendingInput(sessionID: string): boolean {
    return Database.use(db => db.select({ id: MessageTable.id }).from(MessageTable)
      .where(pendingInput(sessionID)).orderBy(desc(MessageTable.time_created)).limit(1).get() !== undefined)
  }

  export function pendingInputCount(sessionID: string): number {
    return Database.use(db => db.select({ count: sql<number>`count(*)` }).from(MessageTable)
      .where(pendingInput(sessionID)).get()?.count ?? 0)
  }

  /** Same order as stream(), without hydrating message bodies or loading the page of parts. */
  export function latestPosition(sessionID: string, role?: Message.Info["role"], options?: { localOnly?: boolean }) {
    return Database.use((db) =>
      db
        .select({ id: MessageTable.id, timeCreated: MessageTable.time_created })
        .from(MessageTable)
        .where(and(
          eq(MessageTable.session_id, sessionID),
          role === undefined ? undefined : sql`json_extract(${MessageTable.data}, '$.role') = ${role}`,
          options?.localOnly ? sql`json_type(${MessageTable.data}, '$.copySources') IS NULL` : undefined,
        ))
        .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
        .limit(1)
        .get(),
    )
  }

  export function hasUserMessageAfter(sessionID: string, afterOrderKey: string): boolean {
    const key = afterOrderKey.trim()
    const after = key ? requireTimelineEntityOrderKey(key, "message", null) : undefined
    // Use the same binary tie-break as stream(), even for imported message IDs.
    return Database.use(db => db.select({ id: MessageTable.id }).from(MessageTable)
      .where(and(
        eq(MessageTable.session_id, sessionID),
        after && sql`(${MessageTable.time_created}, ${MessageTable.id}) > (${after.timeCreated}, ${after.id})`,
        sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
      )).limit(1).get() !== undefined)
  }

  export async function earliestInSession(input: { sessionID: string; limit: number }): Promise<Message.WithParts[]> {
    const rows = Database.use((db) =>
      db
        .select({ id: MessageTable.id })
        .from(MessageTable)
        .where(eq(MessageTable.session_id, input.sessionID))
        .orderBy(MessageTable.time_created, MessageTable.id)
        .limit(Math.max(1, Math.floor(input.limit)))
        .all(),
    )
    return byIDs({ sessionID: input.sessionID, messageIDs: rows.map((row) => row.id) })
  }

  /** An explicit Part selection keeps message metadata and projects only the named Parts. */
  export async function byIDs(input: { sessionID: string; messageIDs: string[]; partIDs?: string[] }): Promise<Message.WithParts[]> {
    const messageIDs = [...new Set(input.messageIDs)]
    if (messageIDs.length === 0) return []
    return Database.use(db => {
      // Drive primary-key lookups from the requested IDs, even in long Sessions.
      // SQLite must break timestamp ties in the same order as stream().
      const rows = db.select(getColumns(MessageTable))
        .from(sql`json_each(${JSON.stringify(messageIDs)}) as requested`)
        .crossJoin(MessageTable)
        .where(and(eq(MessageTable.id, sql`requested.value`), eq(MessageTable.session_id, input.sessionID)))
        .orderBy(MessageTable.time_created, MessageTable.id)
        .all()
      const parts = partsByMessageIDsInTransaction(
        db, rows.map(row => row.id), new Map(rows.map(row => [row.id, row.session_id])), { partIDs: input.partIDs },
      )
      return rows.map(row => ({
        info: { ...row.data, id: row.id, sessionID: row.session_id } as Message.Info,
        parts: parts.get(row.id) ?? [],
      }))
    })
  }

  export function forkSnapshot(db: Database.TxOrDb, sessionID: string) {
    const rows = db.select().from(MessageTable).where(eq(MessageTable.session_id, sessionID))
      .orderBy(MessageTable.time_created, MessageTable.id).all()
    const tools = new Map<string, CopiedToolFacts>()
    const parts = partsByMessageIDsInTransaction(
      db, rows.map((row) => row.id), new Map(rows.map((row) => [row.id, sessionID])), { copies: tools },
    )
    const messages = rows.map((row) => ({
      info: { ...row.data, id: row.id, sessionID } as Message.Info,
      parts: parts.get(row.id) ?? [],
    }))
    return { messages, tools }
  }

  export const stream = fn(Identifier.schema("session"), async function* (sessionID) {
    const size = 50
    let cursor: { timeCreated: number; id: string } | undefined
    while (true) {
      const conditions = [eq(MessageTable.session_id, sessionID)]
      if (cursor) {
        conditions.push(
          or(
            lt(MessageTable.time_created, cursor.timeCreated),
            and(eq(MessageTable.time_created, cursor.timeCreated), lt(MessageTable.id, cursor.id)),
          )!,
        )
      }
      const rows = Database.use((db) =>
        db
          .select()
          .from(MessageTable)
          .where(and(...conditions))
          .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
          .limit(size)
          .all(),
      )
      if (rows.length === 0) break

      const ids = rows.map((row) => row.id)
      const partsByMessage = partsByMessageIDs(ids, new Map(rows.map((row) => [row.id, row.session_id])))

      for (const row of rows) {
        const info = { ...row.data, id: row.id, sessionID: row.session_id } as Message.Info
        yield {
          info,
          parts: partsByMessage.get(row.id) ?? [],
        }
      }

      const last = rows.at(-1)!
      cursor = { timeCreated: last.time_created, id: last.id }
      if (rows.length < size) break
    }
  })

  export const latestAcrossSessions = fn(
    z.object({
      sessionIDs: z.array(Identifier.schema("session")),
      limit: z.number().int().positive(),
    }),
    async (input) => {
      const sessionIDs = [...new Set(input.sessionIDs)]
      if (sessionIDs.length === 0) return [] as Message.WithParts[]
      const rows = Database.use((db) =>
        db
          .select()
          .from(MessageTable)
          .where(inArray(MessageTable.session_id, sessionIDs))
          .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
          .limit(input.limit)
          .all(),
      )
      const ids = rows.map((row) => row.id)
      const partsByMessage = partsByMessageIDs(ids, new Map(rows.map((row) => [row.id, row.session_id])))
      return rows
        .map((row) => ({
          info: { ...row.data, id: row.id, sessionID: row.session_id } as Message.Info,
          parts: partsByMessage.get(row.id) ?? [],
        }))
        .reverse()
    },
  )

  export const latestAcrossSessionsBefore = fn(
    z.object({
      sessionIDs: z.array(Identifier.schema("session")),
      before: z.number().positive(),
      beforeID: Identifier.schema("message").optional(),
      limit: z.number().int().positive(),
    }),
    async (input) => {
      const sessionIDs = [...new Set(input.sessionIDs)]
      if (sessionIDs.length === 0) return [] as Message.WithParts[]
      const before = input.beforeID
        ? or(
            lt(MessageTable.time_created, input.before),
            and(eq(MessageTable.time_created, input.before), lt(MessageTable.id, input.beforeID)),
          )
        : lt(MessageTable.time_created, input.before)
      const rows = Database.use((db) =>
        db
          .select()
          .from(MessageTable)
          .where(and(inArray(MessageTable.session_id, sessionIDs), before))
          .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
          .limit(input.limit)
          .all(),
      )
      const ids = rows.map((row) => row.id)
      const partsByMessage = partsByMessageIDs(ids, new Map(rows.map((row) => [row.id, row.session_id])))
      return rows
        .map((row) => ({
          info: { ...row.data, id: row.id, sessionID: row.session_id } as Message.Info,
          parts: partsByMessage.get(row.id) ?? [],
        }))
        .reverse()
    },
  )

  /** Load a compact latest-part projection for every requested execution
   * occurrence. A physical Session may serve multiple turns, so the persisted
   * query selects assistant Messages parented to the authoritative input before
   * applying the activity limit. The input remains in the transcript/context.
   * Sessions without an execution lifecycle use their explicit precommit scope. */
  export async function latestConversationAgentActivityByExecution(input: {
    executions: Array<{ sessionID: string; inputMessageID?: string }>
    beforeOrAt?: number | null
  }): Promise<Map<string, ConversationAgentActivityItem[]>> {
    const scopes = new Map<string, { sessionID: string; inputMessageID?: string }>()
    for (const execution of input.executions) {
      const sessionID = String(execution.sessionID || "").trim()
      const inputMessageID = String(execution.inputMessageID || "").trim() || undefined
      if (!sessionID) continue
      const executionID = inputMessageID ?? `precommit:${sessionID}`
      const existing = scopes.get(executionID)
      if (existing && existing.sessionID !== sessionID) {
        throw new Error(`execution activity ${executionID} spans multiple Sessions`)
      }
      scopes.set(executionID, { sessionID, inputMessageID })
    }
    const result = new Map<string, ConversationAgentActivityItem[]>()
    for (const executionID of scopes.keys()) result.set(executionID, [])
    if (scopes.size === 0) return result

    const activityTypes = [
      VISIBLE_PART_TYPE.text,
      VISIBLE_PART_TYPE.tool,
      VISIBLE_PART_TYPE.patch,
      VISIBLE_PART_TYPE.file,
      VISIBLE_PART_TYPE.partError,
      VISIBLE_PART_TYPE.sourceUrl,
      VISIBLE_PART_TYPE.sourceDocument,
      VISIBLE_PART_TYPE.sourceFile,
    ]
    const candidatesByExecution = new Map<string, ConversationAgentActivityItem[]>()
    for (const executionID of scopes.keys()) candidatesByExecution.set(executionID, [])
    const messagesByExecution = new Map<string, ConversationActivityMessageScope[]>()
    for (const message of conversationActivityMessageScopes(
      [...scopes].map(([executionID, scope]) => ({ executionID, ...scope })),
    )) {
      const group = messagesByExecution.get(message.executionID)
      if (group) group.push(message)
      else messagesByExecution.set(message.executionID, [message])
    }
    for (const type of activityTypes) {
      const projectedByExecution = new Map<string, ConversationAgentActivityItem[]>()
      let pending: ConversationActivityQueryScope[] = [...scopes].map(([executionID, scope]) => ({
        executionID,
        ...scope,
      }))
      while (pending.length > 0) {
        const rows = conversationActivityRowsPage({
          scopes: pending,
          messagesByExecution,
          type,
          beforeOrAt: input.beforeOrAt,
        })
        const rowsByExecution = new Map<string, ConversationActivityQueryRow[]>()
        for (const row of rows) {
          const group = rowsByExecution.get(row.executionID)
          if (group) group.push(row)
          else rowsByExecution.set(row.executionID, [row])
        }
        for (const projected of projectConversationActivityRows(rows, type)) {
          if (!projected.activity) continue
          const group = projectedByExecution.get(projected.executionID)
          if (group) group.push(projected.activity)
          else projectedByExecution.set(projected.executionID, [projected.activity])
        }
        const nextPending: ConversationActivityQueryScope[] = []
        for (const scope of pending) {
          const page = rowsByExecution.get(scope.executionID) ?? []
          const projected = projectedByExecution.get(scope.executionID) ?? []
          if (projected.length >= CONVERSATION_AGENT_ACTIVITY_LIMIT) continue
          const last = page.at(-1)
          if (!last || page.length < CONVERSATION_AGENT_ACTIVITY_LIMIT) continue
          nextPending.push({
            ...scope,
            cursor: { timeCreated: last.time_created, id: last.id },
          })
        }
        pending = nextPending
      }
      for (const [executionID, projected] of projectedByExecution) {
        candidatesByExecution.get(executionID)?.push(...projected.slice(0, CONVERSATION_AGENT_ACTIVITY_LIMIT))
      }
    }
    for (const executionID of scopes.keys()) {
      const activity = (candidatesByExecution.get(executionID) ?? [])
        .sort((left, right) => compareTimelineOrderKeys(left.orderKey, right.orderKey))
        .slice(-CONVERSATION_AGENT_ACTIVITY_LIMIT)
      result.set(executionID, activity)
    }
    return result
  }

  export const parts = fn(Identifier.schema("message"), async (messageID) => {
    return partsByMessageIDs([messageID]).get(messageID) ?? []
  })

  /** Read canonical Sources without hydrating unrelated Tool result bodies. */
  export function sourcePartsInTransaction(
    db: Database.TxOrDb,
    input: { sessionID: string; messageID: string },
  ): Message.SourcePart[] {
    Database.requireActiveTransaction("MessageStore.sourcePartsInTransaction")
    const parent = db.select({ id: MessageTable.id }).from(MessageTable).where(and(
      eq(MessageTable.id, input.messageID),
      eq(MessageTable.session_id, input.sessionID),
    )).get()
    if (!parent) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
    return db.select().from(PartTable).where(and(
      eq(PartTable.message_id, input.messageID),
      inArray(sql<string>`json_extract(${PartTable.data}, '$.type')`, [
        VISIBLE_PART_TYPE.sourceUrl, VISIBLE_PART_TYPE.sourceDocument, VISIBLE_PART_TYPE.sourceFile,
      ]),
    )).orderBy(PartTable.time_created, PartTable.id).all().flatMap((row) => {
      const part = persistedPart(db, row, input.sessionID)
      return part.type === "source-url" || part.type === "source-document" || part.type === "source-file"
        ? [part] : []
    })
  }

  type ToolRequestScope = { sessionID: string } & ({ messageID: string } | { inputMessageID: string })

  function messageToolRequests(db: Database.TxOrDb, input: ToolRequestScope) {
    return db.select({ request: ToolPartRequestTable }).from(ToolPartRequestTable)
      .innerJoin(MessageTable, and(
        eq(MessageTable.id, ToolPartRequestTable.message_id),
        eq(MessageTable.session_id, input.sessionID),
        "messageID" in input
          ? eq(ToolPartRequestTable.message_id, input.messageID)
          : sql`json_extract(${MessageTable.data}, '$.parentID') = ${input.inputMessageID}`,
      ))
  }

  /** Resolve the provider call inside its owning assistant message, including any durable outcome. */
  export function toolPartByCall(input: { sessionID: string; messageID: string; callID: string }) {
    return Database.use((db) => {
      const match = messageToolRequests(db, input)
        .where(eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.callID')`, input.callID)).get()
      if (match) return orderedToolPart(match.request, projectToolPartInTransaction(db, match.request, input.sessionID))
    })
  }

  /** Pending drafts are transient. Only durable requests without outcomes need settlement. */
  export function openToolParts(input: ToolRequestScope): Message.ToolPart[] {
    return Database.transaction((db) => {
      const requests = messageToolRequests(db, input)
        .leftJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
        .where(isNull(ToolPartOutcomeTable.id))
        .orderBy(MessageTable.time_created, MessageTable.id, ToolPartRequestTable.time_created, ToolPartRequestTable.id)
        .all().map(row => row.request)
      const owners = new Map(requests.map((request) => [request.message_id, input.sessionID]))
      const { parts: projected } = projectToolPartsInTransaction(db, requests, owners)
      return requests.map(row => orderedToolPart(row, projected.get(row.id)))
    })
  }

  export const part = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message"),
      partID: Identifier.schema("part"),
    }),
    async (input): Promise<Message.Part> => {
      return Database.use((db) => {
        const message = db
          .select({ id: MessageTable.id })
          .from(MessageTable)
          .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
          .get()
        if (!message) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })

        const persisted = db
          .select()
          .from(PartTable)
          .where(and(eq(PartTable.id, input.partID), eq(PartTable.message_id, input.messageID)))
          .get()
        if (persisted) return persistedPart(db, persisted, input.sessionID)

        const tool = db
          .select()
          .from(ToolPartRequestTable)
          .where(and(eq(ToolPartRequestTable.id, input.partID), eq(ToolPartRequestTable.message_id, input.messageID)))
          .get()
        if (tool) return orderedToolPart(tool, projectToolPartInTransaction(db, tool, input.sessionID))

        throw new NotFoundError({
          message: `Part not found: ${input.partID} in message ${input.messageID}`,
        })
      })
    },
  )

  const messageIdentity = z.object({
    sessionID: Identifier.schema("session"),
    messageID: Identifier.schema("message"),
  })

  function readInfo(db: Database.TxOrDb, input: z.infer<typeof messageIdentity>): Message.Info {
    const row = db.select().from(MessageTable)
      .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID))).get()
    if (!row) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
    return { ...row.data, id: row.id, sessionID: row.session_id } as Message.Info
  }

  export const info = fn(messageIdentity, input => Database.use(db => readInfo(db, input)))

  export const toolInvocation = fn(messageIdentity.extend({ callID: z.string() }), input =>
    Database.transaction(db => ({
      info: readInfo(db, input),
      toolPart: toolPartByCall(input),
    })),
  )

  function read(db: Database.TxOrDb, input: z.infer<typeof messageIdentity>): Message.WithParts {
    const info = readInfo(db, input)
    const parts = partsByMessageIDsInTransaction(db, [info.id], new Map([[info.id, info.sessionID]])).get(info.id) ?? []
    return { info, parts }
  }

  export function getInTransaction(db: Database.TxOrDb, input: { sessionID: string; messageID: string }) {
    Database.requireActiveTransaction("MessageStore.getInTransaction")
    return read(db, input)
  }

  export const get = fn(messageIdentity, async input => Database.use(db => read(db, input)))
}
