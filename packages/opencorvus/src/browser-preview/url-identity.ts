import { isHttpBrowserPreviewUrl } from "@opencorvus-ai/transport-protocol"

// Use the same host/port grammar for command output and scheme-less input.
export const previewLocalAuthority = /(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]):\d{1,5}/i
const schemeLessLocalUrl = new RegExp(`^${previewLocalAuthority.source}(?:[/?#][^\\s]*)?$`, "i")

/** Canonical Browser Preview URL identity. WHATWG URL serialization
 * normalizes scheme and host while preserving the case-sensitive
 * path, query, and fragment components. */
export function canonicalBrowserPreviewUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const raw = value.trim()
  if (!raw) return undefined
  const schemeLess = schemeLessLocalUrl.test(raw)
  try {
    const url = new URL(schemeLess ? "http://" + raw : raw)
    // A listener can bind every interface. A preview client needs a concrete destination.
    if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1"
    if (url.hostname === "[::]") url.hostname = "[::1]"
    const normalized = url.toString()
    return isHttpBrowserPreviewUrl(normalized) ? normalized : undefined
  } catch {
    return undefined
  }
}
