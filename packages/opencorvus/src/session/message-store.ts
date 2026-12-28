import z from "zod"
import { isUserTextPart } from "@opencorvus-ai/util/conversation-history"
import { Identifier } from "../id/id"
import { Database, NotFoundError, and, desc, eq, getColumns, inArray, isNull, or, sql, type SQL } from "@/storage/db"
import { MessageTable, PartTable, ToolPartOutcomeTable, ToolPartRequestTable } from "./session.sql"
import { fn } from "@opencorvus-ai/util/fn"
import { Bus } from "@/bus"
import {
  compareTimelineText,
  requireTimelineEntityOrderKey,
  timelineMessageOrderKey,
  timelineOrderKey,
} from "@/timeline/order"
import { Message } from "./message"
import { VISIBLE_PART_TYPE } from "./part-types"
import { projectToolPartInTransaction, projectToolPartsInTransaction, type CopiedToolFacts } from "./tool-part-facts"
import {
  CONVERSATION_AGENT_ACTIVITY_LIMIT,
  projectConversationAgentActivityPart,
  type ConversationAgentActivityItem,
} from "@opencorvus-ai/transport-protocol"

function persistedPartCorruption(row: typeof PartTable.$inferSelect, sessionID: string, error: z.ZodError): Message.VisiblePart {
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
): Message.VisiblePart {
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
  messageID: string
  id: string
  timeCreated: number
  pageRank: number
}

type ConversationActivityQueryScope = {
  executionID: string
  sessionID: string
  inputMessageID?: string
  cursor?: { timeCreated: number; id: string }
}

const MESSAGE_STORE_QUERY_CHUNK_SIZE = 200

function uniquePartRow<T extends { id: string }>({ row, conflict }: { row: T; conflict: string | null }): T {
  if (conflict !== null) throw new Error(`Part ${row.id} has conflicting persisted owners`)
  return row
}

function loadPartRows(db: Database.TxOrDb, messageIDs: readonly string[], partIDs?: string[]): LoadedPartRow[] {
  if (messageIDs.length === 0 || partIDs?.length === 0) return []
  const selected = partIDs && sql`(SELECT value FROM json_each(${JSON.stringify(partIDs)}))`
  const rows: LoadedPartRow[] = []
  for (let index = 0; index < messageIDs.length; index += MESSAGE_STORE_QUERY_CHUNK_SIZE) {
    const chunk = messageIDs.slice(index, index + MESSAGE_STORE_QUERY_CHUNK_SIZE)
    // IDs are shared across the two tables, including owners outside this page.
    for (const entry of db.select({ row: PartTable, conflict: ToolPartRequestTable.id })
      .from(PartTable)
      .leftJoin(ToolPartRequestTable, eq(ToolPartRequestTable.id, PartTable.id))
      .where(and(inArray(PartTable.message_id, chunk), selected && inArray(PartTable.id, selected))).all()) {
      rows.push({ kind: "part", row: uniquePartRow(entry) })
    }
    for (const entry of db.select({ row: ToolPartRequestTable, conflict: PartTable.id })
      .from(ToolPartRequestTable)
      .leftJoin(PartTable, eq(PartTable.id, ToolPartRequestTable.id))
      .where(and(inArray(ToolPartRequestTable.message_id, chunk), selected && inArray(ToolPartRequestTable.id, selected))).all()) {
      rows.push({ kind: "tool", row: uniquePartRow(entry) })
    }
  }
  return rows.sort((left, right) =>
    compareTimelineText(left.row.message_id, right.row.message_id) ||
    left.row.time_created - right.row.time_created ||
    compareTimelineText(left.row.id, right.row.id),
  )
}

function orderedToolPart(
  row: typeof ToolPartRequestTable.$inferSelect,
  part: Message.ToolPart | undefined,
): Message.ToolPart & { orderKey: string } {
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
): Map<string, Message.VisiblePart[]> {
  const result = new Map<string, Message.VisiblePart[]>()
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
    const part =
      loaded.kind === "part"
        ? persistedPart(db, loaded.row, sessionIDByMessageID.get(loaded.row.message_id))
        : orderedToolPart(loaded.row, projectedTools.get(loaded.row.id))
    const list = result.get(loaded.row.message_id)
    if (list) list.push(part)
    else result.set(loaded.row.message_id, [part])
  }
  return result
}

