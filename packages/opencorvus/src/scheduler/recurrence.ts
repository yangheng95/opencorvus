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
    for (const line of normalized.split("\n")) {
      const separator = line.indexOf(":")
      const property = line.slice(0, separator).split(";")[0]!.toUpperCase()
      const value = line.slice(separator + 1)
      if (["DTSTART", "RDATE", "EXDATE"].includes(property)) {
        for (const date of value.split(",")) assertCalendarDate(rule, date)
      }
      if (property === "RRULE" || property === "EXRULE") {
        const fields = new Set<string>()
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
            for (const item of raw.split(",")) {
              const n = Number(item)
              if (!/^[+-]?\d+$/.test(item) || n < min || n > max || (min < 0 && n === 0)) {
                invalid(rule, "Invalid " + name + " selector: " + item)
              }
            }
          }
          if (name === "INTERVAL" || name === "COUNT") {
            if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 2_147_483_647) {
              invalid(rule, name + " must be a positive RFC 5545 integer")
            }
          }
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
      }
    }
    const timeZone = start[1]
    if (timeZone) assertTimeZone(rule, timeZone)
    try {
      return rrulestr(normalized)
    } catch (error) {
      invalid(rule, `Invalid RFC 5545 recurrence rule: ${message(error)}`)
    }
  }

  export function nextRun(rule: string, after: number): number | null {
    if (!Number.isFinite(after)) {
      throw new RangeError(`Invalid recurrence cursor timestamp: ${after}`)
    }
    const parsed = parse(rule)
    if (!(parsed instanceof RRuleSet)) return seek(parsed, after)?.after(new Date(after), false)?.getTime() ?? null
    const set = new RRuleSet(true)
    for (const item of parsed.rrules()) {
      const candidate = seek(item, after)
      if (candidate) set.rrule(candidate)
    }
    for (const item of parsed.exrules()) {
      const candidate = seek(item, after)
      if (candidate) set.exrule(candidate)
    }
    for (const date of parsed.rdates()) set.rdate(date)
    for (const date of parsed.exdates()) set.exdate(date)
    return set.after(new Date(after), false)?.getTime() ?? null
  }

  /** Preserve interval phase in the rule's wall clock. The patched iterator owns gaps,
   * repeated hours, exclusions and selector expansion at the successor. */
  function seek(rule: RRule, after: number) {
    const { freq, dtstart, tzid, interval, count } = rule.options
    const unit = freq === RRule.SECONDLY ? 1000 : freq === RRule.MINUTELY ? 60_000 : freq === RRule.HOURLY ? 3600_000 : 0
    if (!unit) return rule
    const origin = dtstart.getTime()
    const wall = tzid ? DateTime.fromMillis(after, { zone: tzid }).toUTC(0, { keepLocalTime: true }).toMillis() : after
    const step = interval * unit
    const skipped = Math.floor((wall - origin) / step)
    if (skipped <= 0) return rule
    // A filtered or zoned count measures actual deliveries, not elapsed intervals.
    if (count && (tzid || Object.keys(rule.origOptions).some(key => key.startsWith("by")))) return rule
    if (count && skipped >= count) return
    return new RRule({
      ...rule.origOptions, dtstart: new Date(origin + skipped * step),
      count: count ? count - skipped : null,
    }, true)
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
