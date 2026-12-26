import { createSignal } from "solid-js"
import type { UsagePeriod, UsageStatistics } from "@opencorvus-ai/sdk"

import { ApiError, apiJson, captureApiAuthority, type ApiAuthority } from "./api"

export type { UsagePeriod, UsageStatistics }

export interface SharedDailyUsageReading {
  authorityRevision: number
  timeZone: string
  loadedAt: number
  stats: UsageStatistics
}

const [sharedDailyUsage, setSharedDailyUsage] = createSignal<SharedDailyUsageReading>()
const [dailyUsageInvalidation, setDailyUsageInvalidation] = createSignal(0)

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
