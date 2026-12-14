import fs from "node:fs"
import path from "node:path"
import z from "zod"
import { Database, and, asc, desc, eq, gt, inArray, lte } from "@/storage/db"
import { SessionEventTable, type SessionEventKind } from "./session.sql"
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

  export function list(
    sessionID: string,
    options?: {
      afterSeq?: number
      throughSeq?: number
      kinds?: readonly SessionEventKind[]
      limit?: number
    },
  ): SessionEventRecord[] {
    return Database.use((db) => {
      const conditions = [eq(SessionEventTable.session_id, sessionID)]
      if (options?.afterSeq !== undefined) {
        conditions.push(gt(SessionEventTable.seq, options.afterSeq))
      }
      if (options?.throughSeq !== undefined) conditions.push(lte(SessionEventTable.seq, options.throughSeq))
      if (options?.kinds && options.kinds.length > 0) {
        conditions.push(inArray(SessionEventTable.kind, [...options.kinds]))
      }
      const query = db
        .select()
        .from(SessionEventTable)
        .where(and(...conditions))
        .orderBy(asc(SessionEventTable.seq))
      const rows = options?.limit !== undefined ? query.limit(options.limit).all() : query.all()
      return rows.map(mapRow)
    })
  }

  /**
   * Lists events strictly after the latest `checkpointKind` event in a single
   * SQLite snapshot, using `session_event_kind_idx` to avoid replaying pre-checkpoint history.
   */
  export function listAfterLatestKind(
    sessionID: string,
    options: {
      checkpointKind: SessionEventKind
      kinds: readonly SessionEventKind[]
      refID?: string
      limit?: number
    },
  ): SessionEventRecord[] {
    return Database.use((db) => {
      const checkpoint = db
        .select({ seq: SessionEventTable.seq })
        .from(SessionEventTable)
        .where(and(eq(SessionEventTable.session_id, sessionID), eq(SessionEventTable.kind, options.checkpointKind)))
        .orderBy(desc(SessionEventTable.seq))
        .limit(1)
        .get()
      const afterSeq = checkpoint?.seq ?? 0
      const conditions = [eq(SessionEventTable.session_id, sessionID), gt(SessionEventTable.seq, afterSeq)]
      if (options.refID !== undefined) conditions.push(eq(SessionEventTable.ref_id, options.refID))
      if (options.kinds.length > 0) {
        conditions.push(inArray(SessionEventTable.kind, [...options.kinds]))
      }
      const query = db
        .select()
        .from(SessionEventTable)
        .where(and(...conditions))
        .orderBy(asc(SessionEventTable.seq))
      const rows = options.limit !== undefined ? query.limit(options.limit).all() : query.all()
      return rows.map(mapRow)
    })
  }

  /** Exports a Session's ordered append-only event log as JSONL Rollout text. */
  export function exportJsonl(sessionID: string): string {
    const events = list(sessionID)
    return events
      .map((event) =>
        JSON.stringify({
          version: 1,
          session_id: event.session_id,
          seq: event.seq,
          kind: event.kind,
          ref_id: event.ref_id,
          time_created: event.time_created,
          payload: event.payload,
        }),
      )
      .join("\n")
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

  /** Imports validated JSONL Rollout lines into `targetSessionID` atomically. */
  export function importJsonl(targetSessionID: string, jsonl: string): SessionEventRecord[] {
    const lines = parseJsonl(jsonl)
    if (lines.length === 0) return []
    return Database.immediateTransaction((db) => {
      const latest = db
        .select({ seq: SessionEventTable.seq })
        .from(SessionEventTable)
        .where(eq(SessionEventTable.session_id, targetSessionID))
        .orderBy(desc(SessionEventTable.seq))
        .limit(1)
        .get()
      let nextSeq = (latest?.seq ?? 0) + 1
      const inserted: SessionEventRecord[] = lines.map((line) => ({
        session_id: targetSessionID,
        seq: nextSeq++,
        kind: line.kind,
        ref_id: line.ref_id,
        payload: line.payload,
        time_created: line.time_created,
      }))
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
      if (event.kind === "session_control" && event.payload.control_kind === "observation_micro_compaction") {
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
