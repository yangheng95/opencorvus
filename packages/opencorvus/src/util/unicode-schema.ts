import z from "zod"

export const LONE_SURROGATE_MESSAGE = "Must be well-formed Unicode without lone UTF-16 surrogates"
export const NULL_BYTE_MESSAGE = "Must not contain NUL bytes"

export function isWellFormedUnicode(value: string): boolean {
  return value.isWellFormed()
}

export function wellFormedUnicodeString(surrogateMessage = LONE_SURROGATE_MESSAGE) {
  return z.string().refine(isWellFormedUnicode, surrogateMessage)
}

/**
 * Wire-visible nonblank well-formed Unicode string schema that preserves exact
 * external identifier bytes (no trimming) while rejecting whitespace-only
 * values and lone UTF-16 surrogates.
 */
export function nonBlankUntrimmedUnicodeString(options?: {
  maxLength?: number
  blankMessage?: string
  surrogateMessage?: string
  nullByteMessage?: string
}) {
  const blankMessage = options?.blankMessage ?? "must contain non-whitespace characters"
  const surrogateMessage = options?.surrogateMessage ?? LONE_SURROGATE_MESSAGE
  const nullByteMessage = options?.nullByteMessage ?? NULL_BYTE_MESSAGE
  const base = z.string().min(1)
  const bounded = options?.maxLength !== undefined ? base.max(options.maxLength) : base
  return bounded
    .regex(/\S/, blankMessage)
    .refine(isWellFormedUnicode, surrogateMessage)
    .refine((value) => !value.includes("\u0000"), nullByteMessage)
}

/**
 * Wire-visible nonblank well-formed Unicode string schema.
 *
 * Declares `minLength: 1`, optional `maxLength`, and `pattern: "\\S"` in
 * generated JSON Schema / OpenAPI before trimming so published schemas and
 * runtime validation agree on whitespace-only strings, while rejecting unpaired
 * UTF-16 surrogates before SQLite persistence or idempotency lookup.
 */
export function nonBlankUnicodeString(options?: {
  maxLength?: number
  blankMessage?: string
  surrogateMessage?: string
  nullByteMessage?: string
}) {
  const blankMessage = options?.blankMessage ?? "Must contain non-whitespace characters"
  const surrogateMessage = options?.surrogateMessage ?? LONE_SURROGATE_MESSAGE
  const nullByteMessage = options?.nullByteMessage ?? NULL_BYTE_MESSAGE
  const base = z.string().min(1)
  const bounded = options?.maxLength !== undefined ? base.max(options.maxLength) : base
  return bounded
    .regex(/\S/, blankMessage)
    .refine(isWellFormedUnicode, surrogateMessage)
    .refine((value) => !value.includes("\u0000"), nullByteMessage)
    .trim()
}
