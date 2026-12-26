import { Database, and, desc, eq, inArray, sql } from "@/storage/db"
import { Identifier } from "@/id/id"
import { isDeepStrictEqual } from "node:util"
import { Message } from "./message"
import { computerBinding } from "@/provider/computer-tool"
import { redactToolDiagnosticValue } from "@/tool/diagnostic-value"
import { findNextInlineBase64DataUrl } from "@/util/inline-base64"
import { completedToolOutcomeOutputs } from "./tool-outcome-facts"
import { visibleToolResult } from "./tool-result-normalization"
import {
  MessageTable,
  ToolPartRequestTable,
  ToolPartProgressTable,
  ToolPartOutcomeTable,
  type ToolOutcomePartData,
  type ToolRequestPartData,
} from "./session.sql"

const TOOL_PART_QUERY_CHUNK_SIZE = 200

/** A recovered notification can arrive after newer progress or the request's terminal outcome. */
export function toolProgressSuperseded(event: { type?: string; properties?: unknown } | undefined): boolean {
  if (event?.type !== Message.Event.PartUpdated.type) return false
  const part = (event.properties as { part?: Message.Part } | undefined)?.part
  if (part?.type !== "tool" || part.state?.status !== "running") return false
  const latest = Database.use(db => db
    .select({
      outcome: ToolPartOutcomeTable.id,
      progress: ToolPartProgressTable.id,
      title: sql<string | null>`coalesce(${ToolPartProgressTable.title}, json_extract(${ToolPartRequestTable.data}, '$.title'))`,
      metadata: ToolPartProgressTable.metadata,
    })
    .from(ToolPartRequestTable)
    .leftJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
    .leftJoin(ToolPartProgressTable, eq(ToolPartProgressTable.request_part_id, ToolPartRequestTable.id))
    .where(and(eq(ToolPartRequestTable.message_id, part.messageID), eq(ToolPartRequestTable.id, part.id)))
    .orderBy(desc(ToolPartProgressTable.time_created), desc(ToolPartProgressTable.id))
    .limit(1)
    .get())
  if (latest?.outcome) return true
  if (!latest?.progress) return false
  const snapshot = safeToolProgress({ title: latest.title, metadata: latest.metadata })
  return (snapshot.title || undefined) !== part.state.title ||
    !isDeepStrictEqual(snapshot.metadata ?? part.metadata, part.state.metadata)
}

export type ToolProgressFact = Pick<typeof ToolPartProgressTable.$inferSelect, "title" | "metadata" | "time_created">
type LatestToolProgressSnapshot = Pick<ToolProgressFact, "title" | "metadata">

/** Progress is a diagnostic, including rows recorded before inline payloads
 * were removed at admission. Keep immutable history and control identities intact. */
export function safeToolProgress<T extends LatestToolProgressSnapshot>(fact: T): T {
  return findNextInlineBase64DataUrl(JSON.stringify(fact)) ? redactToolDiagnosticValue(fact) : fact
}

export type CopiedToolFacts = {
  request: ToolRequestPartData
  progress: ToolProgressFact[]
  failure?: Extract<ToolOutcomePartData, { outcome: "failed" }>
}

/** Only copies need the ordered observations. Normal reads project the latest one. */
export function toolProgressHistory(db: Database.TxOrDb, requestIDs: readonly string[]) {
  const history = new Map<string, ToolProgressFact[]>()
  for (let index = 0; index < requestIDs.length; index += TOOL_PART_QUERY_CHUNK_SIZE) {
    const rows = db.select().from(ToolPartProgressTable)
      .where(inArray(ToolPartProgressTable.request_part_id, requestIDs.slice(index, index + TOOL_PART_QUERY_CHUNK_SIZE)))
      .orderBy(ToolPartProgressTable.time_created, ToolPartProgressTable.id).all()
    for (const { request_part_id, title, metadata, time_created } of rows) {
      const bucket = history.get(request_part_id)
      const fact = safeToolProgress({ title, metadata, time_created })
      if (bucket) bucket.push(fact)
      else history.set(request_part_id, [fact])
    }
  }
  return history
}

export function insertCopiedProgress(db: Database.TxOrDb, requestID: string, progress: readonly ToolProgressFact[]) {
  for (let index = 0; index < progress.length; index += TOOL_PART_QUERY_CHUNK_SIZE) {
    db.insert(ToolPartProgressTable).values(progress.slice(index, index + TOOL_PART_QUERY_CHUNK_SIZE).map((fact) => ({
      ...fact, id: Identifier.ascending("part"), request_part_id: requestID,
    }))).run()
  }
}

