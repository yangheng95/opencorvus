import { createSignal, untrack } from "solid-js"
import type { UsagePeriod, UsageStatistics } from "@opencorvus-ai/sdk"

import { ApiError, apiJson, assertApiAuthorityCurrent, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { directoryScopedPath } from "./task-path"

export type { UsagePeriod, UsageStatistics }
export type SessionUsageSummary = UsageStatistics["current"]["summary"]

export interface SharedDailyUsageReading {
  authorityRevision: number
  timeZone: string
  invalidationVersion: number
  loadedAt: number
  stats: UsageStatistics
}

export interface SharedSessionUsageReading {
  authorityRevision: number
  sessionID: string
  summary: SessionUsageSummary
}

const [sharedDailyUsage, setSharedDailyUsage] = createSignal<SharedDailyUsageReading>()
const [sharedSessionUsage, setSharedSessionUsage] = createSignal<SharedSessionUsageReading | null>(null)
const [dailyUsageInvalidation, setDailyUsageInvalidation] = createSignal(0)
const MAX_TRACKED_SESSION_USAGE_INVALIDATIONS = 128
const [sessionUsageInvalidations, setSessionUsageInvalidations] = createSignal<ReadonlyMap<string, number>>(new Map())
let dailyGeneration = 0
let activeDailyRefresh:
  | { key: string; version: number; promise: Promise<UsageStatistics | undefined>; controller: AbortController }
  | undefined

export function currentDailyUsageReading(timeZone = userTimeZone()): SharedDailyUsageReading | undefined {
  const reading = sharedDailyUsage()
  return reading?.authorityRevision === captureApiAuthority().revision && reading.timeZone === timeZone
    ? reading : undefined
}

export function currentSessionUsageReading(sessionID?: string): SessionUsageSummary | undefined {
  const id = sessionID?.trim()
  if (!id) return undefined
  const reading = sharedSessionUsage()
  return reading?.authorityRevision === captureApiAuthority().revision && reading.sessionID === id
    ? reading.summary
    : undefined
}

export function setCurrentSessionUsageReading(reading: SharedSessionUsageReading | null): void {
  setSharedSessionUsage(reading)
}

export interface ChatTitleUsageReading {
  tokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUSD: number
  estimated?: boolean
}

export function resolveChatTitleUsage(input: {
  authoritativeSummary?: SessionUsageSummary
  cardAggregate: ChatTitleUsageReading
  hasOlderHistory: boolean
}): {
  usage: ChatTitleUsageReading
  labelKey: "chat.usage_aria" | "floating_hud.usage_title_loaded"
} {
  const authoritative = input.authoritativeSummary
  if (authoritative) {
    const total = Number.isFinite(authoritative.tokens.total) ? Math.max(0, authoritative.tokens.total) : 0
    const calls = Number.isFinite(authoritative.calls) ? Math.max(0, authoritative.calls) : 0
    if (total > 0 || calls > 0) {
      return {
        usage: {
          tokens: total,
          inputTokens: Number.isFinite(authoritative.tokens.input) ? Math.max(0, authoritative.tokens.input) : 0,
          outputTokens: Number.isFinite(authoritative.tokens.output) ? Math.max(0, authoritative.tokens.output) : 0,
          cacheReadTokens: Number.isFinite(authoritative.tokens.cacheRead) ? Math.max(0, authoritative.tokens.cacheRead) : 0,
          cacheWriteTokens: Number.isFinite(authoritative.tokens.cacheWrite) ? Math.max(0, authoritative.tokens.cacheWrite) : 0,
          costUSD: Number.isFinite(authoritative.costUSD) ? Math.max(0, authoritative.costUSD) : 0,
        },
        labelKey: "chat.usage_aria",
      }
    }
  }
  return {
    usage: input.cardAggregate,
    labelKey: "floating_hud.usage_title_loaded",
  }
}

export function dailyUsageInvalidationVersion(): number {
  return dailyUsageInvalidation()
}

export function invalidateDailyUsageReading(): void {
  setDailyUsageInvalidation((version) => version + 1)
}

export function sessionUsageInvalidationVersion(sessionID: string): number {
  const id = sessionID.trim()
  if (!id) return 0
  return sessionUsageInvalidations().get(id) ?? 0
}

export function invalidateSessionUsageReading(sessionID: string): void {
  const id = sessionID.trim()
  if (!id) return
  setSessionUsageInvalidations((previous) => {
    const next = new Map(previous)
    const version = (next.get(id) ?? 0) + 1
    next.delete(id)
    next.set(id, version)
    while (next.size > MAX_TRACKED_SESSION_USAGE_INVALIDATIONS) {
      const oldest = next.keys().next().value
      if (oldest === undefined) break
      next.delete(oldest)
    }
    return next
  })
}

export function cancelSharedDailyUsageRefresh(): void {
  activeDailyRefresh?.controller.abort()
  activeDailyRefresh = undefined
}

/**
 * Single shared daily usage refresh owner:
 * - Reads cached reading inside `untrack` so reactive effects calling it never
 *   create a self-triggering subscription loop when the response publishes.
 * - Deduplicates concurrent callers for the same `(authorityRevision, timeZone, version)`.
 * - Consumes each invalidation version at most once.
 */
export async function refreshSharedDailyUsage(options?: {
  force?: boolean
  softDebounceMs?: number
  invalidationVersion?: number
  authority?: ApiAuthority
}): Promise<UsageStatistics | undefined> {
  const authority = options?.authority ?? captureApiAuthority()
  const timeZone = userTimeZone().trim()
  const version = options?.invalidationVersion ?? untrack(dailyUsageInvalidation)
  const softDebounceMs = options?.softDebounceMs ?? 12_000
  const cached = untrack(sharedDailyUsage)
  const cacheMatches = cached && cached.authorityRevision === authority.revision && cached.timeZone === timeZone

  const key = `${authority.revision}:${timeZone}`
  if (cacheMatches && options?.invalidationVersion !== undefined && version <= cached.invalidationVersion) {
    return cached.stats
  }
  if (!options?.force && cacheMatches && Date.now() - cached.loadedAt < softDebounceMs) {
    return cached.stats
  }

  if (activeDailyRefresh && activeDailyRefresh.key === key && activeDailyRefresh.version >= version) {
    return activeDailyRefresh.promise
  }

  activeDailyRefresh?.controller.abort()
  const controller = new AbortController()
  const promise = (async () => {
    try {
      return await loadDailyUsage({ timeZone, signal: controller.signal, authority }, version)
    } catch {
      return undefined
    } finally {
      if (activeDailyRefresh?.controller === controller) activeDailyRefresh = undefined
    }
  })()
  activeDailyRefresh = { key, version, promise, controller }
  return promise
}

export const USAGE_PERIODS = ["day", "week", "month", "year"] as const satisfies readonly UsagePeriod[]

export function userTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
}

