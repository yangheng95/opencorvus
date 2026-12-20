import { AsyncLocalStorage } from "node:async_hooks"
import fs from "node:fs"
import path from "node:path"
import z from "zod"
import { Database, and, asc, desc, eq, getColumns, gt, inArray, lte, sql, type SQL } from "@/storage/db"
import { SessionEventTable, SessionTable, type SessionEventKind } from "./session.sql"
import { invalidRollout, packRolloutResources, readRolloutArtifacts, RolloutImportError } from "./rollout-resources"
import { packRolloutOutputs } from "./rollout-outputs"
import type { Message } from "./message"
import { ToolContextPruning } from "./tool-context-pruning"
import { Log } from "@/util/log"
import { runOutsideInstanceContext } from "@/project/instance"
import {
  SessionEventKindSchema,
  SessionEventRolloutLineSchema,
  type SessionEventRolloutLine,
  ROLLOUT_HYDRATION_KEY,
  buildRolloutHydrationMessages,
  emptyRolloutProject,
  insertRolloutMessages,
  prepareRolloutImport,
} from "./rollout-hydration"
export {
  SessionEventKindSchema,
  SessionEventRolloutLineSchema,
  type SessionEventRolloutLine,
  type RolloutHydrationMessage,
} from "./rollout-hydration"

const log = Log.create({ service: "session.event-log" })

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
  readonly action?: string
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
  readonly followUpCacheHitRatePct: number | null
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

type WakeListener = (batch: readonly Readonly<Pick<SessionEventRecord, "seq" | "kind">>[]) => void
const wakeWaiters = new Map<string, Set<WakeListener>>()

