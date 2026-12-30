import { RsiDomainError } from "@/rsi/types"
import { RsiBudgetLedger } from "@/rsi/budget-ledger"
import { NamedError } from "@opencorvus-ai/util/error"
import { DateTime, IANAZone } from "luxon"
import z from "zod"

import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Database, and, asc, eq, gte, inArray, lt, sql } from "@/storage/db"
import { Message } from "@/session/message"
import {
  SessionTable,
} from "@/session/session.sql"
import { ProviderUnmeasuredAttemptTable, ProviderUsageEventTable, type UsagePurpose } from "./usage.sql"
import { Identifier } from "@/id/id"
import { OfficialUsage } from "./official"

export namespace UsageLedger {
  export const Event = {
    Recorded: BusEvent.define(
      "usage.recorded",
      z.strictObject({
        usageID: z.string(),
        sessionID: z.string().optional(),
        purpose: z.string(),
      }),
    ),
  }

  function assertNonNegativeSafeInteger(value: number, field: string): void {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`UsageLedger.record requires a non-negative safe integer for ${field} (received ${String(value)})`)
    }
  }

  function assertNonNegativeFinite(value: number, field: string): void {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`UsageLedger.record requires a finite non-negative number for ${field} (received ${String(value)})`)
    }
  }

  export function record(input: {
    occurredAt?: number
    providerID: string
    modelID: string
    purpose?: UsagePurpose
    tokens: Message.TokenUsage
    costUSD: number
    billing: Message.BillingCoverage | undefined
    projectID?: string
    sessionID?: string
    agentID?: string
    providerActivityID?: string
    stepOrdinal?: number
    callID?: string
    onRecorded?: (usageID: string, db: Database.TxOrDb) => void
  }): string {
    if (input.occurredAt !== undefined) assertNonNegativeSafeInteger(input.occurredAt, "occurredAt")
    if (input.stepOrdinal !== undefined) assertNonNegativeSafeInteger(input.stepOrdinal, "stepOrdinal")
    assertNonNegativeSafeInteger(input.tokens.input, "tokens.input")
    assertNonNegativeSafeInteger(input.tokens.output, "tokens.output")
    assertNonNegativeSafeInteger(input.tokens.reasoning, "tokens.reasoning")
    assertNonNegativeSafeInteger(input.tokens.cache.read, "tokens.cache.read")
    assertNonNegativeSafeInteger(input.tokens.cache.write, "tokens.cache.write")
    assertNonNegativeSafeInteger(input.tokens.total, "tokens.total")
    assertNonNegativeFinite(input.costUSD, "costUSD")
    return Database.immediateTransaction((db) => {
      const prior = input.callID && RsiBudgetLedger.receipt(db, input.callID)
      if (prior && (prior.micro !== null || input.billing?.status !== "priced")) return prior.usage_id
      const original = prior
        ? db.select().from(ProviderUsageEventTable).where(eq(ProviderUsageEventTable.id, prior.usage_id)).get()
        : undefined
      const id = Identifier.ascending("provider_usage")
      const effectivePurpose = original?.purpose ?? input.purpose ?? "other"
      const effectiveSessionID = original ? original.session_id : input.sessionID ?? null
      const effectiveProjectID =
        original?.project_id ??
        input.projectID ??
        (effectiveSessionID
          ? db
              .select({ projectID: SessionTable.project_id })
              .from(SessionTable)
              .where(eq(SessionTable.id, effectiveSessionID))
              .get()?.projectID ?? null
          : null)
      db.insert(ProviderUsageEventTable)
        .values({
          id,
          occurred_at: original?.occurred_at ?? input.occurredAt ?? Date.now(),
          provider_id: input.providerID,
          model_id: input.modelID,
          purpose: effectivePurpose,
          input_tokens: input.tokens.input,
          output_tokens: input.tokens.output,
          reasoning_tokens: input.tokens.reasoning,
          cache_read_tokens: input.tokens.cache.read,
          cache_write_tokens: input.tokens.cache.write,
          total_tokens: input.tokens.total,
          cost_usd: input.costUSD,
          billing_status: input.billing?.status ?? "unknown",
          project_id: effectiveProjectID,
          session_id: effectiveSessionID,
          agent_id: original ? original.agent_id : input.agentID ?? null,
          provider_activity_id: original?.provider_activity_id ?? input.providerActivityID ?? null,
          step_ordinal: original?.step_ordinal ?? input.stepOrdinal ?? null,
        })
        .run()
      if (input.callID && RsiBudgetLedger.bindUsageInTransaction(db, input.callID, id).usage_id !== id)
        throw new RsiDomainError("budget_ledger_inconsistent")
      // A late price corrects an existing call. Its first receipt already
      // attributed the call to the active continuous goal.
      if (!prior) input.onRecorded?.(id, db)
      Database.effect(() => {
        GlobalBus.emit("event", {
          directory: "global",
          payload: {
            type: Event.Recorded.type,
            properties: {
              usageID: id,
              ...(effectiveSessionID ? { sessionID: effectiveSessionID } : {}),
              purpose: effectivePurpose,
            },
          },
        })
      })
      return id
    })
  }
}

