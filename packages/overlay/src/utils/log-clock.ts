export type LogClock = { kind: "known"; epochMs: number } | { kind: "unknown" }

const LOG_INSTANT = /^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/

/** Only explicit ISO instants have chronology; source values remain untouched. */
export function readLogClock(value: unknown): LogClock {
  if (typeof value !== "string") return { kind: "unknown" }
  const match = LOG_INSTANT.exec(value)
  if (!match || match[0] !== value) return { kind: "unknown" }
  const year = Number(match[1]), month = Number(match[2]) - 1, day = Number(match[3])
  const calendar = new Date(0)
  calendar.setUTCFullYear(year, month, day)
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month || calendar.getUTCDate() !== day)
    return { kind: "unknown" }
  const epochMs = Date.parse(value)
  return Number.isFinite(epochMs) ? { kind: "known", epochMs } : { kind: "unknown" }
}

/** Stable chronology for known instants, followed by unknown clocks in source order. */
export function orderLogEntries<T extends { ts: string }>(entries: readonly T[]): T[] {
  return entries.map((entry) => ({ entry, clock: readLogClock(entry.ts) }))
    .sort((a, b) => a.clock.kind === "known"
      ? b.clock.kind === "known" ? a.clock.epochMs - b.clock.epochMs : -1
      : b.clock.kind === "known" ? 1 : 0)
    .map(({ entry }) => entry)
}

export function createLogTimestampFormatter(locale: string, timeZone?: string): (value: string) => string | undefined {
  const formatter = new Intl.DateTimeFormat(locale, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    fractionalSecondDigits: 3, timeZoneName: "shortOffset", ...(timeZone ? { timeZone } : {}),
  })
  return (value) => {
    const clock = readLogClock(value)
    if (clock.kind === "known") return formatter.format(clock.epochMs)
  }
}
