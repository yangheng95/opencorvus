import fs from "node:fs"
import path from "node:path"
import z from "zod"
import { Identifier } from "@/id/id"
import { Database, and, asc, desc, eq, gt, inArray, lte, sql, type SQL } from "@/storage/db"
import {
  MessageTable,
  PartTable,
  SessionEventTable,
  SessionTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable,
  type PartData,
  type SessionEventKind,
  type ToolOutcomePartData,
  type ToolRequestPartData,
} from "./session.sql"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { completedToolOutcomeOutputs, toolOutcomePartIdentity } from "./tool-outcome-facts"
import { ToolContextPruning } from "./tool-context-pruning"
import { Log } from "@/util/log"

const log = Log.create({ service: "session.event-log" })

export const SessionEventKindSchema = z.enum([
  "user_input",
  "assistant_turn",
  "tool_call",
  "tool_result",
  "compaction_checkpoint",
  "permission_decision",
  "session_control",
])

export const SessionEventRecordSchema = z
  .object({
    session_id: z.string().min(1),
    seq: z.number().int().positive(),
    kind: SessionEventKindSchema,
    ref_id: z.string().min(1),
    payload: z.record(z.string(), z.unknown()),
    time_created: z.number().int(),
  })
  .strict()

export type SessionEventRecord = z.infer<typeof SessionEventRecordSchema>

export const SessionEventRolloutLineSchema = z
  .object({
    version: z.literal(1),
    session_id: z.string().min(1),
    seq: z.number().int().positive(),
    kind: SessionEventKindSchema,
    ref_id: z.string().min(1),
    time_created: z.number().int(),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict()

export type SessionEventRolloutLine = z.infer<typeof SessionEventRolloutLineSchema>

export interface SessionEventSummary {
  readonly totalEvents: number
  readonly latestSeq: number
  readonly counts: Readonly<Record<SessionEventKind, number>>
  readonly toolCallCounts: Readonly<Record<string, number>>
  readonly lastCompactionSeq?: number
}

export interface SessionEventTimelineEntry {
  readonly seq: number
  readonly kind: SessionEventKind
  readonly refID: string
  readonly timeCreated: number
  readonly label: string
  readonly tool?: string
  readonly outcome?: string
  readonly durationMs?: number
  readonly finish?: string
  readonly model?: string
  readonly totalTokens?: number
  readonly cacheReadTokens?: number
  readonly error?: string
}

export interface SessionEventTimeline {
  readonly summary: SessionEventSummary
  readonly totals: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly reasoningTokens: number
    readonly cacheReadTokens: number
    readonly cacheWriteTokens: number
    readonly cost: number
    readonly toolDurationMs: number
    readonly toolErrorCount: number
    readonly assistantErrorCount: number
  }
  readonly entries: readonly SessionEventTimelineEntry[]
}

export type HarnessScorecardVerdict = "sota_healthy" | "needs_attention" | "insufficient_data"

export const REPEAT_CALL_GUARD_METADATA_KEY = "repeat_call_guard" as const

export type RepeatCallGuardAction = "advisory" | "soft_warn" | "hard_break"

export interface RepeatCallGuardTelemetry {
  readonly action: RepeatCallGuardAction
  readonly count: number
  readonly cycle_length: number
  readonly same_step_count?: number
}

export function parseRepeatCallGuardTelemetry(value: unknown): RepeatCallGuardTelemetry | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (record.action !== "advisory" && record.action !== "soft_warn" && record.action !== "hard_break") {
    return undefined
  }
  if (typeof record.count !== "number" || !Number.isInteger(record.count) || record.count < 1) return undefined
  if (typeof record.cycle_length !== "number" || !Number.isInteger(record.cycle_length) || record.cycle_length < 1) {
    return undefined
  }
  const sameStepCount =
    typeof record.same_step_count === "number" && Number.isInteger(record.same_step_count) && record.same_step_count >= 1
      ? record.same_step_count
      : undefined
  return {
    action: record.action,
    count: record.count,
    cycle_length: record.cycle_length,
    ...(sameStepCount !== undefined ? { same_step_count: sameStepCount } : {}),
  }
}

export interface HarnessBenchmarkScorecard {
  readonly sessionID: string
  readonly totalEvents: number
  readonly userTurns: number
  readonly assistantTurns: number
  readonly avgAssistantTurnsPerUserTurn: number
  readonly firstTurnPromptTokens: number
  readonly totalPromptTokens: number
  readonly uncachedInputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly cacheHitRatePct: number
  readonly followUpCacheHitRatePct: number
  readonly totalCost: number
  readonly toolCalls: number
  readonly toolErrorCount: number
  readonly toolErrorRatePct: number
  readonly totalToolDurationMs: number
  readonly ptcScriptCalls: number
  readonly repeatCallAdvisories: number
  readonly repeatCallSoftWarnings: number
  readonly repeatCallHardBreaks: number
  readonly capabilitySearchCalls: number
  readonly capabilityToolRevealEvents: number
  readonly postRevealFollowUpTurns: number
  readonly postRevealCacheHitRatePct: number | null
  readonly steadyFollowUpTurns: number
  readonly steadyFollowUpCacheHitRatePct: number | null
  readonly crossInputTurns: number
  readonly crossInputCacheHitRatePct: number | null
  readonly otherFollowUpTurns: number
  readonly estimatedRevealCacheLossTokens: number
  readonly microCompactionEvents: number
  readonly microCompactionPartsMasked: number
  readonly microCompactionCharsSaved: number
  readonly compactionCheckpoints: number
  readonly assistantErrorCount: number
  readonly verdict: HarnessScorecardVerdict
  readonly findings: readonly string[]
}

export interface AppendSessionEventInput {
  readonly sessionID: string
  readonly kind: SessionEventKind
  readonly refID: string
  readonly payload: Record<string, unknown>
  readonly timeCreated?: number
}

const wakeWaiters = new Map<string, Set<() => void>>()

