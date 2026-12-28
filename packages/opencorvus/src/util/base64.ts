const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/
// Canonical base64 trailing bits must be zero:
// - 2 unpadded chars (12 bits -> 1 byte + 4 zero bits): index & 0x0f === 0
// - 3 unpadded chars (18 bits -> 2 bytes + 2 zero bits): index & 0x03 === 0
const VALID_TRAILING_2_CHARS = "AQgw"
const VALID_TRAILING_3_CHARS = "AEIMQUYcgkosw048"

/** Single-source grammar equivalent to `isCanonical`: standard raw base64 alphabet,
 * optional canonical `=` / `==` padding aligned to 4-character quanta, and zeroed trailing bits. */
export const CANONICAL_RAW_BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=?|[A-Za-z0-9+/][AQgw](?:==)?)$/

/** One canonical alphabet, padding and trailing-bit check for both declared
 * binary fields and potential payloads found while scanning ordinary text. */
function isCanonical(payload: string) {
  if (typeof payload !== "string" || payload.length < 2 || !BASE64_PATTERN.test(payload)) return false
  const length = payload.length
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0
  if (padding && length % 4 !== 0) return false
  const end = length - padding
  switch (end % 4) {
    case 2: return VALID_TRAILING_2_CHARS.includes(payload[end - 1]!)
    case 3: return VALID_TRAILING_3_CHARS.includes(payload[end - 1]!)
    default: return end % 4 === 0
  }
}

function invalidPayload(payload: string, context: string): never {
  const reason = typeof payload !== "string" || !payload ? "expected non-empty" : "invalid"
  throw new Error(`${context}: ${reason} base64 payload`)
}

export function assertRawBase64Payload(payload: string, context: string): void {
  if (!isCanonical(payload)) invalidPayload(payload, context)
}

export function decodeBase64Candidate(payload: string): Buffer | undefined {
  if (!isCanonical(payload)) return
  const pad = (4 - (payload.length % 4)) % 4
  return Buffer.from(pad === 0 ? payload : payload + "=".repeat(pad), "base64")
}

/** Strict raw base64 decoding shared by ingress and durable identity builders. */
export function decodeRawBase64Payload(payload: string, context: string): Buffer {
  return decodeBase64Candidate(payload) ?? invalidPayload(payload, context)
}
