import { createSignal, untrack } from "solid-js"
import type { UsagePeriod, UsageStatistics } from "@opencorvus-ai/sdk"

import { ApiError, apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { directoryScopedPath } from "./task-path"

export type { UsagePeriod, UsageStatistics }
export type SessionUsageSummary = UsageStatistics["current"]["summary"]

export interface SharedDailyUsageReading {
  authorityRevision: number
  timeZone: string
  loadedAt: number
  stats: UsageStatistics
}

const [sharedDailyUsage, setSharedDailyUsage] = createSignal<SharedDailyUsageReading>()
const [dailyUsageInvalidation, setDailyUsageInvalidation] = createSignal(0)
let activeDailyRefresh:
  | { key: string; version: number; promise: Promise<UsageStatistics | undefined>; controller: AbortController }
  | undefined
let lastSettledInvalidationVersion = 0

export function currentDailyUsageReading(): SharedDailyUsageReading | undefined {
  return sharedDailyUsage()
}

export function dailyUsageInvalidationVersion(): number {
  return dailyUsageInvalidation()
}

export function publishDailyUsageReading(reading: SharedDailyUsageReading): void {
  setSharedDailyUsage(reading)
}

export function invalidateDailyUsageReading(): void {
  setDailyUsageInvalidation((version) => version + 1)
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

  if (options?.invalidationVersion !== undefined && options.invalidationVersion <= lastSettledInvalidationVersion) {
    if (cacheMatches) return cached.stats
  }
  if (!options?.force && cacheMatches && Date.now() - cached.loadedAt < softDebounceMs) {
    return cached.stats
  }

  const key = `${authority.revision}:${timeZone}`
  if (activeDailyRefresh && activeDailyRefresh.key === key && activeDailyRefresh.version >= version) {
    return activeDailyRefresh.promise
  }

  activeDailyRefresh?.controller.abort()
  const controller = new AbortController()
  const promise = (async () => {
    try {
      const stats = await loadUsageStatistics({
        period: "day",
        timeZone,
        signal: controller.signal,
        authority,
      })
      if (!controller.signal.aborted && isApiAuthorityCurrent(authority)) {
        lastSettledInvalidationVersion = Math.max(lastSettledInvalidationVersion, version)
      }
      return stats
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

export async function loadUsageStatistics(input: {
  period: UsagePeriod
  timeZone?: string
  signal?: AbortSignal
  authority?: ApiAuthority
}): Promise<UsageStatistics> {
  const timeZone = (input.timeZone ?? userTimeZone()).trim()
  const query = new URLSearchParams({
    period: input.period,
    timeZone,
  })
  try {
    const result = await apiJson<UsageStatistics>(`/global/usage?${query}`, { signal: input.signal, authority: input.authority })
    if (result?.period !== input.period) throw new UsagePeriodMismatchError(input.period, result?.period)
    if (result.timeZone !== timeZone) throw new UsageTimeZoneMismatchError(timeZone, result.timeZone)
    if (input.period === "day") {
      const authorityRevision = (input.authority ?? captureApiAuthority()).revision
      publishDailyUsageReading({ authorityRevision, timeZone, loadedAt: Date.now(), stats: result })
    }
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
