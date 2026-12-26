import { ProviderError } from "@/provider/error"
import { redactInlinePayloads } from "@/util/inline-base64"
import { inlineCredential } from "@/util/inline-credential"

const inlineCredentials = new RegExp(inlineCredential.source, "g")

/**
 * Single credential, private-key, and inline-payload sanitizer shared by
 * Project Memory capture, historical conversation indexing, and retrieval.
 */
export function sanitizeMemoryText(input: string): string {
  let value = redactInlinePayloads(ProviderError.redactSensitiveProviderText(input))
  value = value.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
    "<redacted>",
  )
  value = value.replace(
    /\b(password|passwd|pwd|token|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|private[_ -]?key|credential)s?(["']?\s*[:=]\s*["']?)([^\s,;"'}]+)/gi,
    "$1$2<redacted>",
  )
  return value.replace(inlineCredentials, "<redacted>")
}

/**
 * Credential-redacted, NUL-safe projection shared by historical conversation
 * FTS5 indexing, query normalization, and highlight excerpt mapping so SQLite's
 * C highlight() never truncates at embedded NUL bytes.
 */
export function sanitizeConversationSearchText(input: string): string {
  return sanitizeMemoryText(input).replaceAll("\0", " ")
}
