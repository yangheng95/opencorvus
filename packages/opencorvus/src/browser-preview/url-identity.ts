import { isHttpBrowserPreviewUrl } from "@opencorvus-ai/transport-protocol"
import { isLoopbackHost, isPrivateOrLoopbackHost, isSelfServerTarget, normalizeHostname } from "@/browser/network-policy"
import { tryServerUrl } from "@/server/runtime-url"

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

/**
 * Single-source SSRF & self-control-plane policy for Task Browser Preview URLs:
 * permits public HTTP(S) and user-owned loopback dev servers while refusing
 * OpenCorvus's own control-plane origin (including *.localhost & loopback aliases)
 * and non-loopback private/link-local/cloud-metadata addresses.
 */
export function browserPreviewUrlPolicyReason(
  rawUrl: string,
  selfOrigin: string | undefined = tryServerUrl()?.origin,
): string | undefined {
  const canonical = canonicalBrowserPreviewUrl(rawUrl)
  if (!canonical) return "Expected an HTTP(S) browser preview URL."
  const parsed = new URL(canonical)
  if (isSelfServerTarget(parsed, selfOrigin)) {
    return "Refusing to preview the OpenCorvus server origin."
  }
  const host = normalizeHostname(parsed.hostname)
  if (isPrivateOrLoopbackHost(host) && !isLoopbackHost(host)) {
    return `Refusing to preview private or link-local address '${parsed.hostname}'.`
  }
  return undefined
}

export function assertBrowserPreviewUrlAllowed(
  rawUrl: string,
  selfOrigin: string | undefined = tryServerUrl()?.origin,
): string {
  const reason = browserPreviewUrlPolicyReason(rawUrl, selfOrigin)
  if (reason) throw new Error(reason)
  return canonicalBrowserPreviewUrl(rawUrl)!
}
