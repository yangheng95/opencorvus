export type TimelineOrderDomain =
  | "task"
  | "control"
  | "message"
  | "part"
  | "protocol"
  | "session"
  | "board_goal"
  | "interaction"

const DOMAIN_RANK: Record<TimelineOrderDomain, number> = {
  task: 10,
  control: 20,
  message: 30,
  part: 31,
  protocol: 40,
  session: 50,
  board_goal: 60,
  interaction: 70,
}

const MAX_ORDER_WIDTH_INTEGER = Number.MAX_SAFE_INTEGER // 9_007_199_254_740_991 (16 decimal digits)
const FIXED_16_DIGITS = /^\d{16}$/

function positiveInteger(value: unknown, label: string): number {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number <= 0 || number > MAX_ORDER_WIDTH_INTEGER) {
    throw new Error(`timeline order ${label} must be a positive safe integer within 16 digits`)
  }
  return number
}

function nonnegativeInteger(value: unknown, label: string): number {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 0 || number > MAX_ORDER_WIDTH_INTEGER) {
    throw new Error(`timeline order ${label} must be a nonnegative safe integer within 16 digits`)
  }
  return number
}

function parseCanonicalOrderKey(value: unknown, label = "timeline order key"): {
  key: string
  time: number
  rank: number
  sequence: number
  domain: TimelineOrderDomain
  id: string
} {
  if (typeof value !== "string") throw new Error(`${label} is required`)
  const key = value.trim()
  if (!key) throw new Error(`${label} is required`)
  if (value !== key) throw new Error(`${label} must not contain leading or trailing whitespace: ${JSON.stringify(value)}`)
  if (!key.startsWith("v1:")) throw new Error(`${label} has unsupported version: ${key}`)
  const fields = key.split(":")
  if (fields.length !== 6) throw new Error(`${label} must have 6 colon-separated fields: ${key}`)
  const [, rawTime, rawRank, rawSeq, rawDomain, rawID] = fields
  if (!FIXED_16_DIGITS.test(rawTime!) || !FIXED_16_DIGITS.test(rawRank!) || !FIXED_16_DIGITS.test(rawSeq!)) {
    throw new Error(`${label} has invalid numeric segments: ${key}`)
  }
  if (!Object.prototype.hasOwnProperty.call(DOMAIN_RANK, rawDomain!)) {
    throw new Error(`${label} has unknown domain: ${key}`)
  }
  const domain = rawDomain as TimelineOrderDomain
  const time = positiveInteger(Number(rawTime), "time")
  const sequence = nonnegativeInteger(Number(rawSeq), "sequence")
  const rank = Number(rawRank)
  if (rank !== DOMAIN_RANK[domain]) {
    throw new Error(`${label} rank does not match domain ${domain}: ${key}`)
  }
  const id = entityID(rawID)
  if (rawID !== id) {
    throw new Error(`${label} entity id is not canonical: ${key}`)
  }
  return { key, time, rank, sequence, domain, id }
}

function entityID(value: unknown): string {
  const id = String(value || "").trim()
  if (!id) throw new Error("timeline order entity id is required")
  if (id.includes(":")) {
    throw new Error(`timeline order entity id must not contain colon: ${id}`)
  }
  return id
}

function pad(value: number): string {
  return String(value).padStart(16, "0")
}

export function timelineOrderKey(input: {
  domain: TimelineOrderDomain
  time: number
  id: string
  sequence?: number
}): string {
  const rank = DOMAIN_RANK[input.domain]
  if (rank === undefined) throw new Error(`timeline order domain is unknown: ${input.domain}`)
  const time = positiveInteger(input.time, "time")
  const sequence = input.sequence == null ? 0 : nonnegativeInteger(input.sequence, "sequence")
  return `v1:${pad(time)}:${pad(rank)}:${pad(sequence)}:${input.domain}:${entityID(input.id)}`
}

export function timelineMessageOrderKey(message: { info?: { id?: unknown; time?: { created?: unknown } } }): string {
  const info = message?.info
  return timelineOrderKey({
    domain: "message",
    time: positiveInteger(info?.time?.created, "message time.created"),
    id: entityID(info?.id),
  })
}

export function timelinePartOrderKey(part: { id?: unknown; timeCreated?: unknown }): string {
  return timelineOrderKey({
    domain: "part",
    time: positiveInteger(part?.timeCreated, "part time_created"),
    id: entityID(part?.id),
  })
}

export function timelineInteractionResponseOrderKey(input: { id: unknown; timeResolved: unknown }): string {
  return timelineOrderKey({
    domain: "interaction",
    time: positiveInteger(input.timeResolved, "interaction time_resolved"),
    id: `${entityID(input.id)}_response`,
  })
}

/** SQLite's BINARY order for stored UTF-8 text follows Unicode code points. */
export function compareTimelineText(left: string, right: string): number {
  if (left === right) return 0
  const end = Math.min(left.length, right.length)
  for (let i = 0; i < end; ) {
    const a = left.codePointAt(i)!
    const b = right.codePointAt(i)!
    if (a !== b) return a < b ? -1 : 1
    i += a > 0xffff ? 2 : 1
  }
  return left.length < right.length ? -1 : 1
}

export function compareTimelineOrderKeys(left: string, right: string): number {
  const a = parseCanonicalOrderKey(left, "timeline order key").key
  const b = parseCanonicalOrderKey(right, "timeline order key").key
  return compareTimelineText(a, b)
}

export function timelineOrderKeyDomain(value: unknown, label = "timeline order key"): TimelineOrderDomain {
  return parseCanonicalOrderKey(value, label).domain
}

export function requireTimelineOrderKeyDomain(
  value: unknown,
  label: string,
  expectedDomain: TimelineOrderDomain,
): string {
  const actualDomain = timelineOrderKeyDomain(value, label)
  const key = value as string
  if (actualDomain !== expectedDomain) {
    throw new Error(`${label} expected ${expectedDomain} orderKey, got ${actualDomain}: ${key}`)
  }
  return key
}

/** Validate the complete canonical key and its entity, including the encoded rank. */
export function requireTimelineEntityOrderKey(value: unknown, domain: "message" | "part", expectedID: string | null) {
  if (typeof value !== "string") throw new Error(`timeline order ${domain}/${expectedID} key is required`)
  const fields = value.split(":")
  const id = expectedID === null ? fields[5] : entityID(expectedID)
  const timeCreated = Number(fields[1])
  if (fields.length !== 6 || fields[4] !== domain || !id || fields[5] !== id ||
    value !== timelineOrderKey({ domain, id, time: timeCreated })) {
    throw new Error(`timeline order ${domain}/${id} key is not canonical: ${value}`)
  }
  return { id, timeCreated }
}