export namespace UsageStats {
  export const AggregationRangeError = NamedError.create(
    "UsageAggregationRangeError",
    z.object({
      field: z.string(),
      message: z.string(),
    }),
  )

  export const Period = z.enum(["day", "week", "month", "year"]).meta({ ref: "UsagePeriod" })
  export type Period = z.infer<typeof Period>

  const NUMERIC_TIMEZONE_OFFSET_RE = /^[+-]\d{1,2}(?::?\d{2})?$/

  export function isValidNamedIanaTimeZone(value: string): boolean {
    const trimmed = value.trim()
    if (!trimmed || NUMERIC_TIMEZONE_OFFSET_RE.test(trimmed)) return false
    return IANAZone.isValidZone(trimmed)
  }

  export const Query = z
    .object({
      period: Period.default("month"),
      timeZone: z
        .string()
        .trim()
        .min(1)
        .default("UTC")
        .refine(isValidNamedIanaTimeZone, "Expected a valid IANA time zone"),
    })
    .strict()

  const TokenTotals = z
    .object({
      input: z.number(),
      output: z.number(),
      reasoning: z.number(),
      cacheRead: z.number(),
      cacheWrite: z.number(),
      total: z.number(),
    })
    .strict()
    .meta({ ref: "UsageTokenTotals" })
  export type TokenTotals = z.infer<typeof TokenTotals>

  const BillingCoverage = z
    .object({
      pricedTokens: z.number(),
      unpricedTokens: z.number(),
      unknownTokens: z.number(),
      percent: z.number().min(0).max(100).nullable(),
    })
    .strict()
    .meta({ ref: "UsageBillingCoverage" })

  const PurposeBucket = z
    .object({
      calls: z.number().int().nonnegative(),
      tokens: z.number().int().nonnegative(),
    })
    .strict()

  const PurposeBreakdown = z
    .object({
      foreground: PurposeBucket,
      compaction: PurposeBucket,
      helper: PurposeBucket,
    })
    .strict()
    .meta({ ref: "UsagePurposeBreakdown" })

  export const Summary = z
    .object({
      tokens: TokenTotals,
      costUSD: z.number(),
      calls: z.number().int().nonnegative(),
      averageTokensPerCall: z.number().nonnegative(),
      billing: BillingCoverage,
      unmeasuredInterruptedAttempts: z.number().int().nonnegative().optional(),
      purposeBreakdown: PurposeBreakdown.optional(),
    })
    .strict()
    .meta({ ref: "UsageSummary" })
  export type Summary = z.infer<typeof Summary>

  const Comparison = z
    .object({
      tokensPercent: z.number().nullable(),
      costPercent: z.number().nullable(),
      callsPercent: z.number().nullable(),
    })
    .strict()
    .meta({ ref: "UsageComparison" })

  const Bucket = z
    .object({
      start: z.number().int(),
      end: z.number().int(),
      tokens: TokenTotals,
      costUSD: z.number(),
      calls: z.number().int().nonnegative(),
    })
    .strict()
    .meta({ ref: "UsageBucket" })

  const ProviderRow = z
    .object({
      providerID: z.string(),
      modelCount: z.number().int().nonnegative(),
      share: z.number().min(0).max(1),
      summary: Summary,
    })
    .strict()
    .meta({ ref: "UsageProviderRow" })