export function assembleToolPart(input: {
  row: Pick<typeof ToolPartRequestTable.$inferSelect, "id" | "message_id">
  request: ToolRequestPartData
  sessionID: string
  outcome?: Pick<typeof ToolPartOutcomeTable.$inferSelect, "data">
  progress?: LatestToolProgressSnapshot
  output?: string
}): Message.ToolPart {
  const { row, request, sessionID, outcome, progress, output } = input
  const liveTitle = progress?.title ?? request.title
  const liveMetadata = progress?.metadata ?? request.metadata
  const failureMetadata =
    outcome?.data.outcome === "failed" && (liveMetadata || outcome.data.metadata)
      ? { ...liveMetadata, ...outcome.data.metadata }
      : undefined
  const state: Message.ToolPart["state"] = !outcome
    ? {
        status: "running",
        input: request.input,
        ...(liveTitle ? { title: liveTitle } : {}),
        ...(liveMetadata ? { metadata: liveMetadata } : {}),
        time: { start: request.time.start },
      }
    : outcome.data.outcome === "completed"
      ? {
          status: "completed",
          input: request.input,
          ...visibleToolResult(output!, outcome.data.metadata),
          title: outcome.data.title,
          time: { start: request.time.start, end: outcome.data.time.end },
          ...(outcome.data.attachments ? { attachments: outcome.data.attachments } : {}),
        }
      : {
          status: "error",
          input: request.input,
          failure: outcome.data.failure,
          ...(failureMetadata ? { metadata: failureMetadata } : {}),
          time: { start: request.time.start, end: outcome.data.time.end },
        }
  return Message.ToolPart.parse({
    id: row.id,
    sessionID,
    messageID: row.message_id,
    type: "tool",
    callID: request.callID,
    tool: request.tool,
    state,
    ...(request.metadata ? { metadata: request.metadata } : {}),
  })
}

export function isToolRequestPartData(value: unknown): value is ToolRequestPartData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const data = value as Partial<ToolRequestPartData>
  return data.type === "tool-request" && typeof data.callID === "string" && typeof data.tool === "string"
}

/**
 * Batch-project persisted `ToolPartRequestTable` rows in a constant number of
 * chunked SQLite queries. Return the same terminal facts used to project the parts.
 * This avoids per-part `MessageTable`, `ToolPartOutcomeTable`,
 * `PermissionExecutionResultTable`, and `ToolPartProgressTable` N+1 lookups.
 */