function notifyWake(sessionID: string, batch: readonly SessionEventRecord[]): void {
  const listeners = wakeWaiters.get(sessionID)
  if (!listeners || listeners.size === 0) return
  for (const listener of [...listeners]) {
    try {
      listener(batch)
    } catch (error) {
      log.warn("session event-log wake listener failed", {
        sessionID,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

const externalWatches = new Map<string, ReturnType<typeof watchDatabase>>()

function readDataVersion(filename: string) {
  try {
    // A late file event must not open a connection or compare versions across handles.
    if (!Database.hasOpenConnection() || Database.Client().$client.filename !== filename) return
    const [row] = Database.allFinalized<{ data_version: number }>("PRAGMA data_version")
    if (row) return { epoch: Database.physicalConnectionEpoch(), version: row.data_version }
  } catch {
    return undefined
  }
}

function watchDatabase(filename: string) {
  const listeners = new Set<() => void>()
  const base = path.basename(filename)
  let last = readDataVersion(filename)
  let watcher: fs.FSWatcher | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let retryMs = 0

  let verification: ReturnType<typeof setTimeout> | undefined
  let verificationMs = 0

  function check() {
    if (!listeners.size || verification) return
    const next = readDataVersion(filename)
    if (!next) {
      // A native edge is outstanding until this connection can verify it.
      // Watch reopening and version verification own independent timers.
      verificationMs = Math.min(verificationMs ? verificationMs * 2 : 50, 5000)
      verification = setTimeout(() => {
        verification = undefined
        check()
      }, verificationMs)
      verification.unref()
      return
    }
    verificationMs = 0
    if (next.epoch === last?.epoch && next.version === last.version) return
    last = next
    for (const wake of [...listeners]) {
      if (!listeners.has(wake)) continue
      try {
        wake()
      } catch (error) {
        log.warn("external database wake listener failed", { error })
      }
    }
  }

  // Back off only while the native watch is unavailable. No idle polling.
  function retryOpen() {
    if (!listeners.size || retry) return
    retryMs = Math.min(retryMs ? retryMs * 2 : 250, 5_000)
    retry = setTimeout(() => {
      retry = undefined
      start(true)
    }, retryMs)
    retry.unref()
  }

  function start(recovering = false) {
    if (watcher || retry || !listeners.size) return
    try {
      const current = fs.watch(path.dirname(filename), { persistent: false }, (_, file) => {
        if (watcher !== current || (file && !String(file).startsWith(base))) return
        recovering = false
        retryMs = 0
        check()
      })
      watcher = current
      current.on("error", error => {
        log.warn("external database watch failed", { error })
        current.close()
      })
      current.once("close", () => {
        if (watcher !== current) return
        watcher = undefined
        if (!listeners.size) return
        if (recovering) retryOpen()
        else start(true)
      })
      if (recovering) check()
    } catch (error) {
      log.warn("external database watch unavailable", { error })
      retryOpen()
    }
  }
  return {
    listeners,
    start,
    close() {
      if (retry) clearTimeout(retry)
      if (verification) clearTimeout(verification)
      watcher?.close()
    },
  }
}

export namespace SessionEventLog {
  export const ImportError = RolloutImportError

  /**
   * Appends one immutable event with strictly monotonic `(session_id, seq)`
   * inside the caller's active SQLite write transaction and registers a
   * post-commit in-process wake notification.
   */
  export function appendInTransaction(
    db: Database.TxOrDb,
    input: AppendSessionEventInput,
  ): SessionEventRecord {
    return appendBatchInTransaction(db, input.sessionID, [input])[0]!
  }

  const EVENT_BATCH_SIZE = 100

  /** Allocate one contiguous sequence under the writer lock. Wake readers after the whole batch commits. */
  export function appendBatchInTransaction(
    db: Database.TxOrDb,
    sessionID: string,
    events: readonly Omit<AppendSessionEventInput, "sessionID">[],
  ): SessionEventRecord[] {
    if (!events.length) return []
    let seq = latestSeq(sessionID)
    const rows = events.map(event => ({
      session_id: sessionID,
      seq: ++seq,
      kind: event.kind,
      ref_id: event.refID,
      payload: event.payload,
      time_created: event.timeCreated ?? Date.now(),
    }))
    for (let index = 0; index < rows.length; index += EVENT_BATCH_SIZE) {
      db.insert(SessionEventTable).values(rows.slice(index, index + EVENT_BATCH_SIZE)).run()
    }
    Database.effect(() => notifyWake(sessionID, rows))
    return rows
  }

  export function append(input: AppendSessionEventInput): SessionEventRecord {
    return Database.immediateTransaction((db) => appendInTransaction(db, input))
  }

  export function latestSeq(sessionID: string, kind?: SessionEventKind): number {
    return Database.use((db) => {
      const row = db
        .select({ seq: SessionEventTable.seq })
        .from(SessionEventTable)
        .where(and(
          eq(SessionEventTable.session_id, sessionID),
          kind === undefined ? undefined : eq(SessionEventTable.kind, kind),
        ))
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
    omitPayloadFields?: readonly string[]
  }

  function readEvents(db: Database.TxOrDb, conditions: SQL[], filter: EventFilter): SessionEventRecord[] {
    if (filter.kinds?.length) conditions.push(inArray(SessionEventTable.kind, [...filter.kinds]))
    if (filter.refID !== undefined) conditions.push(eq(SessionEventTable.ref_id, filter.refID))
    if (filter.controlKind !== undefined) {
      conditions.push(eq(sql`json_extract(${SessionEventTable.payload}, '$.control_kind')`, filter.controlKind))
    }
    const order = filter.newestFirst ? desc(SessionEventTable.seq) : asc(SessionEventTable.seq)
    const paths = filter.omitPayloadFields?.map(field => sql`${"$." + field}`)
    const payload = paths?.length
      ? sql`json_remove(${SessionEventTable.payload}, ${sql.join(paths, sql`, `)})`.mapWith(SessionEventTable.payload)
      : SessionEventTable.payload
    const query = db.select({ ...getColumns(SessionEventTable), payload })
      .from(SessionEventTable).where(and(...conditions)).orderBy(order)
    return filter.limit === undefined ? query.all() : query.limit(filter.limit).all()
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
  export async function exportJsonl(sessionID: string): Promise<string> {
    const snapshot = Database.transaction((db) => {
      const events = readEvents(db, [eq(SessionEventTable.session_id, sessionID)], {})
      if (!events.length) return
      const { projectID } = db.select({ projectID: SessionTable.project_id }).from(SessionTable)
        .where(eq(SessionTable.id, sessionID)).get()!
      const messages = buildRolloutHydrationMessages(db, sessionID)
      return { events, messages, projectID, artifacts: readRolloutArtifacts(db, sessionID, projectID, messages) }
    })
    if (!snapshot) return ""
    const { events, messages, projectID, artifacts } = snapshot
    if (messages.length) {
      const resources = await packRolloutResources(projectID, messages, artifacts)
      const outputs = await packRolloutOutputs(projectID, sessionID, messages)
      events[0]!.payload = { ...events[0]!.payload, [ROLLOUT_HYDRATION_KEY]: { version: 4, messages, resources, outputs } }
    }
    return events.map((event) => JSON.stringify({ version: 1, ...event })).join("\n")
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

  /** Imports validated JSONL Rollout lines (and hydrates self-contained message bundles when present) into `targetSessionID` atomically. */
  export async function importJsonl(targetSessionID: string, jsonl: string): Promise<SessionEventRecord[]> {
    const lines = parseJsonl(jsonl)
    if (lines.length === 0) return []
    const prepared = await prepareRolloutImport(targetSessionID, lines)
    return Database.immediateTransaction((db) => {
      if (prepared) {
        if (emptyRolloutProject(db, targetSessionID) !== prepared.projectID) invalidRollout("Target project changed")
        insertRolloutMessages(db, prepared)
      }
      const { msgIdMap, partIdMap } = prepared ?? { msgIdMap: new Map<string, string>(), partIdMap: new Map<string, string>() }
      const events = lines.map((line) => {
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
        return { kind: line.kind, refID: remappedRefID, payload: cleanPayload, timeCreated: line.time_created }
      })
      return appendBatchInTransaction(db, targetSessionID, events)
    })
  }

  type SummaryGroup = { kind: SessionEventKind; seq: number; count: number; tool: string | null }

  /** Only tool calls require a payload lookup. Keep both aggregates in one read snapshot. */
  export function readSummary(sessionID: string): SessionEventSummary {
    const query = sql`
      SELECT kind, max(seq) AS seq, count(*) AS count, NULL AS tool, min(seq) AS firstSeq
      FROM ${SessionEventTable} WHERE session_id = ${sessionID} AND kind <> 'tool_call'
      GROUP BY kind
      UNION ALL
      SELECT kind, max(seq), count(*),
        CASE WHEN json_type(payload, '$.tool') = 'text' THEN json_extract(payload, '$.tool') END AS tool, min(seq)
      FROM ${SessionEventTable} WHERE session_id = ${sessionID} AND kind = 'tool_call'
      GROUP BY tool
      ORDER BY firstSeq
    `
    return summarize(Database.use(db => db.all<SummaryGroup>(query)))
  }

  export function projectSummary(events: readonly SessionEventRecord[]): SessionEventSummary {
    return summarize(events)
  }

  function summarize(events: readonly (SessionEventRecord | SummaryGroup)[]): SessionEventSummary {
    const counts: Record<SessionEventKind, number> = {
      user_input: 0,
      assistant_turn: 0,
      tool_call: 0,
      tool_result: 0,
      compaction_checkpoint: 0,
      permission_decision: 0,
      session_control: 0,
    }
    const toolCallCounts: Record<string, number> = Object.create(null)
    let totalEvents = 0
    let latestSeq = 0
    let lastCompactionSeq: number | undefined
    for (const event of events) {
      const count = "count" in event ? event.count : 1
      totalEvents += count
      counts[event.kind] += count
      if (event.seq > latestSeq) latestSeq = event.seq
      if (event.kind === "compaction_checkpoint") {
        lastCompactionSeq = Math.max(lastCompactionSeq ?? 0, event.seq)
      }
      if (event.kind === "tool_call") {
        const tool = "payload" in event ? event.payload.tool : event.tool
        if (typeof tool === "string") toolCallCounts[tool] = (toolCallCounts[tool] ?? 0) + count
      }
    }
    return {
      totalEvents,
      latestSeq,
      counts,
      toolCallCounts,
      ...(lastCompactionSeq !== undefined ? { lastCompactionSeq } : {}),
    }
  }

  function assistantStep(p: SessionEventRecord["payload"]) {
    const raw = p.tokens
    const tokens = raw && typeof raw === "object" && !Array.isArray(raw)
      ? raw as Partial<Message.Assistant["tokens"]>
      : undefined
    const input = typeof tokens?.input === "number" ? tokens.input : 0
    const output = typeof tokens?.output === "number" ? tokens.output : 0
    const reasoning = typeof tokens?.reasoning === "number" ? tokens.reasoning : 0
    const read = typeof tokens?.cache?.read === "number" ? tokens.cache.read : 0
    const write = typeof tokens?.cache?.write === "number" ? tokens.cache.write : 0
    const prompt = input + read + write
    const total = typeof tokens?.total === "number" && tokens.total > 0 ? tokens.total : prompt + output + reasoning
    const completed = p.completed_at !== undefined || typeof p.finish === "string" ||
      prompt > 0 || output > 0 || reasoning > 0
    return { completed, input, output, reasoning, read, write, prompt, total: tokens ? total : undefined }
  }

  /**
   * Pure-function chronological Rollout projection deriving token/cache/cost
   * totals, tool latency/error metrics, and human-readable trajectory steps
   * directly from the append-only session event log.
   */
  export function projectTimeline(events: readonly SessionEventRecord[]): SessionEventTimeline {
    const entries: SessionEventTimelineEntry[] = []
    return { ...projectMetrics(events, { entries }), entries }
  }

  interface CompletedAssistantSample {
    readonly refID: string
    readonly identity: SessionEventRecord["payload"]
    readonly promptTokens: number
    readonly cacheReadTokens: number
  }

  function projectMetrics(
    events: readonly SessionEventRecord[],
    output: { entries: SessionEventTimelineEntry[] } | { samples: Map<string, CompletedAssistantSample> },
  ) {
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

    for (const event of events) {
      const p = event.payload
      const finish = typeof p.finish === "string" ? p.finish : undefined
      const outcome = typeof p.outcome === "string" ? p.outcome : undefined
      const durationMs =
        typeof p.duration_ms === "number" && Number.isFinite(p.duration_ms) ? p.duration_ms : undefined
      const error =
        typeof p.error_name === "string"
          ? p.error_name
          : typeof p.error_kind === "string"
            ? p.error_kind
            : undefined

      const step = event.kind === "assistant_turn" ? assistantStep(p) : undefined
      if (step) {
        if (error || finish === "error") assistantErrorCount += 1
        if (typeof p.cost === "number" && Number.isFinite(p.cost)) {
          cost += p.cost
        }
        inputTokens += step.input
        outputTokens += step.output
        reasoningTokens += step.reasoning
        cacheReadTokens += step.read
        cacheWriteTokens += step.write
      }
      if (event.kind === "tool_result") {
        if (durationMs !== undefined) toolDurationMs += durationMs
        if (outcome === "failed" || outcome === "error") toolErrorCount += 1
      }

      if ("samples" in output) {
        if (step?.completed) {
          output.samples.set(event.ref_id, {
            refID: event.ref_id, identity: p, promptTokens: step.prompt, cacheReadTokens: step.read,
          })
        }
        continue
      }

      if (event.kind === "tool_call" && typeof p.tool === "string") {
        toolByPartID.set(event.ref_id, p.tool)
      }
      const action = event.kind === "session_control" && typeof p.action === "string" ? p.action : undefined
      const tool =
        typeof p.tool === "string"
          ? p.tool
          : event.kind === "tool_result"
            ? toolByPartID.get(event.ref_id)
            : undefined
      const model =
        typeof p.provider_id === "string" && typeof p.model_id === "string"
          ? `${p.provider_id}/${p.model_id}`
          : typeof p.model_id === "string"
            ? p.model_id
            : undefined
      const label = (() => {
        switch (event.kind) {
          case "user_input":
            return `user_input (${typeof p.agent === "string" ? p.agent : "user"})`
          case "assistant_turn": {
            const status = finish ? `finish=${finish}` : step?.completed ? "completed" : "started"
            return `assistant_turn${model ? ` [${model}]` : ""} ${status}${error ? ` error=${error}` : ""}`
          }
          case "tool_call":
            return `tool_call ${tool ?? event.ref_id}`
          case "tool_result":
            return `tool_result ${tool ?? event.ref_id} -> ${outcome ?? "unknown"}${durationMs !== undefined ? ` (${durationMs}ms)` : ""}${typeof p.title === "string" && p.title ? `: ${p.title}` : ""}`
          case "compaction_checkpoint":
            return `compaction_checkpoint (auto=${Boolean(p.auto)}${p.overflow ? ", overflow=true" : ""})`
          case "permission_decision":
            return `permission_decision (${typeof p.decision === "string" ? p.decision : event.ref_id})`
          case "session_control":
            if (typeof p.control_kind !== "string") return `session_control (${action ?? event.ref_id})`
            return `session_control (${p.control_kind})${action ? ` -> ${action}` : ""}`
        }
      })()

      output.entries.push({
        seq: event.seq,
        kind: event.kind,
        refID: event.ref_id,
        timeCreated: event.time_created,
        label,
        ...(action ? { action } : {}),
        ...(tool ? { tool } : {}),
        ...(outcome ? { outcome } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(finish ? { finish } : {}),
        ...(model ? { model } : {}),
        ...(step?.total !== undefined ? { totalTokens: step.total, cacheReadTokens: step.read } : {}),
        ...(error ? { error } : {}),
      })
    }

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
    const completedAssistantByRef = new Map<string, CompletedAssistantSample>()
    const timeline = projectMetrics(events, { samples: completedAssistantByRef })
    const revealAssistantRefIDs = new Set<string>()
    let repeatCallAdvisories = 0
    let repeatCallSoftWarnings = 0
    let repeatCallHardBreaks = 0
    let capabilityToolRevealEvents = 0
    let microCompactionEvents = 0
    const masks = new Map<string, ToolContextPruning.Receipt>()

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
      } else if (event.kind === "session_control" && event.payload.control_kind === ToolContextPruning.CONTROL_KIND) {
        microCompactionEvents += 1
        for (const [id, receipt] of ToolContextPruning.validReceipts(event.payload.receipts)) masks.set(id, receipt)
      }
    }

    // Forks and imports rebind receipts. Count only the completed result owned by the recorded assistant.
    let microCompactionPartsMasked = 0
    let microCompactionCharsSaved = 0
    if (masks.size) {
      for (const event of events) {
        if (event.kind !== "tool_result" || event.payload.outcome !== "completed") continue
        const receipt = masks.get(event.ref_id)
        if (!receipt || receipt.sourceMessageID !== event.payload.message_id) continue
        microCompactionPartsMasked++
        microCompactionCharsSaved += receipt.charsBefore - receipt.charsAfter
        masks.delete(event.ref_id)
      }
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
    const followUpCacheHitRatePct = rate(followUp)
    const postRevealFollowUpTurns = postReveal.turns
    const postRevealCacheHitRatePct = rate(postReveal)
    const steadyFollowUpCacheHitRatePct = rate(steady)

    const toolCalls = timeline.summary.counts.tool_call
    const toolErrorCount = timeline.totals.toolErrorCount
    const toolErrorRatePct = toolCalls > 0 ? Number(((toolErrorCount / toolCalls) * 100).toFixed(2)) : 0
    const ptcScriptCalls = timeline.summary.toolCallCounts["run_script"] ?? 0
    const capabilitySearchCalls = timeline.summary.toolCallCounts["capability_search"] ?? 0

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
      if (followUpCacheHitRatePct !== null && cacheTelemetryActive && followUpCacheHitRatePct < 50) {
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
      `KV Cache hit rate: overall=${scorecard.cacheHitRatePct}% | follow_up=${formatRate(scorecard.followUpCacheHitRatePct)}`,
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
  export function subscribeWake(sessionID: string, listener: WakeListener): () => void {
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
    const filename = Database.Client().$client.filename
    if (!filename || filename === ":memory:") return () => {}
    const watch = externalWatches.get(filename) ?? watchDatabase(filename)
    externalWatches.set(filename, watch)
    const wake = Database.runOutsideContext(() => AsyncLocalStorage.bind(listener))
    watch.listeners.add(wake)
    Database.runOutsideContext(() => runOutsideInstanceContext(watch.start))
    return () => {
      if (!watch.listeners.delete(wake) || watch.listeners.size) return
      externalWatches.delete(filename)
      watch.close()
    }
  }
}