export class UsageServerVersionError extends Error {
  override readonly name = "UsageServerVersionError"
}

export class UsagePeriodMismatchError extends Error {
  override readonly name = "UsagePeriodMismatchError"
  readonly received: UsagePeriod | undefined

  constructor(readonly requested: UsagePeriod, period: unknown) {
    const received = USAGE_PERIODS.find((candidate) => candidate === period)
    super(received
      ? `Requested usage period ${requested}, received ${received}.`
      : `The usage response did not identify the requested period ${requested}.`)
    this.received = received
  }
}

function reportedTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string") return
  try {
    new Intl.DateTimeFormat("en", { timeZone: value })
    return value
  } catch {
    return undefined
  }
}

export class UsageTimeZoneMismatchError extends Error {
  override readonly name = "UsageTimeZoneMismatchError"
  readonly received: string | undefined

  constructor(readonly requested: string, timeZone: unknown) {
    const received = reportedTimeZone(timeZone)
    super(received
      ? `Requested usage time zone ${requested}, received ${received}.`
      : `The usage response did not identify the requested time zone ${requested}.`)
    this.received = received
  }
}

interface UsageRequest {
  period: UsagePeriod
  timeZone?: string
  signal?: AbortSignal
  authority?: ApiAuthority
}

/** All daily callers acquire publication ownership before dispatch. */
async function loadDailyUsage(
  input: Omit<UsageRequest, "period">,
  version = untrack(dailyUsageInvalidation),
): Promise<UsageStatistics> {
  const authority = input.authority ?? captureApiAuthority()
  const timeZone = (input.timeZone ?? userTimeZone()).trim()
  assertApiAuthorityCurrent(authority)
  input.signal?.throwIfAborted()
  const generation = ++dailyGeneration
  const stats = await requestUsageStatistics({ ...input, period: "day", authority, timeZone })
  input.signal?.throwIfAborted()
  if (generation === dailyGeneration && isApiAuthorityCurrent(authority)) {
    setSharedDailyUsage({ authorityRevision: authority.revision, timeZone, invalidationVersion: version, loadedAt: Date.now(), stats })
  }
  return stats
}

export function loadUsageStatistics(input: UsageRequest): Promise<UsageStatistics> {
  return input.period === "day" ? loadDailyUsage(input) : requestUsageStatistics(input)
}

async function requestUsageStatistics(input: UsageRequest): Promise<UsageStatistics> {
  const timeZone = (input.timeZone ?? userTimeZone()).trim()
  const query = new URLSearchParams({
    period: input.period,
    timeZone,
  })
  try {
    const result = await apiJson<UsageStatistics>(`/global/usage?${query}`, { signal: input.signal, authority: input.authority })
    if (result?.period !== input.period) throw new UsagePeriodMismatchError(input.period, result?.period)
    if (result.timeZone !== timeZone) throw new UsageTimeZoneMismatchError(timeZone, result.timeZone)
    return result
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      throw new UsageServerVersionError()
    }
    throw error
  }
}

/**
 * Load canonical session-scoped provider usage from `GET /session/:sessionID/usage`,
 * excluding copied conversation history on forks (R6-07).
 */
export async function loadSessionUsage(input: {
  sessionID: string
  directory: string
  signal?: AbortSignal
  authority?: ApiAuthority
}): Promise<SessionUsageSummary> {
  const sessionID = input.sessionID.trim()
  const directory = input.directory.trim()
  if (!sessionID || !directory) {
    throw new Error("loadSessionUsage: sessionID and directory are required")
  }
  return apiJson<SessionUsageSummary>(
    directoryScopedPath(`session/${encodeURIComponent(sessionID)}/usage`, directory, "loadSessionUsage"),
    { signal: input.signal, authority: input.authority },
  )
}