export function projectToolPartsInTransaction(
  db: Database.TxOrDb,
  rows: readonly (typeof ToolPartRequestTable.$inferSelect)[],
  knownSessionIDByMessageID?: ReadonlyMap<string, string>,
  copies?: Map<string, CopiedToolFacts>,
) {
  const parts = new Map<string, Message.ToolPart>()
  const outcomes = new Map<string, typeof ToolPartOutcomeTable.$inferSelect>()
  if (rows.length === 0) return { parts, outcomes }

  const validRows: Array<{ row: typeof ToolPartRequestTable.$inferSelect; request: ToolRequestPartData }> = []
  for (const row of rows) {
    if (!isToolRequestPartData(row.data)) continue
    validRows.push({ row, request: row.data })
  }
  if (validRows.length === 0) return { parts, outcomes }

  const sessionIDByMessageID = new Map<string, string>(knownSessionIDByMessageID)
  const missingMessageIDs: string[] = []
  const seenMissing = new Set<string>()
  for (const { row } of validRows) {
    if (!sessionIDByMessageID.has(row.message_id) && !seenMissing.has(row.message_id)) {
      seenMissing.add(row.message_id)
      missingMessageIDs.push(row.message_id)
    }
  }
  for (let index = 0; index < missingMessageIDs.length; index += TOOL_PART_QUERY_CHUNK_SIZE) {
    const chunk = missingMessageIDs.slice(index, index + TOOL_PART_QUERY_CHUNK_SIZE)
    const messages = db
      .select({ id: MessageTable.id, sessionID: MessageTable.session_id })
      .from(MessageTable)
      .where(inArray(MessageTable.id, chunk))
      .all()
    for (const message of messages) {
      sessionIDByMessageID.set(message.id, message.sessionID)
    }
  }
  for (const { row } of validRows) {
    if (!sessionIDByMessageID.has(row.message_id)) {
      throw new Error(`Tool request Part ${row.id} has no parent Message`)
    }
  }

  const requestIDs = validRows.map(({ row }) => row.id)
  for (let index = 0; index < requestIDs.length; index += TOOL_PART_QUERY_CHUNK_SIZE) {
    const chunk = requestIDs.slice(index, index + TOOL_PART_QUERY_CHUNK_SIZE)
    const receipts = db
      .select()
      .from(ToolPartOutcomeTable)
      .where(inArray(ToolPartOutcomeTable.request_part_id, chunk))
      .all()
    for (const outcome of receipts) {
      outcomes.set(outcome.request_part_id, outcome)
    }
  }

  const outputsByOutcomeID = completedToolOutcomeOutputs(db, [...outcomes.values()])

  const history = copies ? toolProgressHistory(db, requestIDs) : undefined
  const progressRequestIDs = copies ? [] : requestIDs.filter((id) => outcomes.get(id)?.data.outcome !== "completed")
  const progressByRequestID = new Map<string, LatestToolProgressSnapshot>()
  for (let index = 0; index < progressRequestIDs.length; index += TOOL_PART_QUERY_CHUNK_SIZE) {
    const chunk = progressRequestIDs.slice(index, index + TOOL_PART_QUERY_CHUNK_SIZE)
    const idList = sql.join(
      chunk.map((id) => sql`${id}`),
      sql`, `,
    )
    const latestProgressRows = db.all<{
      request_part_id: string
      title: string | null
      metadata: string | Record<string, unknown> | null
    }>(sql`
      WITH ranked AS (
        SELECT
          request_part_id,
          title,
          metadata,
          ROW_NUMBER() OVER (
            PARTITION BY request_part_id
            ORDER BY time_created DESC, id DESC
          ) AS rn
        FROM ${ToolPartProgressTable}
        WHERE request_part_id IN (${idList})
      )
      SELECT request_part_id, title, metadata
      FROM ranked
      WHERE rn = 1
    `)
    for (const progressRow of latestProgressRows) {
      let metadata: Record<string, unknown> | null = null
      if (typeof progressRow.metadata === "string") {
        metadata = JSON.parse(progressRow.metadata) as Record<string, unknown>
      } else if (progressRow.metadata && typeof progressRow.metadata === "object") {
        metadata = progressRow.metadata
      }
      progressByRequestID.set(progressRow.request_part_id, safeToolProgress({ title: progressRow.title, metadata }))
    }
  }

  for (const { row, request } of validRows) {
    const outcome = outcomes.get(row.id)
    const progress = history?.get(row.id)
    copies?.set(row.id, {
      request,
      progress: progress ?? [],
      failure: outcome?.data.outcome === "failed" ? outcome.data : undefined,
    })
    parts.set(
      row.id,
      assembleToolPart({
        row,
        request,
        sessionID: sessionIDByMessageID.get(row.message_id)!,
        outcome,
        progress: copies ? progress?.at(-1) : progressByRequestID.get(row.id),
        output: outcome ? outputsByOutcomeID.get(outcome.id) : undefined,
      }),
    )
  }

  return { parts, outcomes }
}

export function projectToolPartInTransaction(
  db: Database.TxOrDb,
  row: typeof ToolPartRequestTable.$inferSelect,
  knownSessionID?: string,
): Message.ToolPart | undefined {
  return projectToolPartsInTransaction(
    db,
    [row],
    knownSessionID ? new Map([[row.message_id, knownSessionID]]) : undefined,
  ).parts.get(row.id)
}

export function toolRequestData(part: Message.ToolPart): ToolRequestPartData {
  computerBinding(part.tool, part.callID, part.metadata)
  return {
    type: "tool-request",
    callID: part.callID,
    tool: part.tool,
    input: part.state.input,
    ...(part.state.status === "running" && part.state.title ? { title: part.state.title } : {}),
    ...(part.metadata ? { metadata: part.metadata } : {}),
    time: { start: part.state.time.start },
  }
}

export function toolOutcomeData(part: Message.ToolPart): ToolOutcomePartData | undefined {
  if (part.state.status === "completed") {
    return {
      outcome: "completed",
      output: part.state.output,
      title: part.state.title,
      metadata: part.state.metadata,
      time: { end: part.state.time.end },
      ...(part.state.attachments ? { attachments: part.state.attachments } : {}),
    }
  }
  if (part.state.status === "error") {
    return {
      outcome: "failed",
      failure: part.state.failure,
      ...(part.state.metadata ? { metadata: part.state.metadata } : {}),
      time: { end: part.state.time.end },
    }
  }
  return undefined
}