  const ModelRow = z
    .object({
      providerID: z.string(),
      modelID: z.string(),
      share: z.number().min(0).max(1),
      summary: Summary,
    })
    .strict()
    .meta({ ref: "UsageModelRow" })

  export const Response = z
    .object({
      period: Period,
      timeZone: z.string(),
      grain: z.enum(["hour", "day", "month"]),
      current: z.object({ start: z.number().int(), end: z.number().int(), summary: Summary }).strict(),
      previous: z.object({ start: z.number().int(), end: z.number().int(), summary: Summary }).strict(),
      comparison: Comparison,
      buckets: Bucket.array(),
      providers: ProviderRow.array(),
      models: ModelRow.array(),
      official: OfficialUsage.Result,
    })
    .strict()
    .meta({ ref: "UsageStatistics" })
  export type Response = z.infer<typeof Response>

  export type Record = {
    id: string
    occurredAt: number
    providerID: string
    modelID: string
    tokens: Message.TokenUsage
    costUSD: number
    billing?: Message.BillingCoverage
  }

  export type Window = {
    period: Period
    timeZone: string
    grain: Response["grain"]
    current: { start: number; end: number }
    previous: { start: number; end: number }
  }

  const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
  const COST_INTERNAL_DECIMALS = 15
  const COST_OUTPUT_DECIMALS = 12
  const COST_ROUNDING_DIVISOR = 1000n
  const COST_ROUNDING_HALF = 500n

  type ExactTokenTotals = {
    input: bigint
    output: bigint
    reasoning: bigint
    cacheRead: bigint
    cacheWrite: bigint
    total: bigint
  }

  type ExactBillingCoverage = {
    pricedTokens: bigint
    unpricedTokens: bigint
    unknownTokens: bigint
  }

  type MutableSummary = {
    tokens: ExactTokenTotals
    costScaled: bigint
    calls: number
    billing: ExactBillingCoverage
  }

  function emptyExactTokens(): ExactTokenTotals {
    return { input: 0n, output: 0n, reasoning: 0n, cacheRead: 0n, cacheWrite: 0n, total: 0n }
  }

  function emptySummary(): MutableSummary {
    return {
      tokens: emptyExactTokens(),
      costScaled: 0n,
      calls: 0,
      billing: { pricedTokens: 0n, unpricedTokens: 0n, unknownTokens: 0n },
    }
  }

