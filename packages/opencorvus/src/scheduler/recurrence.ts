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
  const RRULE_PATTERN = /^RRULE:/im
  const ALLOWED_RULE_PARTS = new Set([
    "FREQ",
    "UNTIL",
    "COUNT",
    "INTERVAL",
    "BYSECOND",
    "BYMINUTE",
    "BYHOUR",
    "BYDAY",
    "BYMONTHDAY",
    "BYYEARDAY",
    "BYWEEKNO",
    "BYMONTH",
    "BYSETPOS",
    "WKST",
  ])

  // Inclusive bounds for numeric selectors. Negative ordinals count backwards.
  const selectors = new Map<string, [number, number]>([
    ["BYMONTH", [1, 12]], ["BYHOUR", [0, 23]], ["BYMINUTE", [0, 59]], ["BYSECOND", [0, 59]],
    ["BYMONTHDAY", [-31, 31]], ["BYYEARDAY", [-366, 366]], ["BYWEEKNO", [-53, 53]], ["BYSETPOS", [-366, 366]],
  ])

  export function parse(rule: string): Readonly<{ normalized: string }> {
    return Object.freeze({ normalized: normalize(rule) })
  }

  function canonicalDatePropertyPrefix(
    rule: string,
    property: string,
    prefix: string,
  ): { prefix: string; hasTimeZone: boolean; tzid?: string; valueType?: "DATE" | "DATE-TIME" } {
    const params = prefix.split(";").slice(1)
    if (params.length === 0) return { prefix: property, hasTimeZone: false }
    const canonicalParams: string[] = []
    let hasTimeZone = false
    let tzid: string | undefined
    let valueType: "DATE" | "DATE-TIME" | undefined
    for (const param of params) {
      const eq = param.indexOf("=")
      if (eq === -1) invalid(rule, `Invalid ${property} parameter: ${param}`)
      const key = param.slice(0, eq).toUpperCase()
      const paramValue = param.slice(eq + 1)
      if (!paramValue) invalid(rule, `Empty ${property} parameter value for ${key}`)
      if (key === "TZID") {
        if (hasTimeZone) invalid(rule, `Duplicate TZID parameter on ${property}`)
        assertTimeZone(rule, paramValue)
        hasTimeZone = true
        tzid = paramValue
        canonicalParams.push(`TZID=${paramValue}`)
      } else if (key === "VALUE") {
        if (valueType !== undefined) invalid(rule, `Duplicate VALUE parameter on ${property}`)
        const normalizedValue = paramValue.toUpperCase()
        if (normalizedValue !== "DATE" && normalizedValue !== "DATE-TIME") {
          invalid(rule, `Unsupported ${property} VALUE parameter: ${paramValue}`)
        }
        if (normalizedValue === "DATE") {
          invalid(rule, `${property} requires an anchored date-time value, not VALUE=DATE`)
        }
        valueType = normalizedValue
        // DATE-TIME is the implicit DTSTART type and rrule expects the implicit spelling.
        if (property !== "DTSTART") canonicalParams.push(`VALUE=${normalizedValue}`)
      } else {
        invalid(rule, `Unsupported ${property} parameter: ${key}`)
      }
    }
    if (hasTimeZone && valueType === "DATE") {
      invalid(rule, `${property} cannot combine TZID with VALUE=DATE`)
    }
    return { prefix: [property, ...canonicalParams].join(";"), hasTimeZone, tzid, valueType }
  }

  function parseRaw(rule: string) {
    const normalized = rule.replace(/\r\n?/g, "\n").trim()
    if (!normalized) invalid(rule, "Recurrence rule is required")
    if (!RRULE_PATTERN.test(normalized)) invalid(rule, "RFC 5545 recurrence requires an RRULE")
    const canonicalLines: string[] = []
    let hasStart = false
    for (const line of normalized.split("\n")) {
      const separator = line.indexOf(":")
      if (separator === -1) invalid(rule, "Invalid RFC 5545 property line: " + line)
      const prefix = line.slice(0, separator)
      const property = prefix.split(";")[0]!.toUpperCase()
      const value = line.slice(separator + 1)
      if (["DTSTART", "RDATE", "EXDATE"].includes(property)) {
        const { prefix: canonicalPrefix, hasTimeZone, tzid, valueType } = canonicalDatePropertyPrefix(
          rule,
          property,
          prefix,
        )
        const dates = value.split(",")
        if (property === "DTSTART") {
          if (hasStart) invalid(rule, "Recurrence requires exactly one DTSTART")
          if (dates.length !== 1) invalid(rule, "DTSTART requires exactly one date-time value")
          hasStart = true
        }
        const canonicalDates: string[] = []
        for (const date of dates) {
          const upperDate = date.toUpperCase()
          if (hasTimeZone && upperDate.endsWith("Z")) {
            invalid(rule, `${property} cannot combine TZID with UTC Z suffix: ${date}`)
          }
          if (valueType === "DATE") {
            if (!/^\d{8}$/.test(upperDate)) {
              invalid(rule, `${property} with VALUE=DATE requires YYYYMMDD date values: ${date}`)
            }
          } else {
            if (!/^\d{8}T\d{6}Z?$/.test(upperDate)) {
              invalid(
                rule,
                `${property} requires YYYYMMDDTHHMMSS[Z] date-time values (use VALUE=DATE for date-only values): ${date}`,
              )
            }
            if (!hasTimeZone && !upperDate.endsWith("Z")) {
              invalid(rule, `${property} requires an anchored date-time with TZID or UTC Z suffix: ${date}`)
            }
          }
          assertCalendarDate(rule, upperDate, property, tzid)
          canonicalDates.push(upperDate)
        }
        canonicalLines.push(`${canonicalPrefix}:${canonicalDates.join(",")}`)
        continue
      }
      if (property === "RRULE" || property === "EXRULE") {
        if (prefix.includes(";")) {
          invalid(rule, `${property} does not accept property parameters: ${prefix}`)
        }
        const fields = new Set<string>()
        const canonicalFields: string[] = []
        let ordinal = false
        let frequency = ""
        let byMonthValues: number[] | undefined
        let byMonthDayValues: number[] | undefined
        for (const field of value.toUpperCase().split(";")) {
          const [name, raw, extra] = field.split("=")
          if (!name || !raw || extra !== undefined || fields.has(name)) invalid(rule, "Invalid or duplicate rule part " + field)
          if (!ALLOWED_RULE_PARTS.has(name)) {
            invalid(rule, `Unsupported ${property} part ${name}; properties such as DTSTART and TZID belong on top-level lines`)
          }
          fields.add(name)
          if (name === "FREQ" && !/^(YEARLY|MONTHLY|WEEKLY|DAILY|HOURLY|MINUTELY|SECONDLY)$/.test(raw))
            invalid(rule, "Invalid recurrence frequency " + raw)
          if (name === "WKST" && !/^(MO|TU|WE|TH|FR|SA|SU)$/.test(raw))
            invalid(rule, "Invalid WKST weekday " + raw)
          if (name === "UNTIL") {
            if (!/^\d{8}T\d{6}Z$/i.test(raw)) {
              invalid(rule, "UNTIL must be an explicit UTC date-time (YYYYMMDDTHHMMSSZ): " + raw)
            }
            assertCalendarDate(rule, raw, "UNTIL")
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
            if (name === "BYMONTH") byMonthValues = uniqueSorted
            if (name === "BYMONTHDAY") byMonthDayValues = uniqueSorted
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
        if (byMonthValues && byMonthDayValues) {
          const maxMonthDays = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
          const hasValidCalendarDay = byMonthValues.some((month) => {
            const limit = maxMonthDays[month] ?? 0
            return byMonthDayValues!.some((day) => Math.abs(day) <= limit)
          })
          if (!hasValidCalendarDay) {
            invalid(rule, "BYMONTH and BYMONTHDAY cannot match any calendar date")
          }
        }
        if (!fields.has("FREQ")) invalid(rule, "A recurrence rule requires one FREQ")
        if (fields.has("COUNT") && fields.has("UNTIL")) invalid(rule, "COUNT and UNTIL are mutually exclusive")
        canonicalLines.push(`${property}:${canonicalFields.join(";")}`)
        continue
      }
      canonicalLines.push(line)
    }
    if (!hasStart) invalid(rule, "Recurrence requires exactly one DTSTART")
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
    const parsed = parseRaw(rule)
    if (!(parsed instanceof RRuleSet)) return occurrences(parsed, after).next().value ?? null

    // Each rule consumes its own COUNT before exclusions. Explicit dates have
    // already been resolved in their property timezone by the parser.
    const excluded = new Set(parsed.exdates().map(date => date.getTime()))
    const exclusions = parsed.exrules()
    const streams = parsed.rrules()
      .filter(item => !exclusions.some(other => covers(other, item)) && !clockCovered(item, exclusions))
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

  function positions(values: number[], selectors: number[] | null) {
    if (!selectors?.length) return values
    return [...new Set(selectors.map(pos => values.at(pos > 0 ? pos - 1 : pos))
      .filter((n): n is number => n !== undefined))].sort((a, b) => a - b)
  }

  // All subdaily arithmetic starts on a wall-clock unit boundary. Smaller
  // fields expand within that unit, larger fields filter the clock tick.
  function clock(o: RRule["options"]) {
    const unit = o.freq === RRule.HOURLY ? 3600 : o.freq === RRule.MINUTELY ? 60 : 1
    const anchor = Math.floor(o.dtstart.getTime() / (1000 * unit)) * unit
    const minutes = unit === 3600 ? o.byminute : [0]
    const seconds = unit > 1 ? o.bysecond : [0]
    const offsets = minutes.flatMap(m => seconds.map(s => m * 60 + s))
    const cycle = o.byhour?.length ? 86400 : unit <= 60 && o.byminute?.length ? 3600
      : unit === 1 && o.bysecond?.length ? 60 : unit
    const accepts = (tick: number) =>
      (!o.byhour?.length || o.byhour.includes(Math.floor(tick / 3600))) &&
      (unit > 60 || !o.byminute?.length || o.byminute.includes(Math.floor(tick / 60) % 60)) &&
      (unit > 1 || !o.bysecond?.length || o.bysecond.includes(tick % 60))
    return { anchor, unit, step: o.interval * unit, offsets, accepts, cycle }
  }

  type Progression = { residue: bigint; period: bigint }

  // Restrict the union to the included progression. A compatible exclusion
  // hits one class in every period/gcd ticks. Partition by the smallest such
  // modulus until each class is covered, without enumerating a huge LCM.
  function coveredProgression(start: bigint, step: bigint, terms: Progression[]): boolean {
    let split = BigInt(terms.length + 1)
    const active: Progression[] = []
    for (const term of terms) {
      let a = step, b = term.period
      while (b) [a, b] = [b, a % b]
      if ((start - term.residue) % a) continue
      const classes = term.period / a
      if (classes === 1n) return true
      if (classes < split) split = classes
      active.push(term)
    }
    if (split > BigInt(active.length)) return false
    for (let i = 0n; i < split; i++) {
      if (!coveredProgression(start + i * step, step * split, active)) return false
    }
    return true
  }

  function clockCovered(rule: RRule, exclusions: RRule[]) {
    const o = rule.options
    if (o.freq < RRule.HOURLY || !exclusions.length) return false
    const eligible = exclusions.filter(({ options: x }) =>
      x.freq >= RRule.HOURLY && !x.count && (!x.until || (o.until && x.until >= o.until)) &&
      x.tzid === o.tzid && x.dtstart.getTime() === o.dtstart.getTime() &&
      // Local gaps can change which expansion occupies a selected position.
      !(x.tzid && x.bysetpos?.length && x.freq !== RRule.SECONDLY))
    if (!eligible.length || !residuesCovered(rule, eligible)) return false
    const always = eligible.filter(({ options: x }) =>
      (!x.bymonth?.length || isDeepStrictEqual(x.bymonth, o.bymonth)) &&
      (!x.byweekday?.length || isDeepStrictEqual(x.byweekday, o.byweekday)) &&
      (!x.byyearday?.length || isDeepStrictEqual(x.byyearday, o.byyearday)) &&
      (!(x.bymonthday.length || x.bynmonthday.length) ||
        (isDeepStrictEqual(x.bymonthday, o.bymonthday) && isDeepStrictEqual(x.bynmonthday, o.bynmonthday))))
    if (always.length === eligible.length || (always.length && residuesCovered(rule, always))) return true

    // Different calendar selectors can jointly cover the same clocks. Check
    // each distinct set of applicable exclusions once over a Gregorian cycle.
    const checked = new Set<string>()
    const first = Math.floor(o.dtstart.getTime() / DAY) * DAY
    const cycleDays = [rule, ...eligible].some(({ options: x }) =>
      x.bymonth?.length || x.bymonthday.length || x.bynmonthday.length || x.byyearday?.length) ? 146097 : 7
    const end = Math.min(first + cycleDays * DAY, (o.until?.getTime() ?? Infinity) + DAY)
    for (let day = first; day < end; day += DAY) {
      if (!calendarMatches(day, o)) continue
      const key = eligible.map(x => calendarMatches(day, x.options) ? "1" : "0").join("")
      if (checked.has(key)) continue
      const active = eligible.filter((_, i) => key[i] === "1")
      if (!active.length || (active.length < eligible.length && !residuesCovered(rule, active))) return false
      checked.add(key)
    }
    return true
  }

  function residuesCovered(rule: RRule, eligible: RRule[]) {
    const o = rule.options
    const clocks = [rule, ...eligible].map(({ options }) => ({ ...clock(options), options }))
    const cycle = clocks.reduce((max, c) => Math.max(max, c.cycle), 1)
    function* reachable(c: typeof clocks[number]) {
      const period = c.step / gcd(c.step, cycle) * cycle
      const offsets = c === clocks[0] && o.tzid ? c.offsets : positions(c.offsets, c.options.bysetpos)
      // The least common multiple contains at most one progression per
      // clock slot. Its size is bounded by one day even for large intervals.
      for (let tick = (c.anchor % period + period) % period; tick < period; tick += c.step) {
        if (!c.accepts(tick % 86400)) continue
        for (const offset of offsets) yield { slot: (tick + offset) % cycle, residue: tick + offset, period }
      }
    }
    const bySlot = new Map<number, Progression[]>()
    for (const c of clocks.slice(1)) {
      for (const { slot, residue, period } of reachable(c)) {
        const terms = bySlot.get(slot) ?? []
        terms.push({ residue: BigInt(residue), period: BigInt(period) })
        bySlot.set(slot, terms)
      }
    }
    for (const { slot, residue, period } of reachable(clocks[0])) {
      const terms = bySlot.get(slot)
      if (!terms || !coveredProgression(BigInt(residue), BigInt(period), terms)) return false
    }
    return true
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

  // rrule intersects plain and ordinal weekdays. Walk the period in calendar
  // order instead, accepting either predicate once per date. The first period
  // includes dates before DTSTART for position selection only.
  function* mixedWeekdays(o: RRule["options"], after: number): Generator<number, void> {
    const origin = o.dtstart.getTime()
    const monthly = o.freq === RRule.MONTHLY
    const monthOrdinal = monthly || !!o.bymonth?.length
    const until = o.until?.getTime() ?? Infinity
    if (after >= until) return
    let remaining = o.count ?? Infinity
    const period = new Date(origin)
    period.setUTCHours(0, 0, 0, 0)
    period.setUTCDate(1)
    if (!monthly) period.setUTCMonth(0)
    const rest = { ...o, byweekday: [] }
    function* candidates(first: number, end: number) {
      for (let day = first; day < end; day += DAY) {
        if (!calendarMatches(day, rest)) continue
        const date = new Date(day)
        const weekday = (date.getUTCDay() + 6) % 7
        if (!o.byweekday.includes(weekday)) {
          const forward = monthOrdinal ? date.getUTCDate() - 1 : (day - first) / DAY
          const backward = monthOrdinal ? (date.setUTCMonth(date.getUTCMonth() + 1, 0) - day) / DAY : (end - day) / DAY - 1
          if (!o.bynweekday?.some(([wd, n]) => wd === weekday &&
            n === (n > 0 ? 1 + Math.floor(forward / 7) : -1 - Math.floor(backward / 7)))) continue
        }
        for (const h of o.byhour) for (const m of o.byminute) for (const s of o.bysecond) {
          const wall = day + ((h * 60 + m) * 60 + s) * 1000
          const time = o.tzid ? localInstant(wall, o.tzid) : wall
          if (time !== undefined) yield time
        }
      }
    }
    let scannedPeriods = 0
    const maxPeriods = 20_000
    while (period.getUTCFullYear() < 10000 && period.getTime() <= until + DAY && scannedPeriods < maxPeriods) {
      scannedPeriods++
      const first = period.getTime()
      const end = new Date(first)
      end.setUTCMonth(end.getUTCMonth() + (monthly ? 1 : 12))
      period.setUTCMonth(period.getUTCMonth() + (monthly ? 1 : 12) * o.interval)
      if (!o.count && end.getTime() + DAY <= after) continue
      const stream = candidates(first, end.getTime())
      for (const time of o.bysetpos?.length ? positions([...stream], o.bysetpos) : stream) {
        const wall = o.tzid ? DateTime.fromMillis(time, { zone: o.tzid }).toUTC(0, { keepLocalTime: true }).toMillis() : time
        if (wall < origin) continue
        if (time > until) return
        if (time > after) yield time
        if (--remaining === 0) return
      }
    }
  }

  function* occurrences(rule: RRule, after: number): Generator<number, void> {
    const o = rule.options
    if (o.byweekday?.length && o.bynweekday?.length) {
      yield* mixedWeekdays(o, after)
      return
    }
    if (o.freq < RRule.HOURLY) {
      for (let date = rule.after(new Date(after)); date; date = rule.after(date)) yield date.getTime()
      return
    }
    const until = o.until?.getTime() ?? Infinity
    if (after >= until) return
    const schedule = clock(o)
    const unit = schedule.unit * 1000
    const origin = o.dtstart.getTime()
    const firstDay = Math.floor(origin / DAY) * DAY
    const anchor = schedule.anchor * 1000
    const step = schedule.step * 1000
    const stride = gcd(step, DAY)

    // A tick t belongs to a day d iff d + t = anchor (mod step).
    // Only DAY / gcd(step, DAY) clock residues can ever be reached.
    const phases = new Map<number, number[]>()
    for (let tick = (anchor - firstDay) % stride; tick < DAY; tick += stride) {
      if (!schedule.accepts(tick / 1000)) continue
      const key = tick % step
      const ticks = phases.get(key)
      if (ticks) ticks.push(tick)
      else phases.set(key, [tick])
    }
    if (!phases.size) return

    // Smaller fields expand inside a single period. Select positions after
    // removing nonexistent local times, then apply DTSTART and COUNT.
    const offsets = schedule.offsets.map(s => s * 1000)
    const select = (values: number[]) => positions(values, o.bysetpos)
    const ordinary = select(offsets)
    if (!ordinary.length) return
    const zone = o.tzid
    const wall = (ms: number) => zone ? DateTime.fromMillis(ms, { zone }).toUTC(0, { keepLocalTime: true }).toMillis() : ms
    const cursor = wall(after)
    const cursorDay = Math.floor(cursor / DAY) * DAY
    let remaining = o.count ?? Infinity
    const maxHorizonMs = Math.min(Date.UTC(10000, 0, 1), Math.max(firstDay, cursorDay) + 400 * 366 * DAY)
    const limit = Math.min(maxHorizonMs, until + 2 * DAY)
    let scannedDays = 0
    const maxDays = 150_000
    for (let day = o.count ? firstDay : Math.max(firstDay, cursorDay); day < limit && scannedDays < maxDays; day += DAY) {
      scannedDays++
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
    const parsed = parseRaw(rule)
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
    const lines = parseRaw(rule)
      .toString()
      .split("\n")
      .map((line) =>
        /^(?:RRULE|EXRULE):/i.test(line)
          ? line.replace(/\bUNTIL=(\d{8}T\d{6})(?!Z)\b/gi, "UNTIL=$1Z")
          : line,
      )
    const first = lines.findIndex(line => /^DTSTART[:;]/i.test(line))
    return lines.filter((line, index) => index === first || line !== lines[first]).join("\n")
  }

  function assertCalendarDate(rule: string, value: string, property = "calendar date", timeZone?: string) {
    const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/i.exec(value)
    if (!match) invalid(rule, `Invalid ${property} value: ${value}`)
    const [, year, month, day, hour = 0, minute = 0, second = 0] = match.map(Number)
    if (year! < 100) invalid(rule, `Invalid ${property} year (must be >= 0100): ${value}`)
    const date = new Date(0)
    date.setUTCFullYear(year!, month! - 1, day)
    if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day ||
        hour > 23 || minute > 59 || second > 59) invalid(rule, `Invalid ${property} value: ${value}`)
    if (timeZone) {
      const local = DateTime.fromObject({ year, month, day, hour, minute, second }, { zone: timeZone })
      if (!local.isValid) {
        invalid(rule, `Nonexistent local ${property} in timezone ${timeZone}: ${value}`)
      }
      if (
        property === "DTSTART" &&
        (local.year !== year ||
          local.month !== month ||
          local.day !== day ||
          local.hour !== hour ||
          local.minute !== minute ||
          local.second !== second)
      ) {
        invalid(rule, `Nonexistent local ${property} in timezone ${timeZone}: ${value}`)
      }
    }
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
