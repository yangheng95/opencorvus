const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/
// Canonical base64 trailing bits must be zero:
// - 2 unpadded chars (12 bits -> 1 byte + 4 zero bits): index & 0x0f === 0
// - 3 unpadded chars (18 bits -> 2 bytes + 2 zero bits): index & 0x03 === 0
const VALID_TRAILING_2_CHARS = "AQgw"
const VALID_TRAILING_3_CHARS = "AEIMQUYcgkosw048"

/** Zero-allocation strict canonical base64 validator matching Buffer round-trip semantics. */
export function assertRawBase64Payload(payload: string, context: string): void {
  if (typeof payload !== "string" || payload.length === 0) {
    throw new Error(`${context}: expected non-empty base64 payload`)
  }
  const len = payload.length
  const hasPad = payload.charCodeAt(len - 1) === 61 // '='
  if (
    len % 4 === 1 ||
    (hasPad && len % 4 !== 0) ||
    !BASE64_PATTERN.test(payload)
  ) {
    throw new Error(`${context}: invalid base64 payload`)
  }
  let unpaddedLen = len
  if (unpaddedLen > 0 && payload.charCodeAt(unpaddedLen - 1) === 61) unpaddedLen -= 1
  if (unpaddedLen > 0 && payload.charCodeAt(unpaddedLen - 1) === 61) unpaddedLen -= 1
  if (unpaddedLen < 2) {
    throw new Error(`${context}: invalid base64 payload`)
  }
  const rem = unpaddedLen % 4
  if (rem === 1) {
    throw new Error(`${context}: invalid base64 payload`)
  }
  if (rem === 2 && !VALID_TRAILING_2_CHARS.includes(payload[unpaddedLen - 1]!)) {
    throw new Error(`${context}: invalid base64 payload`)
  }
  if (rem === 3 && !VALID_TRAILING_3_CHARS.includes(payload[unpaddedLen - 1]!)) {
    throw new Error(`${context}: invalid base64 payload`)
  }
}

/** Strict raw base64 decoding shared by ingress and durable identity builders. */
export function decodeRawBase64Payload(payload: string, context: string): Buffer {
  assertRawBase64Payload(payload, context)
  const pad = (4 - (payload.length % 4)) % 4
  const padded = pad === 0 ? payload : payload + "=".repeat(pad)
  const bytes = Buffer.from(padded, "base64")
  if (bytes.length === 0) {
    throw new Error(`${context}: invalid base64 payload`)
  }
  return bytes
}