function notifyWake(sessionID: string): void {
  const listeners = wakeWaiters.get(sessionID)
  if (!listeners || listeners.size === 0) return
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      log.warn("session event-log wake listener failed", {
        sessionID,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

function readDataVersion(): number | undefined {
  try {
    const rows = Database.allFinalized<{ data_version: number }>("PRAGMA data_version")
    return rows[0]?.data_version
  } catch {
    return undefined
  }
}

function mapRow(row: typeof SessionEventTable.$inferSelect): SessionEventRecord {
  return {
    session_id: row.session_id,
    seq: row.seq,
    kind: row.kind,
    ref_id: row.ref_id,
    payload: row.payload,
    time_created: row.time_created,
  }
}

const ROLLOUT_HYDRATION_KEY = "_rollout_hydration" as const
const HYDRATION_QUERY_CHUNK_SIZE = 200

type RolloutHydrationPart = {
  id: string
  time_created: number
  time_updated: number
  data: Record<string, unknown>
}

type RolloutHydrationToolRequest = {
  id: string
  time_created: number
  data: Record<string, unknown>
  outcome?: {
    id: string
    time_created: number
    data: Record<string, unknown>
  }
}

type RolloutHydrationMessage = {
  id: string
  time_created: number
  time_updated: number
  data: Record<string, unknown>
  parts: RolloutHydrationPart[]
  tool_requests: RolloutHydrationToolRequest[]
}

function buildRolloutHydrationMessages(db: Database.TxOrDb, sessionID: string): RolloutHydrationMessage[] {
  const messageRows = db
    .select()
    .from(MessageTable)
    .where(eq(MessageTable.session_id, sessionID))
    .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
    .all()
  if (messageRows.length === 0) return []

  const messageIDs = messageRows.map((row) => row.id)
  const partsByMessage = new Map<string, RolloutHydrationPart[]>()
  const requestsByMessage = new Map<string, Array<typeof ToolPartRequestTable.$inferSelect>>()
  const allRequestIDs: string[] = []

  for (let idx = 0; idx < messageIDs.length; idx += HYDRATION_QUERY_CHUNK_SIZE) {
    const chunk = messageIDs.slice(idx, idx + HYDRATION_QUERY_CHUNK_SIZE)
    const partRows = db
      .select()
      .from(PartTable)
      .where(inArray(PartTable.message_id, chunk))
      .orderBy(asc(PartTable.time_created), asc(PartTable.id))
      .all()
    for (const part of partRows) {
      let bucket = partsByMessage.get(part.message_id)
      if (!bucket) {
        bucket = []
        partsByMessage.set(part.message_id, bucket)
      }
      bucket.push({
        id: part.id,
        time_created: part.time_created,
        time_updated: part.time_updated,
        data: part.data as unknown as Record<string, unknown>,
      })
    }

    const requestRows = db
      .select()
      .from(ToolPartRequestTable)
      .where(inArray(ToolPartRequestTable.message_id, chunk))
      .orderBy(asc(ToolPartRequestTable.time_created), asc(ToolPartRequestTable.id))
      .all()
    for (const req of requestRows) {
      let bucket = requestsByMessage.get(req.message_id)
      if (!bucket) {
        bucket = []
        requestsByMessage.set(req.message_id, bucket)
      }
      bucket.push(req)
      allRequestIDs.push(req.id)
    }
  }

  const outcomeRows: Array<typeof ToolPartOutcomeTable.$inferSelect> = []
  for (let idx = 0; idx < allRequestIDs.length; idx += HYDRATION_QUERY_CHUNK_SIZE) {
    const chunk = allRequestIDs.slice(idx, idx + HYDRATION_QUERY_CHUNK_SIZE)
    const rows = db
      .select()
      .from(ToolPartOutcomeTable)
      .where(inArray(ToolPartOutcomeTable.request_part_id, chunk))
      .all()
    outcomeRows.push(...rows)
  }
  const resolvedOutputs = completedToolOutcomeOutputs(db, outcomeRows)
  const outcomeByRequestID = new Map<string, RolloutHydrationToolRequest["outcome"]>()
  for (const out of outcomeRows) {
    let serializedData: Record<string, unknown>
    if (out.data.outcome === "completed") {
      const { resultAttemptID: _deferred, ...rest } = out.data as Record<string, unknown>
      serializedData = {
        ...rest,
        output: resolvedOutputs.get(out.id) ?? (typeof rest.output === "string" ? rest.output : ""),
      }
    } else {
      serializedData = { ...(out.data as unknown as Record<string, unknown>) }
    }
    outcomeByRequestID.set(out.request_part_id, {
      id: out.id,
      time_created: out.time_created,
      data: serializedData,
    })
  }

  return messageRows.map((msg) => ({
    id: msg.id,
    time_created: msg.time_created,
    time_updated: msg.time_updated,
    data: msg.data as unknown as Record<string, unknown>,
    parts: partsByMessage.get(msg.id) ?? [],
    tool_requests: (requestsByMessage.get(msg.id) ?? []).map((req) => {
      const outcome = outcomeByRequestID.get(req.id)
      return {
        id: req.id,
        time_created: req.time_created,
        data: req.data as unknown as Record<string, unknown>,
        ...(outcome ? { outcome } : {}),
      }
    }),
  }))
}

function parseRolloutHydrationMessages(raw: unknown): RolloutHydrationMessage[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return []
  const record = raw as Record<string, unknown>
  if (!Array.isArray(record.messages)) return []
  const valid: RolloutHydrationMessage[] = []
  for (const item of record.messages) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const msg = item as Record<string, unknown>
    if (typeof msg.id !== "string" || !msg.id) continue
    if (typeof msg.time_created !== "number" || typeof msg.time_updated !== "number") continue
    if (!msg.data || typeof msg.data !== "object" || Array.isArray(msg.data)) continue
    valid.push({
      id: msg.id,
      time_created: msg.time_created,
      time_updated: msg.time_updated,
      data: msg.data as Record<string, unknown>,
      parts: Array.isArray(msg.parts) ? (msg.parts as RolloutHydrationPart[]) : [],
      tool_requests: Array.isArray(msg.tool_requests) ? (msg.tool_requests as RolloutHydrationToolRequest[]) : [],
    })
  }
  return valid
}

function hydrateRolloutMessagesInTransaction(
  db: Database.TxOrDb,
  targetSessionID: string,
  messages: readonly RolloutHydrationMessage[],
): { msgIdMap: Map<string, string>; partIdMap: Map<string, string> } {
  const msgIdMap = new Map<string, string>()
  const partIdMap = new Map<string, string>()
  if (messages.length === 0) return { msgIdMap, partIdMap }

  const targetSession = db
    .select({ id: SessionTable.id })
    .from(SessionTable)
    .where(eq(SessionTable.id, targetSessionID))
    .get()
  if (!targetSession) return { msgIdMap, partIdMap }

  const existingMessage = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(eq(MessageTable.session_id, targetSessionID))
    .limit(1)
    .get()
  if (existingMessage) return { msgIdMap, partIdMap }

  for (const msg of messages) {
    msgIdMap.set(msg.id, Identifier.ascending("message"))
    // MessageStore merges ordinary parts and tool requests on this same
    // timeline. Preserve their relative order when timestamps tie.
    const timeline = [...msg.parts, ...msg.tool_requests]
      .filter(part => part && typeof part.id === "string")
      .sort((a, b) => a.time_created - b.time_created || compareCanonicalStrings(a.id, b.id))
    for (const part of timeline) partIdMap.set(part.id, Identifier.ascending("part"))
    for (const req of msg.tool_requests) {
      if (req?.outcome && typeof req.outcome.id === "string") {
        partIdMap.set(req.outcome.id, toolOutcomePartIdentity(partIdMap.get(req.id)!))
      }
    }
  }

  const remapPartData = (raw: Record<string, unknown>): Record<string, unknown> => {
    const next: Record<string, unknown> = { ...raw }
    if (typeof next.toolPartID === "string" && partIdMap.has(next.toolPartID)) {
      next.toolPartID = partIdMap.get(next.toolPartID)!
    }
    if (next.type === "compaction") {
      if (typeof next.anchor_id === "string" && msgIdMap.has(next.anchor_id)) {
        next.anchor_id = msgIdMap.get(next.anchor_id)!
      }
      if (typeof next.tail_start_id === "string" && msgIdMap.has(next.tail_start_id)) {
        next.tail_start_id = msgIdMap.get(next.tail_start_id)!
      }
      if (Array.isArray(next.covered_parts)) {
        next.covered_parts = next.covered_parts.map((entry) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry
          const rec = entry as Record<string, unknown>
          return {
            ...rec,
            ...(typeof rec.messageID === "string" && msgIdMap.has(rec.messageID)
              ? { messageID: msgIdMap.get(rec.messageID)! }
              : {}),
            ...(Array.isArray(rec.partIDs)
              ? {
                  partIDs: rec.partIDs.map((pid) =>
                    typeof pid === "string" && partIdMap.has(pid) ? partIdMap.get(pid)! : pid,
                  ),
                }
              : {}),
          }
        })
      }
    }
    return next
  }

  // Pass 1: Insert all user messages + parts before any assistant message references freeze them.
  for (const msg of messages) {
    if (msg.data.role !== "user") continue
    const newMsgID = msgIdMap.get(msg.id)!
    db.insert(MessageTable)
      .values({
        id: newMsgID,
        session_id: targetSessionID,
        time_created: msg.time_created,
        time_updated: msg.time_updated,
        data: { ...msg.data } as unknown as typeof MessageTable.$inferInsert["data"],
      })
      .run()
    for (const part of msg.parts) {
      if (!part?.data || part.data.type === "interactive-artifact") continue
      db.insert(PartTable)
        .values({
          id: partIdMap.get(part.id)!,
          message_id: newMsgID,
          time_created: part.time_created,
          time_updated: part.time_updated,
          data: remapPartData(part.data) as unknown as PartData,
        })
        .run()
    }
  }

  // Pass 2: Insert assistant messages uncompleted -> tool requests/outcomes -> parts -> finalize completion.
  for (const msg of messages) {
    if (msg.data.role !== "assistant") continue
    const newMsgID = msgIdMap.get(msg.id)!
    const finalData: Record<string, unknown> = { ...msg.data }
    if (typeof finalData.parentID === "string" && msgIdMap.has(finalData.parentID)) {
      finalData.parentID = msgIdMap.get(finalData.parentID)!
    }
    if (Array.isArray(finalData.acceptedInputMessageIDs)) {
      finalData.acceptedInputMessageIDs = finalData.acceptedInputMessageIDs.map((id) =>
        typeof id === "string" && msgIdMap.has(id) ? msgIdMap.get(id)! : id,
      )
    }
    if (finalData.diagnostics && typeof finalData.diagnostics === "object" && !Array.isArray(finalData.diagnostics)) {
      const diag = { ...(finalData.diagnostics as Record<string, unknown>) }
      if (typeof diag.messageID === "string") diag.messageID = newMsgID
      if (typeof diag.sessionID === "string") diag.sessionID = targetSessionID
      finalData.diagnostics = diag
    }

    const rawTime =
      finalData.time && typeof finalData.time === "object" && !Array.isArray(finalData.time)
        ? (finalData.time as Record<string, unknown>)
        : { created: msg.time_created }
    const hasCompleted = rawTime.completed !== undefined
    const { completed: _completed, ...uncompletedTime } = rawTime
    const {
      finish: _finish,
      error: _error,
      failureOccurrence: _failureOccurrence,
      convergenceFailure: _convergenceFailure,
      observationFailures: _observationFailures,
      ...initialBase
    } = finalData
    const initialData = hasCompleted ? { ...initialBase, time: uncompletedTime } : finalData

    db.insert(MessageTable)
      .values({
        id: newMsgID,
        session_id: targetSessionID,
        time_created: msg.time_created,
        time_updated: msg.time_updated,
        data: initialData as unknown as typeof MessageTable.$inferInsert["data"],
      })
      .run()

    for (const req of msg.tool_requests) {
      if (!req?.data) continue
      const newReqID = partIdMap.get(req.id)!
      db.insert(ToolPartRequestTable)
        .values({
          id: newReqID,
          message_id: newMsgID,
          time_created: req.time_created,
          data: { ...req.data } as unknown as ToolRequestPartData,
        })
        .run()
      if (req.outcome?.data) {
        const outcomeData: Record<string, unknown> = { ...req.outcome.data }
        if (
          req.data.tool === "capability_search" &&
          outcomeData.outcome === "completed" &&
          outcomeData.metadata &&
          typeof outcomeData.metadata === "object" &&
          !Array.isArray(outcomeData.metadata)
        ) {
          const meta = { ...(outcomeData.metadata as Record<string, unknown>) }
          const receipt = meta.capability_reveal_receipt
          if (receipt && typeof receipt === "object" && !Array.isArray(receipt)) {
            const rec = receipt as Record<string, unknown>
            if (typeof rec.occurrence_id === "string" && msgIdMap.has(rec.occurrence_id)) {
              meta.capability_reveal_receipt = { ...rec, occurrence_id: msgIdMap.get(rec.occurrence_id)! }
              outcomeData.metadata = meta
            }
          }
        }
        db.insert(ToolPartOutcomeTable)
          .values({
            id: partIdMap.get(req.outcome.id)!,
            request_part_id: newReqID,
            time_created: req.outcome.time_created,
            data: outcomeData as unknown as ToolOutcomePartData,
          })
          .run()
      }
    }

    for (const part of msg.parts) {
      if (!part?.data || part.data.type === "interactive-artifact") continue
      db.insert(PartTable)
        .values({
          id: partIdMap.get(part.id)!,
          message_id: newMsgID,
          time_created: part.time_created,
          time_updated: part.time_updated,
          data: remapPartData(part.data) as unknown as PartData,
        })
        .run()
    }

    if (hasCompleted) {
      db.update(MessageTable)
        .set({
          data: finalData as unknown as typeof MessageTable.$inferInsert["data"],
          time_updated: msg.time_updated,
        })
        .where(eq(MessageTable.id, newMsgID))
        .run()
    }
  }

  return { msgIdMap, partIdMap }
}

export namespace SessionEventLog {
  /**
   * Appends one immutable event with strictly monotonic `(session_id, seq)`
   * inside the caller's active SQLite write transaction and registers a
   * post-commit in-process wake notification.
   */
  export function appendInTransaction(
    db: Database.TxOrDb,
    input: AppendSessionEventInput,
  ): SessionEventRecord {
    const latest = db
      .select({ seq: SessionEventTable.seq })
      .from(SessionEventTable)
      .where(eq(SessionEventTable.session_id, input.sessionID))
      .orderBy(desc(SessionEventTable.seq))
      .limit(1)
      .get()
    const seq = (latest?.seq ?? 0) + 1
    const timeCreated = input.timeCreated ?? Date.now()
    const row = {
      session_id: input.sessionID,
      seq,
      kind: input.kind,
      ref_id: input.refID,
      payload: input.payload,
      time_created: timeCreated,
    }
    db.insert(SessionEventTable).values(row).run()
    Database.effect(() => notifyWake(input.sessionID))
    return row
  }

  export function append(input: AppendSessionEventInput): SessionEventRecord {
    return Database.immediateTransaction((db) => appendInTransaction(db, input))
  }

  export function latestSeq(sessionID: string): number {
    return Database.use((db) => {
      const row = db
        .select({ seq: SessionEventTable.seq })
        .from(SessionEventTable)
        .where(eq(SessionEventTable.session_id, sessionID))
        .orderBy(desc(SessionEventTable.seq))
        .limit(1)
        .get()
      return row?.seq ?? 0
    })
  }

  type EventFilter = {
    kinds?: readonly SessionEventKind[]
    controlKind?: string
    refID?: string
    newestFirst?: boolean
    limit?: number
  }

  function readEvents(db: Database.TxOrDb, conditions: SQL[], filter: EventFilter) {
    if (filter.kinds?.length) conditions.push(inArray(SessionEventTable.kind, [...filter.kinds]))
    if (filter.refID !== undefined) conditions.push(eq(SessionEventTable.ref_id, filter.refID))
    if (filter.controlKind !== undefined) {
      conditions.push(eq(sql`json_extract(${SessionEventTable.payload}, '$.control_kind')`, filter.controlKind))
    }
    const order = filter.newestFirst ? desc(SessionEventTable.seq) : asc(SessionEventTable.seq)
    const query = db.select().from(SessionEventTable).where(and(...conditions)).orderBy(order)
    const rows = filter.limit === undefined ? query.all() : query.limit(filter.limit).all()
    return rows.map(mapRow)
  }

  export function list(
    sessionID: string,
    options: EventFilter & { afterSeq?: number; throughSeq?: number } = {},
  ): SessionEventRecord[] {
    return Database.use((db) => {
      const conditions = [eq(SessionEventTable.session_id, sessionID)]
      if (options.afterSeq !== undefined) conditions.push(gt(SessionEventTable.seq, options.afterSeq))
      if (options.throughSeq !== undefined) conditions.push(lte(SessionEventTable.seq, options.throughSeq))
      return readEvents(db, conditions, options)
    })
  }

  /** The boundary and matching events must share one SQLite statement snapshot. */
  export function listAfterLatestKind(
    sessionID: string,
    options: EventFilter & { checkpointKind: SessionEventKind },
  ): SessionEventRecord[] {
    return Database.use((db) => {
      const session = eq(SessionEventTable.session_id, sessionID)
      const checkpoint = db
        .select({ seq: sql<number>`coalesce(max(${SessionEventTable.seq}), 0)` })
        .from(SessionEventTable)
        .where(and(session, eq(SessionEventTable.kind, options.checkpointKind)))
      const conditions = [session, gt(SessionEventTable.seq, checkpoint)]
      return readEvents(db, conditions, options)
    })
  }

  /** Exports a Session's ordered append-only event log (with self-contained message hydration) as JSONL Rollout text. */
  export function exportJsonl(sessionID: string): string {
    return Database.use((db) => {
      const events = readEvents(db, [eq(SessionEventTable.session_id, sessionID)], {})
      if (events.length === 0) return ""
      const hydrationMessages = buildRolloutHydrationMessages(db, sessionID)
      return events
        .map((event, index) => {
          const payload =
            index === 0 && hydrationMessages.length > 0
              ? {
                  ...event.payload,
                  [ROLLOUT_HYDRATION_KEY]: {
                    version: 1,
                    messages: hydrationMessages,
                  },
                }
              : event.payload
          return JSON.stringify({
            version: 1,
            session_id: event.session_id,
            seq: event.seq,
            kind: event.kind,
            ref_id: event.ref_id,
            time_created: event.time_created,
            payload,
          })
        })
        .join("\n")
    })
  }

  /** Parses and validates JSONL Rollout text line by line. */
  export function parseJsonl(jsonl: string): SessionEventRolloutLine[] {
    const trimmed = jsonl.trim()
    if (!trimmed) return []
    const lines = trimmed.split(/\r?\n/)
    const parsed: SessionEventRolloutLine[] = []
    for (let index = 0; index < lines.length; index++) {
      const raw = lines[index]!.trim()
      if (!raw) continue
      let json: unknown
      try {
        json = JSON.parse(raw)
      } catch (error) {
        throw new Error(
          `Invalid JSONL rollout on line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      const result = SessionEventRolloutLineSchema.safeParse(json)
      if (!result.success) {
        throw new Error(`Invalid session_event rollout schema on line ${index + 1}: ${result.error.message}`)
      }
      parsed.push(result.data)
    }
    return parsed
  }

  const IMPORT_BATCH_SIZE = 100

  /** Imports validated JSONL Rollout lines (and hydrates self-contained message bundles when present) into `targetSessionID` atomically. */
  export function importJsonl(targetSessionID: string, jsonl: string): SessionEventRecord[] {
    const lines = parseJsonl(jsonl)
    if (lines.length === 0) return []
    return Database.immediateTransaction((db) => {
      const hydrationMessages: RolloutHydrationMessage[] = []
      for (const line of lines) {
        if (ROLLOUT_HYDRATION_KEY in line.payload) {
          hydrationMessages.push(...parseRolloutHydrationMessages(line.payload[ROLLOUT_HYDRATION_KEY]))
        }
      }
      const { msgIdMap, partIdMap } = hydrateRolloutMessagesInTransaction(db, targetSessionID, hydrationMessages)

      const latest = db
        .select({ seq: SessionEventTable.seq })
        .from(SessionEventTable)
        .where(eq(SessionEventTable.session_id, targetSessionID))
        .orderBy(desc(SessionEventTable.seq))
        .limit(1)
        .get()
      let nextSeq = (latest?.seq ?? 0) + 1
      const inserted: SessionEventRecord[] = lines.map((line) => {
        let cleanPayload = line.payload
        if (ROLLOUT_HYDRATION_KEY in cleanPayload || msgIdMap.size > 0 || partIdMap.size > 0) {
          const { [ROLLOUT_HYDRATION_KEY]: _stripped, ...rest } = cleanPayload
          const rebind = (field: string, ids: Map<string, string>) => {
            const id = rest[field]
            if (typeof id === "string" && ids.has(id)) rest[field] = ids.get(id)!
          }
          rebind("message_id", msgIdMap)
          rebind("part_id", partIdMap)
          if (line.kind === "assistant_turn") rebind("parent_id", msgIdMap)
          if (line.kind === "tool_result") rebind("outcome_id", partIdMap)
          if (line.kind === "compaction_checkpoint") {
            rebind("anchor_id", msgIdMap)
            rebind("tail_start_id", msgIdMap)
          }
          if (msgIdMap.size && line.kind === "session_control" && rest.control_kind === ToolContextPruning.CONTROL_KIND) {
            rest.receipts = Object.fromEntries(ToolContextPruning.copiedReceipts(rest.receipts, msgIdMap, partIdMap))
          }
          cleanPayload = rest
        }
        const remappedRefID = msgIdMap.get(line.ref_id) ?? partIdMap.get(line.ref_id) ?? line.ref_id
        return {
          session_id: targetSessionID,
          seq: nextSeq++,
          kind: line.kind,
          ref_id: remappedRefID,
          payload: cleanPayload,
          time_created: line.time_created,
        }
      })
      for (let index = 0; index < inserted.length; index += IMPORT_BATCH_SIZE) {
        db.insert(SessionEventTable).values(inserted.slice(index, index + IMPORT_BATCH_SIZE)).run()
      }
      Database.effect(() => notifyWake(targetSessionID))
      return inserted
    })
  }

  /** Pure-function projection summarizing session execution facts from its event log. */
  export function projectSummary(events: readonly SessionEventRecord[]): SessionEventSummary {
    const counts: Record<SessionEventKind, number> = {
      user_input: 0,
      assistant_turn: 0,
      tool_call: 0,
      tool_result: 0,
      compaction_checkpoint: 0,
      permission_decision: 0,
      session_control: 0,
    }
    const toolCallCounts: Record<string, number> = {}
    let latestSeq = 0
    let lastCompactionSeq: number | undefined
    for (const event of events) {
      counts[event.kind] += 1
      if (event.seq > latestSeq) latestSeq = event.seq
      if (event.kind === "compaction_checkpoint") {
        lastCompactionSeq = event.seq
      }
      if (event.kind === "tool_call" && typeof event.payload.tool === "string") {
        toolCallCounts[event.payload.tool] = (toolCallCounts[event.payload.tool] ?? 0) + 1
      }
    }
    return {
      totalEvents: events.length,
      latestSeq,
      counts,
      toolCallCounts,
      ...(lastCompactionSeq !== undefined ? { lastCompactionSeq } : {}),
    }
  }

  /**
   * Pure-function chronological Rollout projection deriving token/cache/cost
   * totals, tool latency/error metrics, and human-readable trajectory steps
   * directly from the append-only session event log.
   */
  export function projectTimeline(events: readonly SessionEventRecord[]): SessionEventTimeline {
    const summary = projectSummary(events)
    let inputTokens = 0
    let outputTokens = 0
    let reasoningTokens = 0
    let cacheReadTokens = 0
    let cacheWriteTokens = 0
    let cost = 0
    let toolDurationMs = 0
    let toolErrorCount = 0
    let assistantErrorCount = 0
    const toolByPartID = new Map<string, string>()

    const entries: SessionEventTimelineEntry[] = events.map((event) => {
      const p = event.payload
      if (event.kind === "tool_call" && typeof p.tool === "string") {
        toolByPartID.set(event.ref_id, p.tool)
      }
      const tool =
        typeof p.tool === "string"
          ? p.tool
          : event.kind === "tool_result"
            ? toolByPartID.get(event.ref_id)
            : undefined
      const finish = typeof p.finish === "string" ? p.finish : undefined
      const outcome = typeof p.outcome === "string" ? p.outcome : undefined
      const durationMs =
        typeof p.duration_ms === "number" && Number.isFinite(p.duration_ms) ? p.duration_ms : undefined
      const model =
        typeof p.provider_id === "string" && typeof p.model_id === "string"
          ? `${p.provider_id}/${p.model_id}`
          : typeof p.model_id === "string"
            ? p.model_id
            : undefined
      const error =
        typeof p.error_name === "string"
          ? p.error_name
          : typeof p.error_kind === "string"
            ? p.error_kind
            : undefined

      let totalTokens: number | undefined
      let turnCacheRead: number | undefined
      if (event.kind === "assistant_turn") {
        if (error || finish === "error") assistantErrorCount += 1
        if (typeof p.cost === "number" && Number.isFinite(p.cost)) {
          cost += p.cost
        }
        if (p.tokens && typeof p.tokens === "object" && !Array.isArray(p.tokens)) {
          const tok = p.tokens as {
            total?: unknown
            input?: unknown
            output?: unknown
            reasoning?: unknown
            cache?: { read?: unknown; write?: unknown }
          }
          const inp = typeof tok.input === "number" ? tok.input : 0
          const out = typeof tok.output === "number" ? tok.output : 0
          const reas = typeof tok.reasoning === "number" ? tok.reasoning : 0
          const cRead = typeof tok.cache?.read === "number" ? tok.cache.read : 0
          const cWrite = typeof tok.cache?.write === "number" ? tok.cache.write : 0
          inputTokens += inp
          outputTokens += out
          reasoningTokens += reas
          cacheReadTokens += cRead
          cacheWriteTokens += cWrite
          turnCacheRead = cRead
          totalTokens =
            typeof tok.total === "number" && tok.total > 0 ? tok.total : inp + out + reas + cRead + cWrite
        }
      }
      if (event.kind === "tool_result") {
        if (durationMs !== undefined) toolDurationMs += durationMs
        if (outcome === "failed" || outcome === "error") toolErrorCount += 1
      }

      const label = (() => {
        switch (event.kind) {
          case "user_input":
            return `user_input (${typeof p.agent === "string" ? p.agent : "user"})`
          case "assistant_turn":
            return `assistant_turn${model ? ` [${model}]` : ""}${finish ? ` finish=${finish}` : " started"}${error ? ` error=${error}` : ""}`
          case "tool_call":
            return `tool_call ${tool ?? event.ref_id}`
          case "tool_result":
            return `tool_result ${tool ?? event.ref_id} -> ${outcome ?? "unknown"}${durationMs !== undefined ? ` (${durationMs}ms)` : ""}${typeof p.title === "string" && p.title ? `: ${p.title}` : ""}`
          case "compaction_checkpoint":
            return `compaction_checkpoint (auto=${Boolean(p.auto)}${p.overflow ? ", overflow=true" : ""})`
          case "permission_decision":
            return `permission_decision (${typeof p.decision === "string" ? p.decision : event.ref_id})`
          case "session_control":
            return `session_control (${typeof p.control_kind === "string" ? p.control_kind : typeof p.action === "string" ? p.action : event.ref_id})`
        }
      })()

      return {
        seq: event.seq,
        kind: event.kind,
        refID: event.ref_id,
        timeCreated: event.time_created,
        label,
        ...(tool ? { tool } : {}),
        ...(outcome ? { outcome } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(finish ? { finish } : {}),
        ...(model ? { model } : {}),
        ...(totalTokens !== undefined ? { totalTokens } : {}),
        ...(turnCacheRead !== undefined ? { cacheReadTokens: turnCacheRead } : {}),
        ...(error ? { error } : {}),
      }
    })

    return {
      summary,
      totals: {
        inputTokens,
        outputTokens,
        reasoningTokens,
        cacheReadTokens,
        cacheWriteTokens,
        cost: Number(cost.toFixed(8)),
        toolDurationMs,
        toolErrorCount,
        assistantErrorCount,
      },
      entries,
    }
  }

  /**
   * Deterministic SOTA Harness Benchmark Scorecard computed directly from a
   * Session's append-only `SessionEventLog` rollout. Evaluates first-turn
   * prompt overhead, overall & follow-up KV cache hit rates, tool failure rate,
   * PTC (`run_script`) adoption, and watermark-latched observation micro-compaction
   * savings without any extra model call.
   */
  export function evaluateHarnessScorecard(
    sessionID: string,
    preloadedEvents?: readonly SessionEventRecord[],
  ): HarnessBenchmarkScorecard {
    const events = preloadedEvents?.filter((event) => event.session_id === sessionID) ?? list(sessionID)
    const timeline = projectTimeline(events)

    interface CompletedAssistantSample {
      readonly refID: string
      readonly identity: SessionEventRecord["payload"]
      readonly promptTokens: number
      readonly cacheReadTokens: number
    }
    const completedAssistantByRef = new Map<string, CompletedAssistantSample>()
    const revealAssistantRefIDs = new Set<string>()
    let repeatCallAdvisories = 0
    let repeatCallSoftWarnings = 0
    let repeatCallHardBreaks = 0
    let capabilityToolRevealEvents = 0

    for (const event of events) {
      if (event.kind === "tool_result") {
        const p = event.payload
        const guard = parseRepeatCallGuardTelemetry(p.repeat_guard)
        if (guard?.action === "advisory") {
          repeatCallAdvisories += 1
        } else if (guard?.action === "soft_warn" || p.error_kind === "repeated-tool-call-warning") {
          repeatCallSoftWarnings += 1
        } else if (guard?.action === "hard_break" || p.error_kind === "repeated-tool-call-hard-break") {
          repeatCallHardBreaks += 1
        }
        if (
          p.tool === "capability_search" &&
          p.outcome === "completed" &&
          typeof p.capability_reveal_tools === "number" &&
          p.capability_reveal_tools > 0
        ) {
          capabilityToolRevealEvents += 1
          // Completion and delivery order can differ. Only the persisted
          // owner can associate a reveal with an assistant step.
          if (typeof p.message_id === "string" && p.message_id) revealAssistantRefIDs.add(p.message_id)
        }
        continue
      }
      if (event.kind !== "assistant_turn") continue
      const p = event.payload
      const tok =
        p.tokens && typeof p.tokens === "object" && !Array.isArray(p.tokens)
          ? (p.tokens as {
              input?: unknown
              output?: unknown
              reasoning?: unknown
              cache?: { read?: unknown; write?: unknown }
            })
          : undefined
      const inp = typeof tok?.input === "number" ? tok.input : 0
      const out = typeof tok?.output === "number" ? tok.output : 0
      const reas = typeof tok?.reasoning === "number" ? tok.reasoning : 0
      const cRead = typeof tok?.cache?.read === "number" ? tok.cache.read : 0
      const cWrite = typeof tok?.cache?.write === "number" ? tok.cache.write : 0
      const promptTokens = inp + cRead + cWrite
      const isCompleted =
        p.completed_at !== undefined ||
        typeof p.finish === "string" ||
        promptTokens > 0 ||
        out > 0 ||
        reas > 0
      if (!isCompleted) continue
      completedAssistantByRef.set(event.ref_id, {
        refID: event.ref_id,
        identity: p,
        promptTokens,
        cacheReadTokens: cRead,
      })
    }

    const completedSamples = [...completedAssistantByRef.values()]
    const userTurns = timeline.summary.counts.user_input
    const assistantTurns = completedSamples.length
    const avgAssistantTurnsPerUserTurn =
      userTurns > 0 ? Number((assistantTurns / userTurns).toFixed(2)) : assistantTurns

    const firstTurnPromptTokens = completedSamples[0]?.promptTokens ?? 0
    const uncachedInputTokens = timeline.totals.inputTokens
    const cacheReadTokens = timeline.totals.cacheReadTokens
    const cacheWriteTokens = timeline.totals.cacheWriteTokens
    const totalPromptTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
    const cacheHitRatePct =
      totalPromptTokens > 0 ? Number(((cacheReadTokens / totalPromptTokens) * 100).toFixed(2)) : 0
    const cacheTelemetryActive = cacheReadTokens > 0 || cacheWriteTokens > 0

    function cacheGroup() {
      return { turns: 0, prompt: 0, read: 0 }
    }
    function count(group: ReturnType<typeof cacheGroup>, sample: CompletedAssistantSample) {
      group.turns++
      group.prompt += sample.promptTokens
      group.read += sample.cacheReadTokens
    }
    function rate({ prompt, read }: ReturnType<typeof cacheGroup>) {
      return prompt > 0 ? Number(((read / prompt) * 100).toFixed(2)) : null
    }
    const followUp = cacheGroup()
    const postReveal = cacheGroup()
    const steady = cacheGroup()
    const crossInput = cacheGroup()
    let otherFollowUpTurns = 0
    let estimatedRevealCacheLossTokens = 0

    for (let idx = 1; idx < completedSamples.length; idx += 1) {
      const prev = completedSamples[idx - 1]!
      const curr = completedSamples[idx]!
      count(followUp, curr)
      // A new input rematerializes the role's tool surface. It may drop
      // closed connections even when no capability search occurred.
      const before = prev.identity
      const after = curr.identity
      if (
        prev.promptTokens <= 0 ||
        curr.promptTokens <= 0 ||
        typeof before.parent_id !== "string" || !before.parent_id ||
        typeof after.parent_id !== "string" || !after.parent_id ||
        !["agent", "provider_id", "model_id"].every(
          (key) => typeof before[key] === "string" && before[key] && before[key] === after[key],
        )
      ) {
        otherFollowUpTurns++
      } else if (before.parent_id !== after.parent_id) {
        count(crossInput, curr)
      } else if (revealAssistantRefIDs.has(prev.refID)) {
        count(postReveal, curr)
        if (cacheTelemetryActive) {
          const overlap = Math.min(prev.promptTokens, curr.promptTokens)
          estimatedRevealCacheLossTokens += Math.max(0, overlap - curr.cacheReadTokens)
        }
      } else {
        count(steady, curr)
      }
    }
    const followUpCacheHitRatePct = rate(followUp) ?? cacheHitRatePct
    const postRevealFollowUpTurns = postReveal.turns
    const postRevealCacheHitRatePct = rate(postReveal)
    const steadyFollowUpCacheHitRatePct = rate(steady)

    const toolCalls = timeline.summary.counts.tool_call
    const toolErrorCount = timeline.totals.toolErrorCount
    const toolErrorRatePct = toolCalls > 0 ? Number(((toolErrorCount / toolCalls) * 100).toFixed(2)) : 0
    const ptcScriptCalls = timeline.summary.toolCallCounts["run_script"] ?? 0
    const capabilitySearchCalls = timeline.summary.toolCallCounts["capability_search"] ?? 0

    let microCompactionEvents = 0
    let microCompactionPartsMasked = 0
    let microCompactionCharsSaved = 0
    for (const event of events) {
      if (event.kind === "session_control" && event.payload.control_kind === ToolContextPruning.CONTROL_KIND) {
        microCompactionEvents += 1
        if (typeof event.payload.part_count === "number") {
          microCompactionPartsMasked += event.payload.part_count
        }
        if (typeof event.payload.chars_saved === "number") {
          microCompactionCharsSaved += event.payload.chars_saved
        }
      }
    }

    const findings: string[] = []
    let verdict: HarnessScorecardVerdict = "sota_healthy"

    if (assistantTurns === 0) {
      verdict = "insufficient_data"
      findings.push("No completed assistant turns recorded in session event log yet.")
    } else {
      if (timeline.totals.assistantErrorCount > 0) {
        findings.push(
          `Recorded ${timeline.totals.assistantErrorCount} assistant turn error(s); inspect rollout timeline for provider or protocol failures.`,
        )
      }
      if (repeatCallHardBreaks > 0) {
        findings.push(
          `Repeat-call hard circuit breaker tripped ${repeatCallHardBreaks} time(s) (advisories=${repeatCallAdvisories}, soft_warnings=${repeatCallSoftWarnings}); inspect stuck tool loops.`,
        )
      }
      if (toolCalls >= 4 && toolErrorRatePct > 25) {
        findings.push(
          `Tool failure rate is ${toolErrorRatePct}% (${toolErrorCount}/${toolCalls}); review tool schemas or sandbox constraints.`,
        )
      }
      if (firstTurnPromptTokens > 25_000) {
        findings.push(
          `First-turn prompt consumed ${firstTurnPromptTokens} tokens (>25,000); verify deferred capability discovery is active.`,
        )
      }
      if (assistantTurns >= 2 && cacheTelemetryActive && followUpCacheHitRatePct < 50) {
        findings.push(
          `Follow-up KV cache hit rate is ${followUpCacheHitRatePct}% (<50%). Compare same-input and cross-input steps before attributing a prefix change.`,
        )
      }
      const revealDropPct =
        steadyFollowUpCacheHitRatePct !== null && postRevealCacheHitRatePct !== null
          ? steadyFollowUpCacheHitRatePct - postRevealCacheHitRatePct
          : 0
      if (
        postRevealFollowUpTurns > 0 &&
        cacheTelemetryActive &&
        (estimatedRevealCacheLossTokens >= 2_000 || revealDropPct >= 20)
      ) {
        const steadyNote =
          steadyFollowUpCacheHitRatePct !== null ? ` vs ${steadyFollowUpCacheHitRatePct}% steady follow-up` : ""
        findings.push(
          `capability_search tool-table reveal(s) preceded ${postRevealFollowUpTurns} follow-up turn(s) with ${postRevealCacheHitRatePct ?? 0}% KV cache hit${steadyNote} (estimated ~${estimatedRevealCacheLossTokens} re-prefilled prefix tokens).`,
        )
      }
      if (findings.length > 0) {
        verdict = "needs_attention"
      }
    }

    return {
      sessionID,
      totalEvents: timeline.summary.totalEvents,
      userTurns,
      assistantTurns,
      avgAssistantTurnsPerUserTurn,
      firstTurnPromptTokens,
      totalPromptTokens,
      uncachedInputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens: timeline.totals.outputTokens,
      reasoningTokens: timeline.totals.reasoningTokens,
      cacheHitRatePct,
      followUpCacheHitRatePct,
      totalCost: timeline.totals.cost,
      toolCalls,
      toolErrorCount,
      toolErrorRatePct,
      totalToolDurationMs: timeline.totals.toolDurationMs,
      ptcScriptCalls,
      repeatCallAdvisories,
      repeatCallSoftWarnings,
      repeatCallHardBreaks,
      capabilitySearchCalls,
      capabilityToolRevealEvents,
      postRevealFollowUpTurns,
      postRevealCacheHitRatePct,
      steadyFollowUpTurns: steady.turns,
      steadyFollowUpCacheHitRatePct,
      crossInputTurns: crossInput.turns,
      crossInputCacheHitRatePct: rate(crossInput),
      otherFollowUpTurns,
      estimatedRevealCacheLossTokens,
      microCompactionEvents,
      microCompactionPartsMasked,
      microCompactionCharsSaved,
      compactionCheckpoints: timeline.summary.counts.compaction_checkpoint,
      assistantErrorCount: timeline.totals.assistantErrorCount,
      verdict,
      findings,
    }
  }

  export function formatHarnessScorecard(scorecard: HarnessBenchmarkScorecard, lineEnding = "\n"): string {
    const hasRepeatGuard =
      scorecard.repeatCallAdvisories > 0 ||
      scorecard.repeatCallSoftWarnings > 0 ||
      scorecard.repeatCallHardBreaks > 0
    const hasCapabilityReveal = scorecard.capabilitySearchCalls > 0 || scorecard.capabilityToolRevealEvents > 0
    const formatRate = (value: number | null) => value === null ? "n/a" : `${value}%`
    const lines = [
      `Harness Benchmark Scorecard: ${scorecard.sessionID}`,
      `Verdict: ${scorecard.verdict.toUpperCase()}`,
      `Turns: ${scorecard.userTurns} user / ${scorecard.assistantTurns} assistant (avg ${scorecard.avgAssistantTurnsPerUserTurn} assistant/user)`,
      `Prompt tokens: first_turn=${scorecard.firstTurnPromptTokens} | total_prompt=${scorecard.totalPromptTokens} (uncached=${scorecard.uncachedInputTokens}, cache_read=${scorecard.cacheReadTokens}, cache_write=${scorecard.cacheWriteTokens})`,
      `KV Cache hit rate: overall=${scorecard.cacheHitRatePct}% | follow_up=${scorecard.followUpCacheHitRatePct}%`,
      [
        `same_input_steady=${scorecard.steadyFollowUpTurns} (hit=${formatRate(scorecard.steadyFollowUpCacheHitRatePct)})`,
        `post_reveal=${scorecard.postRevealFollowUpTurns} (hit=${formatRate(scorecard.postRevealCacheHitRatePct)})`,
        `cross_input=${scorecard.crossInputTurns} (hit=${formatRate(scorecard.crossInputCacheHitRatePct)})`,
        `unclassified=${scorecard.otherFollowUpTurns}`,
      ].join(" | "),
      `Output tokens: output=${scorecard.outputTokens} | reasoning=${scorecard.reasoningTokens} | cost=$${scorecard.totalCost}`,
      `Tools: calls=${scorecard.toolCalls} | errors=${scorecard.toolErrorCount} (${scorecard.toolErrorRatePct}%) | duration=${scorecard.totalToolDurationMs}ms | ptc_scripts=${scorecard.ptcScriptCalls}`,
      ...(hasRepeatGuard
        ? [
            `Repeat-call guard: advisories=${scorecard.repeatCallAdvisories} | soft_warnings=${scorecard.repeatCallSoftWarnings} | hard_breaks=${scorecard.repeatCallHardBreaks}`,
          ]
        : []),
      ...(hasCapabilityReveal
        ? [
            `Capability reveals: searches=${scorecard.capabilitySearchCalls} | tool_table_reveals=${scorecard.capabilityToolRevealEvents} | est_loss_tokens=${scorecard.estimatedRevealCacheLossTokens}`,
          ]
        : []),
      `Context management: micro_compactions=${scorecard.microCompactionEvents} (masked_parts=${scorecard.microCompactionPartsMasked}, chars_saved=${scorecard.microCompactionCharsSaved}) | full_compactions=${scorecard.compactionCheckpoints}`,
      ...(scorecard.findings.length > 0 ? ["Findings:", ...scorecard.findings.map((f) => `  - ${f}`)] : []),
    ]
    return lines.join(lineEnding)
  }

  /** Subscribes to same-process post-commit event-log appends for one Session. */
  export function subscribeWake(sessionID: string, listener: () => void): () => void {
    let listeners = wakeWaiters.get(sessionID)
    if (!listeners) {
      listeners = new Set()
      wakeWaiters.set(sessionID, listeners)
    }
    listeners.add(listener)
    return () => {
      const current = wakeWaiters.get(sessionID)
      current?.delete(listener)
      if (current?.size === 0) wakeWaiters.delete(sessionID)
    }
  }

  /**
   * Subscribes to cross-process SQLite commits using OS filesystem watch events
   * on the database/WAL directory gated by `PRAGMA data_version`, avoiding
   * repeating timer-based SQLite polling while a session sits in standby.
   */
  export function subscribeExternalDatabaseWake(listener: () => void): () => void {
    const dbPath = Database.Path()
    if (!dbPath || dbPath === ":memory:") return () => {}
    const directory = path.dirname(dbPath)
    const baseName = path.basename(dbPath)
    let lastVersion = readDataVersion()
    let closed = false
    let watcher: fs.FSWatcher | undefined
    try {
      watcher = fs.watch(directory, { persistent: false }, (_eventType, filename) => {
        if (closed) return
        if (filename && !String(filename).startsWith(baseName)) return
        const nextVersion = readDataVersion()
        if (nextVersion !== undefined && nextVersion !== lastVersion) {
          lastVersion = nextVersion
          listener()
        }
      })
      watcher.on("error", () => {
        // Ignore transient OS watch errors; same-process event subscriptions remain authoritative.
      })
    } catch {
      return () => {}
    }
    return () => {
      closed = true
      try {
        watcher?.close()
      } catch {
        // Best-effort watcher cleanup.
      }
    }
  }
}