const TOOL_REQUEST_DIVERGENCE_FIELD_BYTES = 600

function boundedRequestFieldText(value: unknown): string {
  let text: string
  try {
    text = value === undefined ? "undefined" : JSON.stringify(value) ?? String(value)
  } catch {
    text = String(value)
  }
  return text.length > TOOL_REQUEST_DIVERGENCE_FIELD_BYTES
    ? `${text.slice(0, TOOL_REQUEST_DIVERGENCE_FIELD_BYTES)}…(${text.length} chars)`
    : text
}

/**
 * Name every field on which an incoming Tool request disagrees with the
 * persisted immutable fact.
 *
 * The conflict is a Host invariant violation, so the thrower is the only place
 * that still holds both sides: once it escapes as a bare "conflicts with its
 * immutable request fact" the durable record keeps the losing payload nowhere,
 * and the next occurrence is undiagnosable without a live repro. Reporting
 * stored-vs-incoming per field follows the same rule model-facing validation
 * errors already follow.
 */
function toolRequestDivergence(
  stored: ToolRequestPartData,
  incoming: ToolRequestPartData,
): Array<{ field: "callID" | "tool" | "input" | "metadata"; stored: string; incoming: string }> {
  const divergence: Array<{ field: "callID" | "tool" | "input" | "metadata"; stored: string; incoming: string }> = []
  const record = (field: "callID" | "tool" | "input" | "metadata", left: unknown, right: unknown) => {
    divergence.push({ field, stored: boundedRequestFieldText(left), incoming: boundedRequestFieldText(right) })
  }
  if (stored.callID !== incoming.callID) record("callID", stored.callID, incoming.callID)
  if (stored.tool !== incoming.tool) record("tool", stored.tool, incoming.tool)
  if (!isDeepStrictEqual(stored.input, incoming.input)) record("input", stored.input, incoming.input)
  if (!isDeepStrictEqual(stored.metadata, incoming.metadata)) record("metadata", stored.metadata, incoming.metadata)
  return divergence
}

/**
 * Reconcile a repeated Tool request write against its durable fact.
 *
 * A request's identity is its call, its Tool, and its input. `providerMetadata`
 * is transport annotation the Provider may only supply later: OpenAI streams
 * the function call first and attaches its `itemId` on a second `tool-call`
 * chunk for the same call. Treating that late arrival as a conflicting request
 * made every OpenAI Tool call fail (observed 2026-08-17: `metadata:
 * stored=undefined received={"openai":{"itemId":…}}`).
 *
 * Metadata that was absent when the fact became durable is therefore accepted
 * without rewriting it — the row is immutable by database trigger, and this
 * annotation feeds no prompt reconstruction, so the first write stays the
 * record. Replacing metadata that already exists, or any divergence in
 * call/Tool/input, stays a conflict.
 */
export function reconcileToolRequestFact(
  stored: ToolRequestPartData,
  incoming: ToolRequestPartData,
): { kind: "compatible" } | { kind: "conflict"; description: string } {
  const divergence = toolRequestDivergence(stored, incoming)
  if (divergence.length === 0) return { kind: "compatible" }
  const onlyMetadataDiverged = divergence.every((entry) => entry.field === "metadata")
  if (onlyMetadataDiverged && stored.metadata === undefined) return { kind: "compatible" }
  return { kind: "conflict", description: describeToolRequestConflict(stored, incoming) }
}

export function describeToolRequestConflict(stored: ToolRequestPartData, incoming: ToolRequestPartData): string {
  const divergence = toolRequestDivergence(stored, incoming)
  if (divergence.length === 0) return "no field diverged"
  return divergence
    .map((entry) => `${entry.field}: stored=${entry.stored} received=${entry.incoming}`)
    .join("; ")
}

export function equivalentToolOutcome(left: ToolOutcomePartData, right: ToolOutcomePartData): boolean {
  return isDeepStrictEqual(left, right)
}

/**
 * Canonical timeline creation timestamp for a Tool Part shared by live
 * pending-draft publication and durable ToolPartRequestTable insertion.
 * Keeping both paths on this single formula guarantees identical `orderKey`
 * identity when a streamed pending draft is promoted to running/completed.
 */
export function canonicalToolPartTimeCreated(
  messageTimeCreated: number,
  toolStartTime: number,
  fallbackTime?: number,
): number {
  const start = Number.isFinite(toolStartTime) ? toolStartTime : (fallbackTime ?? messageTimeCreated)
  return Math.max(messageTimeCreated, start)
}