  function toScaledCost(value: number): bigint {
    if (!Number.isFinite(value) || value <= 0) return 0n
    const match = /^(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(value.toExponential())
    if (!match) return 0n
    const digits = match[1]! + (match[2] ?? "")
    const exp = Number(match[3]!) - (match[2]?.length ?? 0)
    const shift = exp + COST_INTERNAL_DECIMALS
    const raw = BigInt(digits)
    if (shift >= 0) return raw * 10n ** BigInt(shift)
    const divisor = 10n ** BigInt(-shift)
    return (raw + divisor / 2n) / divisor
  }

  function projectCost(scaled: bigint, field: string): number {
    const rounded = (scaled + COST_ROUNDING_HALF) / COST_ROUNDING_DIVISOR
    if (rounded === 0n) return 0
    const digits = rounded.toString()
    const decimal =
      digits.length <= COST_OUTPUT_DECIMALS
        ? `0.${digits.padStart(COST_OUTPUT_DECIMALS, "0")}`
        : `${digits.slice(0, -COST_OUTPUT_DECIMALS)}.${digits.slice(-COST_OUTPUT_DECIMALS)}`
    const projected = Number(decimal)
    if (!Number.isFinite(projected)) {
      throw new AggregationRangeError({
        field,
        message: `Usage aggregate ${field} exceeds representable finite range`,
      })
    }
    return projected
  }

  function projectSafeInteger(value: bigint, field: string): number {
    if (value > MAX_SAFE_BIGINT) {
      throw new AggregationRangeError({
        field,
        message: `Usage aggregate ${field} (${value.toString()}) exceeds Number.MAX_SAFE_INTEGER`,
      })
    }
    return Number(value)
  }

  function addRecord(summary: MutableSummary, record: Record): void {
    const total = BigInt(record.tokens.total)
    summary.tokens.input += BigInt(record.tokens.input)
    summary.tokens.output += BigInt(record.tokens.output)
    summary.tokens.reasoning += BigInt(record.tokens.reasoning)
    summary.tokens.cacheRead += BigInt(record.tokens.cache.read)
    summary.tokens.cacheWrite += BigInt(record.tokens.cache.write)
    summary.tokens.total += total
    summary.calls += 1
    if (record.billing?.status === "priced") {
      summary.costScaled += toScaledCost(record.costUSD)
      summary.billing.pricedTokens += total
    } else if (record.billing?.status === "unpriced") {
      summary.billing.unpricedTokens += total
    } else {
      summary.billing.unknownTokens += total
    }
  }

  function finishSummary(summary: MutableSummary, scope = "summary"): Summary {
    const tokens: TokenTotals = {
      input: projectSafeInteger(summary.tokens.input, `${scope}.tokens.input`),
      output: projectSafeInteger(summary.tokens.output, `${scope}.tokens.output`),
      reasoning: projectSafeInteger(summary.tokens.reasoning, `${scope}.tokens.reasoning`),
      cacheRead: projectSafeInteger(summary.tokens.cacheRead, `${scope}.tokens.cacheRead`),
      cacheWrite: projectSafeInteger(summary.tokens.cacheWrite, `${scope}.tokens.cacheWrite`),
      total: projectSafeInteger(summary.tokens.total, `${scope}.tokens.total`),
    }
    const pricedTokens = projectSafeInteger(summary.billing.pricedTokens, `${scope}.billing.pricedTokens`)
    const unpricedTokens = projectSafeInteger(summary.billing.unpricedTokens, `${scope}.billing.unpricedTokens`)
    const unknownTokens = projectSafeInteger(summary.billing.unknownTokens, `${scope}.billing.unknownTokens`)
    const measured = summary.billing.pricedTokens + summary.billing.unpricedTokens + summary.billing.unknownTokens
    const costUSD = projectCost(summary.costScaled, `${scope}.costUSD`)
    return {
      tokens,
      costUSD,
      calls: summary.calls,
      averageTokensPerCall: summary.calls === 0 ? 0 : tokens.total / summary.calls,
      billing: {
        pricedTokens,
        unpricedTokens,
        unknownTokens,
        percent: measured === 0n ? null : (Number(summary.billing.pricedTokens) / Number(measured)) * 100,
      },
    }
  }

  function periodStart(now: DateTime, period: Period): DateTime {
    const start = now.startOf(period)
    return start
      .getPossibleOffsets()
      .reduce((earliest, candidate) => (candidate.toMillis() < earliest.toMillis() ? candidate : earliest), start)
  }

  function plusPeriod(value: DateTime, period: Period, amount: number): DateTime {
    if (period === "day") return value.plus({ days: amount })
    if (period === "week") return value.plus({ weeks: amount })
    if (period === "month") return value.plus({ months: amount })
    return value.plus({ years: amount })
  }

  export function resolveWindow(input: { period: Period; timeZone: string; now?: number }): Window {
    if (!isValidNamedIanaTimeZone(input.timeZone)) throw new Error(`Invalid time zone ${input.timeZone}`)
    const now = DateTime.fromMillis(input.now ?? Date.now(), { zone: input.timeZone })
    if (!now.isValid) throw new Error(`Invalid time zone ${input.timeZone}`)
    const start = periodStart(now, input.period)
    const end = periodStart(plusPeriod(start, input.period, 1), input.period)
    const previousStart = periodStart(start.minus({ milliseconds: 1 }), input.period)
    return {
      period: input.period,
      timeZone: input.timeZone,
      grain: input.period === "day" ? "hour" : "day",
      current: { start: start.toMillis(), end: end.toMillis() },
      previous: { start: previousStart.toMillis(), end: start.toMillis() },
    }
  }

  function nextBucket(value: DateTime, grain: Window["grain"]): DateTime {
    if (grain === "hour") return value.plus({ hours: 1 })
    if (grain === "day") return periodStart(value.plus({ days: 1 }), "day")
    return periodStart(value.plus({ months: 1 }), "month")
  }

  function changePercent(current: number, previous: number): number | null {
    if (previous === 0) return current === 0 ? 0 : null
    return ((current - previous) / previous) * 100
  }

  type InterruptedRangeBreakdown = {
    total: number
    byProvider: ReadonlyMap<string, number>
    byModel: ReadonlyMap<string, { providerID: string; modelID: string; count: number }>
  }

  function summaryRows(
    records: readonly Record[],
    totalTokens: number,
    interrupted?: Pick<InterruptedRangeBreakdown, "byProvider" | "byModel">,
  ): { providers: z.infer<typeof ProviderRow>[]; models: z.infer<typeof ModelRow>[] } {
    const providers = new Map<string, { summary: MutableSummary; models: Set<string> }>()
    const models = new Map<string, { providerID: string; modelID: string; summary: MutableSummary }>()
    for (const record of records) {
      const provider = providers.get(record.providerID) ?? { summary: emptySummary(), models: new Set<string>() }
      addRecord(provider.summary, record)
      provider.models.add(record.modelID)
      providers.set(record.providerID, provider)

      const key = JSON.stringify([record.providerID, record.modelID])
      const model = models.get(key) ?? {
        providerID: record.providerID,
        modelID: record.modelID,
        summary: emptySummary(),
      }
      addRecord(model.summary, record)
      models.set(key, model)
    }
    if (interrupted) {
      for (const [providerID, count] of interrupted.byProvider) {
        if (count <= 0 || providers.has(providerID)) continue
        providers.set(providerID, { summary: emptySummary(), models: new Set<string>() })
      }
      for (const [key, item] of interrupted.byModel) {
        if (item.count <= 0) continue
        const provider = providers.get(item.providerID) ?? { summary: emptySummary(), models: new Set<string>() }
        provider.models.add(item.modelID)
        providers.set(item.providerID, provider)
        if (!models.has(key)) {
          models.set(key, { providerID: item.providerID, modelID: item.modelID, summary: emptySummary() })
        }
      }
    }
    const ordering = (left: { summary: Summary }, right: { summary: Summary }) =>
      right.summary.tokens.total - left.summary.tokens.total ||
      right.summary.costUSD - left.summary.costUSD ||
      (right.summary.unmeasuredInterruptedAttempts ?? 0) - (left.summary.unmeasuredInterruptedAttempts ?? 0)
    const clampShare = (part: number) =>
      totalTokens <= 0 ? 0 : Math.min(1, Math.max(0, part / totalTokens))
    return {
      providers: [...providers.entries()]
        .map(([providerID, value]) => {
          const base = finishSummary(value.summary, `providers.${providerID}`)
          const unmeasured = interrupted?.byProvider.get(providerID) ?? 0
          const summary = unmeasured > 0 ? { ...base, unmeasuredInterruptedAttempts: unmeasured } : base
          return {
            providerID,
            modelCount: value.models.size,
            share: clampShare(summary.tokens.total),
            summary,
          }
        })
        .sort((left, right) => ordering(left, right) || left.providerID.localeCompare(right.providerID)),
      models: [...models.entries()]
        .map(([key, value]) => {
          const base = finishSummary(value.summary, `models.${value.providerID}/${value.modelID}`)
          const unmeasured = interrupted?.byModel.get(key)?.count ?? 0
          const summary = unmeasured > 0 ? { ...base, unmeasuredInterruptedAttempts: unmeasured } : base
          return {
            providerID: value.providerID,
            modelID: value.modelID,
            share: clampShare(summary.tokens.total),
            summary,
          }
        })
        .sort(
          (left, right) =>
            ordering(left, right) ||
            left.providerID.localeCompare(right.providerID) ||
            left.modelID.localeCompare(right.modelID),
        ),
    }
  }

  function totalsFor(records: readonly Record[]) {
    const summary = emptySummary()
    for (const record of records) addRecord(summary, record)
    return finishSummary(summary)
  }

  // The original unpriced row remains audit evidence. Only its priced
  // replacement contributes to token, call and billing totals.
  export const effectiveUsage = sql`NOT EXISTS (
    SELECT 1 FROM rsi_usage_link l JOIN rsi_budget_resolution res ON res.call_id=l.call_id
    WHERE l.usage_id=${ProviderUsageEventTable.id} AND res.priced_usage_id IS NOT NULL
  )`

  export function effectiveReceipts(db: Database.TxOrDb, sessionIDs: string[]) {
    if (!sessionIDs.length) return []
    return db.select().from(ProviderUsageEventTable)
      .where(and(effectiveUsage, inArray(ProviderUsageEventTable.session_id, sessionIDs)))
      .orderBy(asc(ProviderUsageEventTable.occurred_at), asc(ProviderUsageEventTable.id))
      .all()
  }

  function countInterruptedAttemptsForSession(db: Database.TxOrDb, sessionID: string): number {
    const row = db
      .select({ count: sql<number>`count(*)` })
      .from(ProviderUnmeasuredAttemptTable)
      .where(eq(ProviderUnmeasuredAttemptTable.session_id, sessionID))
      .get()
    return Number(row?.count ?? 0)
  }

  function interruptedBreakdownInRange(start: number, end: number): InterruptedRangeBreakdown {
    return Database.use((db) => {
      const rows = db
        .select({
          providerID: ProviderUnmeasuredAttemptTable.provider_id,
          modelID: ProviderUnmeasuredAttemptTable.model_id,
        })
        .from(ProviderUnmeasuredAttemptTable)
        .where(
          and(
            gte(ProviderUnmeasuredAttemptTable.occurred_at, start),
            lt(ProviderUnmeasuredAttemptTable.occurred_at, end),
          ),
        )
        .all()
      const byProvider = new Map<string, number>()
      const byModel = new Map<string, { providerID: string; modelID: string; count: number }>()
      for (const row of rows) {
        if (row.providerID) {
          byProvider.set(row.providerID, (byProvider.get(row.providerID) ?? 0) + 1)
          if (row.modelID) {
            const key = JSON.stringify([row.providerID, row.modelID])
            const existing = byModel.get(key)
            if (existing) existing.count += 1
            else byModel.set(key, { providerID: row.providerID, modelID: row.modelID, count: 1 })
          }
        }
      }
      return { total: rows.length, byProvider, byModel }
    })
  }

  /** A fork owns only requests made under its own identity. */
  export function forSession(sessionID: string) {
    const { rows, interrupted } = Database.use((db) => ({
      rows: effectiveReceipts(db, [sessionID]).filter((row) => row.purpose !== "project_memory"),
      interrupted: countInterruptedAttemptsForSession(db, sessionID),
    }))
    const summary = totalsFor(rows.map(fromLedgerRow))
    const purposeBreakdown = {
      foreground: { calls: 0, tokens: 0 },
      compaction: { calls: 0, tokens: 0 },
      helper: { calls: 0, tokens: 0 },
    }
    for (const row of rows) {
      const bucket =
        row.agent_id === "compaction"
          ? purposeBreakdown.compaction
          : row.purpose === "session" && row.agent_id !== "memory" && row.agent_id !== "title"
            ? purposeBreakdown.foreground
            : purposeBreakdown.helper
      bucket.calls += 1
      bucket.tokens += row.total_tokens
    }
    return {
      ...summary,
      ...(interrupted > 0 ? { unmeasuredInterruptedAttempts: interrupted } : {}),
      ...(rows.length > 0 ? { purposeBreakdown } : {}),
    }
  }

  export function summarize(
    records: readonly Record[],
    interrupted?: Pick<InterruptedRangeBreakdown, "byProvider" | "byModel">,
  ) {
    const summary = totalsFor(records)
    return { summary, ...summaryRows(records, summary.tokens.total, interrupted) }
  }

  export function aggregate(
    records: readonly Record[],
    window: Window,
    official: OfficialUsage.Result = OfficialUsage.empty(),
    interrupted?: {
      current: number
      previous: number
      byProvider?: ReadonlyMap<string, number>
      byModel?: ReadonlyMap<string, { providerID: string; modelID: string; count: number }>
    },
  ): Response {
    const currentRecords = records.filter(
      (record) => record.occurredAt >= window.current.start && record.occurredAt < window.current.end,
    )
    const previousRecords = records.filter(
      (record) => record.occurredAt >= window.previous.start && record.occurredAt < window.previous.end,
    )
    const { summary: baseCurrentSummary, ...rows } = summarize(
      currentRecords,
      interrupted?.byProvider && interrupted?.byModel
        ? { byProvider: interrupted.byProvider, byModel: interrupted.byModel }
        : undefined,
    )
    const basePreviousSummary = totalsFor(previousRecords)
    const currentSummary =
      interrupted && interrupted.current > 0
        ? { ...baseCurrentSummary, unmeasuredInterruptedAttempts: interrupted.current }
        : baseCurrentSummary
    const previousSummary =
      interrupted && interrupted.previous > 0
        ? { ...basePreviousSummary, unmeasuredInterruptedAttempts: interrupted.previous }
        : basePreviousSummary
    const orderedRecords = [...currentRecords].sort((left, right) => left.occurredAt - right.occurredAt)
    let recordIndex = 0
    const buckets: z.infer<typeof Bucket>[] = []
    let cursor = DateTime.fromMillis(window.current.start, { zone: window.timeZone })
    const end = DateTime.fromMillis(window.current.end, { zone: window.timeZone })
    while (cursor < end) {
      const next = nextBucket(cursor, window.grain)
      const bucketEnd = Math.min(next.toMillis(), window.current.end)
      const summary = emptySummary()
      while (recordIndex < orderedRecords.length && orderedRecords[recordIndex].occurredAt < bucketEnd) {
        addRecord(summary, orderedRecords[recordIndex])
        recordIndex += 1
      }
      const bucketSummary = finishSummary(summary, `buckets.${buckets.length}`)
      buckets.push({
        start: cursor.toMillis(),
        end: bucketEnd,
        tokens: bucketSummary.tokens,
        costUSD: bucketSummary.costUSD,
        calls: bucketSummary.calls,
      })
      cursor = next
    }
    return Response.parse({
      period: window.period,
      timeZone: window.timeZone,
      grain: window.grain,
      current: { ...window.current, summary: currentSummary },
      previous: { ...window.previous, summary: previousSummary },
      comparison: {
        tokensPercent: changePercent(currentSummary.tokens.total, previousSummary.tokens.total),
        costPercent: changePercent(currentSummary.costUSD, previousSummary.costUSD),
        callsPercent: changePercent(currentSummary.calls, previousSummary.calls),
      },
      buckets,
      ...rows,
      official,
    })
  }

  export function fromLedgerRow(row: typeof ProviderUsageEventTable.$inferSelect): Record {
    const safeToken = (value: number) => (Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0)
    const safeCost = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0)
    return {
      id: row.id,
      occurredAt: row.occurred_at,
      providerID: row.provider_id,
      modelID: row.model_id,
      tokens: {
        input: safeToken(row.input_tokens),
        output: safeToken(row.output_tokens),
        reasoning: safeToken(row.reasoning_tokens),
        cache: { read: safeToken(row.cache_read_tokens), write: safeToken(row.cache_write_tokens) },
        total: safeToken(row.total_tokens),
      },
      costUSD: safeCost(row.cost_usd),
      billing: row.billing_status === "unknown" ? undefined : { status: row.billing_status },
    }
  }