function hydrateMessages(
  db: Database.TxOrDb,
  rows: (typeof MessageTable.$inferSelect)[],
  options?: { copies?: Map<string, CopiedToolFacts>; partIDs?: string[] },
) {
  const sessions = new Map(rows.map(row => [row.id, row.session_id]))
  const parts = partsByMessageIDsInTransaction(db, [...sessions.keys()], sessions, options)
  return rows.map(row => ({
    info: MessageStore.infoFromRow(row),
    parts: parts.get(row.id) ?? [],
  }))
}

const activityPartTypes = [
  VISIBLE_PART_TYPE.text,
  VISIBLE_PART_TYPE.patch,
  VISIBLE_PART_TYPE.file,
  VISIBLE_PART_TYPE.partError,
  VISIBLE_PART_TYPE.sourceUrl,
  VISIBLE_PART_TYPE.sourceDocument,
  VISIBLE_PART_TYPE.sourceFile,
]

/** Drive both Part indexes from the selected assistants. Rank only identifiers
 * and times so old tool inputs and message bodies stay out of the sort. */
function conversationActivityRowsPage(
  db: Database.TxOrDb,
  scopes: ConversationActivityQueryScope[],
  beforeOrAt?: number | null,
) {
  const requested = JSON.stringify(scopes.map(scope => [
    scope.executionID, scope.sessionID, scope.inputMessageID, scope.cursor?.timeCreated, scope.cursor?.id,
  ]))
  const rewind = beforeOrAt == null ? sql.empty() : sql`AND time_created <= ${beforeOrAt}`
  const withinPage = sql`
    p.message_id = m.message_id
    AND (m.cursor_time IS NULL OR (p.time_created, p.id) < (m.cursor_time, m.cursor_id))`
  return db.all<ConversationActivityQueryRow>(sql`
    WITH requested(execution_id, session_id, input_id, cursor_time, cursor_id) AS MATERIALIZED (
      SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(${requested})
    ),
    -- Decode the parent once per stored reply even when many turns share a Session.
    replies AS MATERIALIZED (
      SELECT id, session_id, json_extract(data, '$.parentID') AS input_id
      FROM message
      WHERE session_id IN (SELECT session_id FROM requested)
        AND json_extract(data, '$.role') = 'assistant'
        ${rewind}
    ), assistants AS MATERIALIZED (
      SELECT r.execution_id, r.session_id, m.id AS message_id, r.cursor_time, r.cursor_id
      FROM replies m JOIN requested r ON r.session_id = m.session_id AND r.input_id = m.input_id
      UNION ALL
      SELECT r.execution_id, r.session_id, m.id, r.cursor_time, r.cursor_id
      FROM replies m JOIN requested r ON r.session_id = m.session_id AND r.input_id IS NULL
    ), candidates AS (
      SELECT m.execution_id, m.session_id, m.message_id, p.id, p.time_created
      FROM assistants m CROSS JOIN part p
      WHERE ${withinPage} AND ${inArray(sql`json_extract(p.data, '$.type')`, activityPartTypes)}
      UNION ALL
      SELECT m.execution_id, m.session_id, m.message_id, p.id, p.time_created
      FROM assistants m CROSS JOIN tool_part_request p
      WHERE ${withinPage}
    ), ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY execution_id ORDER BY time_created DESC, id DESC) AS page_rank
      FROM candidates
    )
    SELECT execution_id AS executionID, session_id AS sessionID, message_id AS messageID,
           id, time_created AS timeCreated, page_rank AS pageRank
    FROM ranked
    WHERE page_rank <= ${CONVERSATION_AGENT_ACTIVITY_LIMIT}
    ORDER BY execution_id, page_rank
  `)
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

  export function hasPendingInput(sessionID: string): boolean {
    return Database.use(db => db.select({ present: sql`1` }).from(MessageTable)
      .where(pendingInput(sessionID)).limit(1).get() !== undefined)
  }

  export function pendingInputCount(sessionID: string): number {
    return Database.use(db => db.select({ count: sql<number>`count(*)` }).from(MessageTable)
      .where(pendingInput(sessionID)).get()?.count ?? 0)
  }

  // App input envelopes record interactions, not new conversation requests.
  const appParticipant = sql`(json_extract(${MessageTable.data}, '$.role') IS 'user'
    AND json_extract(${MessageTable.data}, '$.author') IS 'mcp_app'
    AND json_type(${MessageTable.data}, '$.extra.sourceArtifactID') IS 'text')`

  /** An intervening conversation turn seals its input. Other App actions can
   * interleave without multiplying the live selection for this artifact. */
  export function appContextInTransaction(db: Database.TxOrDb, sessionID: string, artifactID: string) {
    Database.requireActiveTransaction("MessageStore.appContextInTransaction")
    const session = eq(MessageTable.session_id, sessionID)
    const row = db.select().from(MessageTable).where(and(
      session, appParticipant,
      sql`json_extract(${MessageTable.data}, '$.extra.sourceArtifactID') = ${artifactID}`,
      sql`json_extract(${MessageTable.data}, '$.extra.method') = 'ui/update-model-context'`,
    )).orderBy(desc(MessageTable.time_created), desc(MessageTable.id)).limit(1).get()
    if (!row) return
    const message = fromRowInTransaction(db, row)
    const sealed = message.info.copySources !== undefined || !!db.select({ id: MessageTable.id }).from(MessageTable)
      .where(and(session, afterPosition({ id: row.id, timeCreated: row.time_created }), sql`NOT ${appParticipant}`))
      .limit(1).get()
    return { message, sealed }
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
          role === "user" ? sql`NOT ${appParticipant}` : undefined,
          options?.localOnly ? sql`json_type(${MessageTable.data}, '$.copySources') IS NULL` : undefined,
        ))
        .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
        .limit(1)
        .get(),
    )
  }

  type MessagePosition = { timeCreated: number; id: string }
  type MessageBoundary = number | MessagePosition | null

  /** SQLite's binary tie-break matches stream(), including imported message IDs. */
  export function afterPosition(position: MessagePosition) {
    return sql`(${MessageTable.time_created}, ${MessageTable.id}) > (${position.timeCreated}, ${position.id})`
  }

  export function hasUserMessageAfter(sessionID: string, afterOrderKey: string): boolean {
    const key = afterOrderKey.trim()
    const after = key ? requireTimelineEntityOrderKey(key, "message", null) : undefined
    return Database.use(db => db.select({ id: MessageTable.id }).from(MessageTable)
      .where(and(
        eq(MessageTable.session_id, sessionID),
        after && afterPosition(after),
        sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
        sql`NOT ${appParticipant}`,
      )).limit(1).get() !== undefined)
  }

  function firstInput(db: Database.TxOrDb, sessionID: string, author?: string) {
    return db.select({ id: MessageTable.id }).from(MessageTable)
      .where(and(
        eq(MessageTable.session_id, sessionID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
        author === undefined ? undefined : sql`json_extract(${MessageTable.data}, '$.author') = ${author}`,
      ))
      .orderBy(MessageTable.time_created, MessageTable.id)
      .limit(1)
  }

  export function firstHumanInputID(sessionID: string) {
    return Database.use(db => firstInput(db, sessionID, "user").get()?.id)
  }

  /** A delegated Mission can start with an agent-authored request. */
  export function openingInputText(sessionID: string) {
    return Database.use(db => {
      const opening = firstInput(db, sessionID).as("opening")
      return db.select(getColumns(PartTable)).from(opening).crossJoin(PartTable)
        .where(and(
          eq(PartTable.message_id, opening.id),
          sql`json_extract(${PartTable.data}, '$.type') = 'text'`,
        ))
        .orderBy(PartTable.time_created, PartTable.id)
        .all()
        .flatMap(row => {
          const part = persistedPart(db, row, sessionID)
          return isUserTextPart(part) ? [part.text] : []
        })
        .join("\n")
    })
  }

  type MessageSelection = { sessionID: string; messageIDs: string[]; partIDs?: string[] }

  /** Apply scope before hydration. Explicit IDs drive primary-key lookups even in long Sessions. */
  export function matching(input: { sessionID: string; condition: SQL; messageIDs?: string[]; partIDs?: string[] } |
    (MessageSelection & { condition?: SQL })) {
    const ids = input.messageIDs && [...new Set(input.messageIDs)]
    if (ids?.length === 0) return []
    return Database.readSnapshot(db => {
      const select = db.select(getColumns(MessageTable))
      const query = ids
        ? select.from(sql`json_each(${JSON.stringify(ids)}) as requested`).crossJoin(MessageTable)
        : select.from(MessageTable)
      const rows = query.where(and(
        eq(MessageTable.session_id, input.sessionID),
        ids && eq(MessageTable.id, sql`requested.value`),
        input.condition,
      )).orderBy(MessageTable.time_created, MessageTable.id).all()
      return hydrateMessages(db, rows, { partIDs: input.partIDs })
    })
  }

  /** An explicit Part selection keeps message metadata and projects only the named Parts. */
  export async function byIDs(input: MessageSelection) {
    return matching(input)
  }

  export function forkSnapshot(db: Database.TxOrDb, sessionID: string) {
    const rows = db.select().from(MessageTable).where(eq(MessageTable.session_id, sessionID))
      .orderBy(MessageTable.time_created, MessageTable.id).all()
    const tools = new Map<string, CopiedToolFacts>()
    return { messages: hydrateMessages(db, rows, { copies: tools }), tools }
  }

  /** A page and its parts share a read snapshot. Release it before yielding to callers. */
  function readPage(sessionIDs: string[], limit: number, before?: MessagePosition, beforeOrAt?: MessageBoundary) {
    return Database.transaction(db => {
      const rows = db.select().from(MessageTable)
        .where(and(
          inArray(MessageTable.session_id, sessionIDs),
          beforeOrAt == null ? undefined : typeof beforeOrAt === "number"
            ? sql`${MessageTable.time_created} <= ${beforeOrAt}`
            : sql`(${MessageTable.time_created}, ${MessageTable.id}) <= (${beforeOrAt.timeCreated}, ${beforeOrAt.id})`,
          before && sql`(${MessageTable.time_created}, ${MessageTable.id}) < (${before.timeCreated}, ${before.id})`,
        ))
        .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
        .limit(limit + 1)
        .all()
      // The extra row proves there is an older page. Load its parts only on that page.
      const hasMore = rows.length > limit
      if (hasMore) rows.pop()
      const last = hasMore ? rows.at(-1) : undefined
      return {
        messages: hydrateMessages(db, rows),
        cursor: last && { timeCreated: last.time_created, id: last.id },
      }
    })
  }

  export async function* stream(sessionID: string, beforeOrAt?: MessageBoundary): AsyncGenerator<Message.WithParts> {
    const id = Identifier.schema("session").parse(sessionID)
    let cursor: MessagePosition | undefined
    do {
      const page = readPage([id], 50, cursor, beforeOrAt)
      yield* page.messages
      cursor = page.cursor
    } while (cursor)
  }

  export const pageAcrossSessions = fn(
    z.object({
      sessionIDs: z.array(Identifier.schema("session")),
      before: z.object({ timeCreated: z.number().int().positive(), id: z.string().min(1) }).optional(),
      beforeOrAt: z.number().int().nonnegative().nullish(),
      limit: z.number().int().positive(),
    }),
    async (input) => {
      const sessionIDs = [...new Set(input.sessionIDs)]
      if (!sessionIDs.length) return { messages: [], hasMore: false }
      const { messages, cursor } = readPage(sessionIDs, input.limit, input.before, input.beforeOrAt)
      return { messages: messages.reverse(), hasMore: cursor !== undefined }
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
    const scopes = new Map<string, ConversationActivityQueryScope>()
    for (const execution of input.executions) {
      const sessionID = String(execution.sessionID || "").trim()
      const inputMessageID = String(execution.inputMessageID || "").trim() || undefined
      if (!sessionID) continue
      const executionID = inputMessageID ?? `precommit:${sessionID}`
      const existing = scopes.get(executionID)
      if (existing && existing.sessionID !== sessionID) {
        throw new Error(`execution activity ${executionID} spans multiple Sessions`)
      }
      scopes.set(executionID, { executionID, sessionID, inputMessageID })
    }
    const result = new Map<string, ConversationAgentActivityItem[]>()
    for (const executionID of scopes.keys()) result.set(executionID, [])
    if (!scopes.size) return result
    Database.readSnapshot(db => {
      let pending = [...scopes.values()]
      while (pending.length) {
        const rows = conversationActivityRowsPage(db, pending, input.beforeOrAt)
        const owners = new Map(rows.map(row => [row.messageID, row.sessionID]))
        const parts = partsByMessageIDsInTransaction(db, [...owners.keys()], owners, {
          partIDs: rows.map(row => row.id),
        })
        const visible = new Map<string, ConversationAgentActivityItem>()
        for (const group of parts.values()) {
          for (const part of group) {
            const item = projectConversationAgentActivityPart(part)
            if (item) visible.set(part.id, item)
          }
        }

        // Blank or otherwise non-displayable Parts still advance the physical cursor.
        pending = []
        for (const row of rows) {
          const activity = result.get(row.executionID)!
          if (activity.length >= CONVERSATION_AGENT_ACTIVITY_LIMIT) continue
          const item = visible.get(row.id)
          if (item) activity.push(item)
          if (row.pageRank === CONVERSATION_AGENT_ACTIVITY_LIMIT && activity.length < CONVERSATION_AGENT_ACTIVITY_LIMIT) {
            pending.push({ ...scopes.get(row.executionID)!, cursor: { timeCreated: row.timeCreated, id: row.id } })
          }
        }
      }
    })
    for (const activity of result.values()) activity.reverse()
    return result
  }

  /** Stop hooks and memory citations need the persisted reply text in timeline order. */
  export function textParts(message: Pick<Message.Assistant, "id" | "sessionID">): Message.TextPart[] {
    return Database.use(db => db.select({ row: PartTable, conflict: ToolPartRequestTable.id })
      .from(PartTable)
      .innerJoin(MessageTable, eq(MessageTable.id, PartTable.message_id))
      .leftJoin(ToolPartRequestTable, eq(ToolPartRequestTable.id, PartTable.id))
      .where(and(
        eq(PartTable.message_id, message.id),
        eq(MessageTable.session_id, message.sessionID),
        eq(sql<string>`json_extract(${PartTable.data}, '$.type')`, VISIBLE_PART_TYPE.text),
      ))
      .orderBy(PartTable.time_created, PartTable.id).all().flatMap(entry => {
        const part = persistedPart(db, uniquePartRow(entry), message.sessionID)
        return part.type === "text" ? [part] : []
      }))
  }

  export const parts = fn(Identifier.schema("message"), async (messageID): Promise<Message.Part[]> => {
    return Database.transaction(db => partsByMessageIDsInTransaction(db, [messageID]).get(messageID) ?? [])
  })

  /** Read canonical Sources without hydrating unrelated Tool result bodies. */
  export function sourcePartsInTransaction(
    db: Database.TxOrDb,
    input: { sessionID: string; messageID: string },
    sourceIDs?: readonly string[],
  ): Message.SourcePart[] {
    Database.requireActiveTransaction("MessageStore.sourcePartsInTransaction")
    const parent = db.select({ id: MessageTable.id }).from(MessageTable).where(and(
      eq(MessageTable.id, input.messageID),
      eq(MessageTable.session_id, input.sessionID),
    )).get()
    if (!parent) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
    if (sourceIDs?.length === 0) return []
    return db.select().from(PartTable).where(and(
      eq(PartTable.message_id, input.messageID),
      sourceIDs && sql`json_extract(${PartTable.data}, '$.sourceId') IN (SELECT value FROM json_each(${JSON.stringify(sourceIDs)}))`,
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
    return db.select({ row: ToolPartRequestTable, conflict: PartTable.id }).from(ToolPartRequestTable)
      .leftJoin(PartTable, eq(PartTable.id, ToolPartRequestTable.id))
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
    return Database.readSnapshot(db => {
      const match = messageToolRequests(db, input)
        .where(eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.callID')`, input.callID)).get()
      if (!match) return
      const request = uniquePartRow(match)
      return orderedToolPart(request, projectToolPartInTransaction(db, request, input.sessionID))
    })
  }

  type ToolSelection = { tool?: string; includeOpen?: boolean }

  function orderedToolParts(input: ToolRequestScope, selection: "open" | ToolSelection) {
    return Database.readSnapshot(db => {
      const query = messageToolRequests(db, input)
      const assistant = selection === "open" ? undefined : sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`
      const tool = selection === "open" || selection.tool === undefined
        ? undefined : sql`json_extract(${ToolPartRequestTable.data}, '$.tool') = ${selection.tool}`
      const selected = selection === "open" || (tool && selection.includeOpen)
        ? query.leftJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
            .where(and(assistant, or(tool, isNull(ToolPartOutcomeTable.id))))
        : query.where(and(assistant, tool))
      const requests = selected
        .orderBy(MessageTable.time_created, MessageTable.id, ToolPartRequestTable.time_created, ToolPartRequestTable.id)
        .all().map(uniquePartRow)
      const owners = new Map(requests.map((request) => [request.message_id, input.sessionID]))
      const { parts: projected } = projectToolPartsInTransaction(db, requests, owners)
      return requests.map(row => orderedToolPart(row, projected.get(row.id)))
    })
  }

  /** Pending drafts are transient. Only durable requests without outcomes need settlement. */
  export function openToolParts(input: ToolRequestScope): Message.ToolPart[] {
    return orderedToolParts(input, "open")
  }

  export function occurrenceToolParts({ sessionID, inputMessageID, ...selection }: {
    sessionID: string
    inputMessageID: string
  } & ToolSelection) {
    return orderedToolParts({ sessionID, inputMessageID }, selection)
  }

  export const part = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message"),
      partID: Identifier.schema("part"),
    }),
    async (input): Promise<Message.Part> => {
      return Database.transaction((db) => {
        const message = db
          .select({ id: MessageTable.id })
          .from(MessageTable)
          .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
          .get()
        if (!message) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })

        const [part] = partsByMessageIDsInTransaction(
          db, [input.messageID], new Map([[input.messageID, input.sessionID]]), { partIDs: [input.partID] },
        ).get(input.messageID) ?? []
        if (part) return part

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

  export function infoFromRow(row: typeof MessageTable.$inferSelect): Message.Info {
    const { orderKey: _storedOrderKey, ...data } = row.data as typeof row.data & { orderKey?: string }
    const info = { ...data, id: row.id, sessionID: row.session_id } as Message.Info
    return {
      ...info,
      orderKey: timelineMessageOrderKey({
        info: { id: row.id, time: { created: row.time_created } },
      }),
    } as Message.Info
  }

  function readRow(db: Database.TxOrDb, input: z.infer<typeof messageIdentity>) {
    const row = db.select().from(MessageTable)
      .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID))).get()
    if (!row) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
    return row
  }

  export const info = fn(messageIdentity, input => Database.use(db => infoFromRow(readRow(db, input))))

  export const toolInvocation = fn(messageIdentity.extend({ callID: z.string() }), input =>
    Database.transaction(db => {
      const row = readRow(db, input)
      return {
        info: infoFromRow(row),
        position: { id: row.id, timeCreated: row.time_created },
        toolPart: toolPartByCall(input),
      }
    }),
  )

  export function fromRowInTransaction(db: Database.TxOrDb, row: typeof MessageTable.$inferSelect): Message.WithParts {
    Database.requireActiveTransaction("MessageStore.fromRowInTransaction")
    return hydrateMessages(db, [row])[0]!
  }

  export function getInTransaction(db: Database.TxOrDb, input: z.infer<typeof messageIdentity>): Message.WithParts {
    Database.requireActiveTransaction("MessageStore.getInTransaction")
    return fromRowInTransaction(db, readRow(db, input))
  }

  export const get = fn(messageIdentity, async input => Database.transaction(db => getInTransaction(db, input)))
}
