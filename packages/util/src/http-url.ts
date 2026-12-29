/**
 * Parse and validate a remote HTTP/HTTPS service destination URL.
 * Rejects non-HTTP(S) schemes, missing hostnames, and explicit port 0 (which is
 * valid only for local ephemeral listeners, never for an addressable remote target).
 */
export function parseHttpDestinationUrl(raw: unknown): URL | undefined {
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try {
    const url = new URL(trimmed)
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    if (!url.hostname) return undefined
    if (/%[0-9a-f]{2}/i.test(url.hostname) || /\s/.test(url.hostname)) return undefined
    if (url.port === "0") return undefined
    return url
  } catch {
    return undefined
  }
}

export function isValidHttpDestinationUrl(raw: unknown): raw is string {
  return parseHttpDestinationUrl(raw) !== undefined
}