  function records(window: Window): Record[] {
    return Database.use((db) =>
      db
        .select()
        .from(ProviderUsageEventTable)
        .where(
          and(
            effectiveUsage,
            gte(ProviderUsageEventTable.occurred_at, window.previous.start),
            lt(ProviderUsageEventTable.occurred_at, window.current.end),
          ),
        )
        .orderBy(asc(ProviderUsageEventTable.occurred_at), asc(ProviderUsageEventTable.id))
        .all()
        .map(fromLedgerRow),
    )
  }

  export async function read(input: z.input<typeof Query>): Promise<Response> {
    const query = Query.parse(input)
    const window = resolveWindow(query)
    const recorded = records(window)
    const currentInterrupted = interruptedBreakdownInRange(window.current.start, window.current.end)
    const previousInterrupted = interruptedBreakdownInRange(window.previous.start, window.previous.end)
    const interrupted = {
      current: currentInterrupted.total,
      previous: previousInterrupted.total,
      byProvider: currentInterrupted.byProvider,
      byModel: currentInterrupted.byModel,
    }
    const local = aggregate(recorded, window, OfficialUsage.empty(), interrupted)
    const official = await OfficialUsage.read({
      start: window.current.start,
      end: window.current.end,
      local: local.providers.map((provider) => ({
        providerID: provider.providerID,
        tokens: provider.summary.tokens.total,
        estimatedCostUSD: provider.summary.costUSD,
      })),
    })
    return aggregate(recorded, window, official, interrupted)
  }
}
