import { isDeepStrictEqual } from "node:util"
import { DateTime } from "luxon"
import { rrulestr, RRuleSet, RRule } from "rrule"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

export const InvalidAutomationRecurrenceError = NamedError.create(
  "InvalidAutomationRecurrenceError",
  z.object({
    message: z.string(),
    recurrence: z.string(),
  }),
)

/**
 * RFC: Request for Comments. RFC 5545 defines the iCalendar recurrence rule
 * representation used by Codex Scheduled Automations and this service.
 */
export namespace Recurrence {
  const DTSTART_PATTERN = /^DTSTART(?:(?:;TZID=([^:]+)):(\d{8}T\d{6})|:(\d{8}T\d{6}Z))$/im
  const RRULE_PATTERN = /^RRULE:/im

  // Inclusive bounds for numeric selectors. Negative ordinals count backwards.
  const selectors = new Map<string, [number, number]>([
    ["BYMONTH", [1, 12]], ["BYHOUR", [0, 23]], ["BYMINUTE", [0, 59]], ["BYSECOND", [0, 59]],
    ["BYMONTHDAY", [-31, 31]], ["BYYEARDAY", [-366, 366]], ["BYWEEKNO", [-53, 53]], ["BYSETPOS", [-366, 366]],
  ])

  export function parse(rule: string) {
    const normalized = rule.replace(/\r\n?/g, "\n").trim()
    if (!normalized) invalid(rule, "Recurrence rule is required")
    const start = normalized.match(DTSTART_PATTERN)
    if (normalized.split("\n").filter(line => /^DTSTART[:;]/i.test(line)).length !== 1)
      invalid(rule, "Recurrence requires exactly one DTSTART")
    if (!start) {
      invalid(rule, "RFC 5545 recurrence requires an anchored DTSTART with TZID or UTC Z suffix")
    }
    if (!RRULE_PATTERN.test(normalized)) invalid(rule, "RFC 5545 recurrence requires an RRULE")
    const canonicalLines: string[] = []
    for (const line of normalized.split("\n")) {
      const separator = line.indexOf(":")
      const prefix = line.slice(0, separator)
      const property = prefix.split(";")[0]!.toUpperCase()
      const value = line.slice(separator + 1)
      if (["DTSTART", "RDATE", "EXDATE"].includes(property)) {
        for (const date of value.split(",")) assertCalendarDate(rule, date)
        canonicalLines.push(line)
        continue
      }
      if (property === "RRULE" || property === "EXRULE") {
        const fields = new Set<string>()
        const canonicalFields: string[] = []
        let ordinal = false
        let frequency = ""
        for (const field of value.toUpperCase().split(";")) {
          const [name, raw, extra] = field.split("=")
          if (!name || !raw || extra !== undefined || fields.has(name)) invalid(rule, "Invalid or duplicate rule part " + field)
          fields.add(name)
          if (name === "FREQ" && !/^(YEARLY|MONTHLY|WEEKLY|DAILY|HOURLY|MINUTELY|SECONDLY)$/.test(raw))
            invalid(rule, "Invalid recurrence frequency " + raw)
          if (name === "WKST" && !/^(MO|TU|WE|TH|FR|SA|SU)$/.test(raw))
            invalid(rule, "Invalid WKST weekday " + raw)
          if (name === "UNTIL") {
            if (!/^\d{8}T\d{6}Z$/i.test(raw)) {
              invalid(rule, "UNTIL must be an explicit UTC date-time (YYYYMMDDTHHMMSSZ): " + raw)
            }
            assertCalendarDate(rule, raw)
          }
          if (name === "FREQ") frequency = raw
          if (name === "BYDAY") {
            for (const day of raw.split(",")) {
              const match = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(day)
              if (!match) invalid(rule, "Invalid BYDAY selector " + day)
              if (match[1]) {
                ordinal = true
                const value = Math.abs(Number(match[1]))
                if (value < 1 || value > 53) invalid(rule, "Invalid BYDAY ordinal " + day)
              }
            }
          }
          const range = selectors.get(name)
          if (range) {
            const [min, max] = range
            const parsedValues: number[] = []
            for (const item of raw.split(",")) {
              const n = Number(item)
              if (!/^[+-]?\d+$/.test(item) || n < min || n > max || (min < 0 && n === 0)) {
                invalid(rule, "Invalid " + name + " selector: " + item)
              }
              parsedValues.push(n)
            }
            // RFC 5545 numeric selectors are value sets. Deduplicate and sort
            // ascending so rrule expands day candidates chronologically without
            // skipping earlier clock instants or double-counting COUNT/BYSETPOS.
            const uniqueSorted = [...new Set(parsedValues)].sort((a, b) => a - b)
            canonicalFields.push(`${name}=${uniqueSorted.join(",")}`)
            continue
          }
          if (name === "INTERVAL" || name === "COUNT") {
            if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 2_147_483_647) {
              invalid(rule, name + " must be a positive RFC 5545 integer")
            }
          }
          canonicalFields.push(field)
        }
        if (ordinal && (frequency !== "MONTHLY" && frequency !== "YEARLY" || fields.has("BYWEEKNO")))
          invalid(rule, "Ordinal BYDAY requires MONTHLY or YEARLY without BYWEEKNO")
        if (fields.has("BYWEEKNO") && frequency !== "YEARLY") invalid(rule, "BYWEEKNO requires YEARLY")
        if (fields.has("BYMONTHDAY") && frequency === "WEEKLY") invalid(rule, "BYMONTHDAY cannot accompany WEEKLY")
        if (fields.has("BYYEARDAY") && ["DAILY", "WEEKLY", "MONTHLY"].includes(frequency))
          invalid(rule, "BYYEARDAY conflicts with recurrence frequency")
        if (fields.has("BYSETPOS") && ![...fields].some(key => key.startsWith("BY") && key !== "BYSETPOS"))
          invalid(rule, "BYSETPOS requires a selector")
        if (!fields.has("FREQ")) invalid(rule, "A recurrence rule requires one FREQ")
        if (fields.has("COUNT") && fields.has("UNTIL")) invalid(rule, "COUNT and UNTIL are mutually exclusive")
        canonicalLines.push(`${prefix}:${canonicalFields.join(";")}`)
        continue
      }
      canonicalLines.push(line)
    }
    const timeZone = start[1]
    if (timeZone) assertTimeZone(rule, timeZone)
    try {
      return rrulestr(canonicalLines.join("\n"))
    } catch (error) {
      invalid(rule, `Invalid RFC 5545 recurrence rule: ${message(error)}`)
    }
  }

  export function nextRun(rule: string, after: number): number | null {
    if (!Number.isFinite(after)) {
      throw new RangeError(`Invalid recurrence cursor timestamp: ${after}`)
    }
    const parsed = parse(rule)
    if (!(parsed instanceof RRuleSet)) return occurrences(parsed, after).next().value ?? null

    // Each rule consumes its own COUNT before exclusions. Explicit dates have
    // already been resolved in their property timezone by the parser.
    const excluded = new Set(parsed.exdates().map(date => date.getTime()))
    const exclusions = parsed.exrules()
    const streams = parsed.rrules()
      .filter(item => !exclusions.some(other => covers(other, item)))
      .map(item => occurrences(item, after))
    const dates = parsed.rdates().map(date => date.getTime()).filter(date => date > after)
    const heads = streams.map(stream => stream.next().value ?? Infinity)
    let index = 0
    const filters = exclusions.map(item => {
      let stream: Generator<number> | undefined
      let head = -Infinity
      return (time: number) => {
        if (head < time) {
          if (!stream || (!item.options.count && time - head > DAY)) stream = occurrences(item, time - 1)
          while (head < time) head = stream.next().value ?? Infinity
        }
        return head === time
      }
    })
    for (;;) {
      const time = heads.reduce((a, b) => Math.min(a, b), dates[index] ?? Infinity)
      if (!Number.isFinite(time)) return null
      if (!excluded.has(time) && !filters.some(matches => matches(time))) return time
      if (time === dates[index]) index++
      for (const [i, stream] of streams.entries()) {
        if (heads[i] === time) heads[i] = stream.next().value ?? Infinity
      }
    }
  }

  const DAY = 86_400_000

  // A denser exclusion with the same period selectors covers every
  // included tick. Prove this before iterating a wholly excluded series.
  function covers(exclusion: RRule, inclusion: RRule) {
    const { interval, count, until, ...selectors } = exclusion.options
    const { interval: step, count: total, until: end, ...candidate } = inclusion.options
    if (until && (!end || end > until)) return false
    if (count && (!total || total > count || step !== interval)) return false
    if (!count && selectors.freq === RRule.SECONDLY && interval === 1 &&
        !Object.keys(exclusion.origOptions).some(key => key.startsWith("by"))) return true
    return step % interval === 0 && isDeepStrictEqual(selectors, candidate)
  }

  function gcd(a: number, b: number): number {
    while (b) [a, b] = [b, a % b]
    return a
  }

  function calendarMatches(day: number, options: RRule["options"]) {
    const { bymonth, bymonthday, bynmonthday, byyearday, byweekday } = options
    if (!(bymonth?.length || bymonthday.length || bynmonthday.length || byyearday?.length || byweekday?.length)) return true
    const date = new Date(day)
    if (bymonth?.length && !bymonth.includes(date.getUTCMonth() + 1)) return false
    if (byweekday?.length && !byweekday.includes((date.getUTCDay() + 6) % 7)) return false
    if (bymonthday.length || bynmonthday.length) {
      const last = new Date(day)
      last.setUTCMonth(last.getUTCMonth() + 1, 0)
      if (!bymonthday.includes(date.getUTCDate()) &&
          !bynmonthday.includes(date.getUTCDate() - last.getUTCDate() - 1)) return false
    }
    if (byyearday?.length) {
      const first = date.setUTCMonth(0, 1)
      const next = date.setUTCFullYear(date.getUTCFullYear() + 1)
      if (!byyearday.includes((day - first) / DAY + 1) && !byyearday.includes((day - next) / DAY)) return false
    }
    return true
  }

  function localInstant(wall: number, zone: string): number | undefined {
    const local = DateTime.fromMillis(wall, { zone: "UTC" }).setZone(zone, { keepLocalTime: true })
    if (local.toUTC(0, { keepLocalTime: true }).toMillis() !== wall) return
    return Math.min(...local.getPossibleOffsets().map(value => value.toMillis()))
  }

  function* occurrences(rule: RRule, after: number): Generator<number, void> {
    const o = rule.options
    if (o.freq < RRule.HOURLY) {
      for (let date = rule.after(new Date(after)); date; date = rule.after(date)) yield date.getTime()
      return
    }
    const until = o.until?.getTime() ?? Infinity
    if (after >= until) return
    const unit = o.freq === RRule.HOURLY ? 3600_000 : o.freq === RRule.MINUTELY ? 60_000 : 1000
    const origin = o.dtstart.getTime()
    const firstDay = Math.floor(origin / DAY) * DAY
    const anchor = Math.floor(origin / unit) * unit
    const step = o.interval * unit
    const stride = gcd(step, DAY)

    // A tick t belongs to a day d iff d + t = anchor (mod step).
    // Only DAY / gcd(step, DAY) clock residues can ever be reached.
    const phases = new Map<number, number[]>()
    for (let tick = (anchor - firstDay) % stride; tick < DAY; tick += stride) {
      if (o.byhour?.length && !o.byhour.includes(Math.floor(tick / 3600_000))) continue
      if (unit <= 60_000 && o.byminute?.length && !o.byminute.includes(Math.floor(tick / 60_000) % 60)) continue
      if (unit === 1000 && o.bysecond?.length && !o.bysecond.includes(tick / 1000 % 60)) continue
      const key = tick % step
      const ticks = phases.get(key)
      if (ticks) ticks.push(tick)
      else phases.set(key, [tick])
    }
    if (!phases.size) return

    // Smaller fields expand inside a single period. Select positions after
    // removing nonexistent local times, then apply DTSTART and COUNT.
    const minutes = unit === 3600_000 ? o.byminute : [0]
    const seconds = unit > 1000 ? o.bysecond : [0]
    const offsets = [...new Set(minutes.flatMap(m => seconds.map(s => (60 * m + s) * 1000)))].sort((a, b) => a - b)
    const select = (values: number[]) => o.bysetpos?.length
      ? [...new Set(o.bysetpos.map(pos => values.at(pos > 0 ? pos - 1 : pos))
          .filter((n): n is number => n !== undefined))].sort((a, b) => a - b)
      : values
    const ordinary = select(offsets)
    if (!ordinary.length) return
    const zone = o.tzid
    const wall = (ms: number) => zone ? DateTime.fromMillis(ms, { zone }).toUTC(0, { keepLocalTime: true }).toMillis() : ms
    const cursor = wall(after)
    const cursorDay = Math.floor(cursor / DAY) * DAY
    let remaining = o.count ?? Infinity
    const limit = Math.min(Date.UTC(10000, 0, 1), until + 2 * DAY)
    for (let day = o.count ? firstDay : Math.max(firstDay, cursorDay); day < limit; day += DAY) {
      const ticks = phases.get(((anchor - day) % step + step) % step)
      if (!ticks || !calendarMatches(day, o)) continue
      const start = zone ? localInstant(day, zone) : day
      const end = zone ? localInstant(day + DAY - 1000, zone) : day + DAY - 1000
      const regular = start !== undefined && end === start + DAY - 1000
      if (regular && day < cursorDay && day > firstDay) {
        remaining -= ticks.length * ordinary.length
        if (remaining <= 0) return
        continue
      }
      for (const tick of ticks) {
        if (day + tick < anchor) continue
        if (!o.count && day + tick + unit <= cursor) continue
        if (regular && day + tick > anchor && start + tick + unit <= after) {
          remaining -= ordinary.length
          if (remaining <= 0) return
          continue
        }
        const instants = regular
          ? ordinary.map(offset => start + tick + offset)
          : select(offsets.map(offset => localInstant(day + tick + offset, zone!))
              .filter((n): n is number => n !== undefined))
        for (const time of instants) {
          if (day + tick === anchor && wall(time) < origin) continue
          if (time > until) return
          if (time > after) yield time
          if (--remaining === 0) return
        }
      }
    }
  }

  /** A prepared successor is valid for every cursor before that successor.
   * If a lease check crosses it, roll back and seek again outside the writer. */
  export function withSuccessor<T>(
    rule: string | null, cursor: number, commit: (read: (at: number) => number | null) => T,
  ): T {
    const changed = Symbol("recurrence cursor advanced")
    for (;;) {
      const successor = rule ? nextRun(rule, cursor) : null
      try {
        return commit(at => {
          if (at < cursor || (successor !== null && at >= successor)) {
            cursor = at
            throw changed
          }
          return successor
        })
      } catch (error) {
        if (error !== changed) throw error
      }
    }
  }

  export function describe(rule: string): string {
    const parsed = parse(rule)
    if (!(parsed instanceof RRuleSet)) return parsed.toText()
    const parts = parsed.rrules().map(entry => entry.toText())
    for (const excluded of parsed.exrules()) parts.push("except " + excluded.toText())
    for (const line of parsed.toString().split("\n")) {
      const dates = /^(EXDATE|RDATE)(?:;TZID=([^:]+))?:(.+)$/.exec(line)
      if (!dates) continue
      const formatted = dates[3].split(",").map(date => {
        const local = date.replace(/^(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")
          .replace(/T(\d{2})(\d{2})(\d{2})/, " $1:$2:$3").replace(/Z$/, " UTC")
        return dates[2] ? local + " " + dates[2] : local
      })
      parts.push((dates[1] === "EXDATE" ? "excluding " : "including ") + formatted.join(", "))
    }
    return parts.join(", ")
  }

  export function normalize(rule: string): string {
    // RRuleSet serializes its shared anchor once per included rule.
    // rrule's serializer omits the trailing 'Z' on UNTIL when TZID is present;
    // restore the RFC 5545 UTC suffix so normalized rules remain strictly valid.
    const lines = parse(rule)
      .toString()
      .split("\n")
      .map((line) =>
        /^(?:RRULE|EXRULE):/i.test(line)
          ? line.replace(/\bUNTIL=(\d{8}T\d{6})(?!Z)\b/gi, "UNTIL=$1Z")
          : line,
      )
    const first = lines.findIndex(line => DTSTART_PATTERN.test(line))
    return lines.filter((line, index) => index === first || !DTSTART_PATTERN.test(line)).join("\n")
  }

  function assertCalendarDate(rule: string, value: string) {
    const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/i.exec(value)
    if (!match) invalid(rule, "Invalid calendar date: " + value)
    const [, year, month, day, hour = 0, minute = 0, second = 0] = match.map(Number)
    const date = new Date(0)
    date.setUTCFullYear(year!, month! - 1, day)
    if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day ||
        hour > 23 || minute > 59 || second > 59) invalid(rule, "Invalid calendar date: " + value)
  }

  function assertTimeZone(rule: string, timeZone: string): void {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone }).format(0)
    } catch {
      invalid(rule, `Invalid IANA timezone: ${timeZone}`)
    }
  }

  function invalid(recurrence: string, message: string): never {
    throw new InvalidAutomationRecurrenceError({ message, recurrence })
  }

  function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }
}
