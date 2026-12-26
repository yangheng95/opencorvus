import { awaitWithAbort } from "@/util/abort"
import { lookup as dnsLookup } from "node:dns/promises"
import net from "node:net"
import z from "zod"
import { normalizeHostname } from "@/sandbox/network-proxy"

const MAX_HTML_SNIFF_BYTES = 64 * 1024
const PROBE_TIMEOUT_MS = 6_000
const MAX_REDIRECT_HOPS = 5
const MAX_TITLE_CHARS = 240
const MAX_DESCRIPTION_CHARS = 360

type ResolvedHostAddress = Readonly<{ address: string }>

function isLoopbackHost(hostname: string): boolean {
  const normalized = normalizeHostname(hostname)
  if (!normalized) return false
  if (normalized === "localhost" || normalized.endsWith(".localhost") || normalized === "::1") return true
  if (normalized.startsWith("::ffff:")) return isLoopbackHost(normalized.slice(7))
  if (net.isIP(normalized) === 4) {
    return normalized.split(".")[0] === "127"
  }
  return false
}

function isNonLoopbackBlockedAddress(hostname: string): boolean {
  const normalized = normalizeHostname(hostname)
  if (!normalized) return true
  if (
    normalized === "metadata.google.internal" ||
    normalized === "metadata.goog" ||
    normalized === "0.0.0.0" ||
    normalized === "::"
  ) {
    return true
  }
  if (normalized.startsWith("::ffff:")) {
    return isNonLoopbackBlockedAddress(normalized.slice(7))
  }
  const family = net.isIP(normalized)
  if (family === 4) {
    const octets = normalized.split(".").map((segment) => Number.parseInt(segment, 10))
    if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
      return true
    }
    const [a, b] = octets as [number, number, number, number]
    if (a === 0 || a === 10) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    return false
  }
  if (family === 6) {
    const first = normalized.split(":")[0] ?? ""
    if (/^f[cd][0-9a-f]{2}$/.test(first)) return true
    if (/^fe[89ab][0-9a-f]$/.test(first)) return true
    return false
  }
  return false
}

function isSelfServerTarget(target: URL, selfOrigin?: string): boolean {
  if (!selfOrigin) return false
  let selfUrl: URL
  try {
    selfUrl = new URL(selfOrigin)
  } catch {
    return false
  }
  if (target.origin === selfUrl.origin) return true
  if (
    isLoopbackHost(target.hostname) &&
    isLoopbackHost(selfUrl.hostname) &&
    target.protocol === selfUrl.protocol &&
    effectivePort(target) === effectivePort(selfUrl)
  ) {
    return true
  }
  return false
}

async function assertWebEmbedTargetAllowed(
  target: URL,
  options: {
    selfOrigin?: string
    signal: AbortSignal
    skipDnsLookup?: boolean
    lookup?: (hostname: string, signal: AbortSignal) => Promise<readonly ResolvedHostAddress[]>
  },
): Promise<void> {
  if (isSelfServerTarget(target, options.selfOrigin)) {
    throw new WebEmbedProbeInvalidUrlError("Refusing to probe the OpenCorvus server origin.")
  }
  const normalizedHost = normalizeHostname(target.hostname)
  if (isNonLoopbackBlockedAddress(normalizedHost)) {
    throw new WebEmbedProbeInvalidUrlError(
      `Refusing to probe private or link-local address '${target.hostname}'.`,
    )
  }
  if (options.skipDnsLookup || isLoopbackHost(normalizedHost) || net.isIP(normalizedHost) !== 0) {
    return
  }
  const lookupFn =
    options.lookup ??
    (async (hostname: string): Promise<readonly ResolvedHostAddress[]> => {
      const addresses = await dnsLookup(hostname, { all: true })
      return addresses.map((item) => ({ address: item.address }))
    })
  let resolved: readonly ResolvedHostAddress[]
  try {
    options.signal.throwIfAborted()
    resolved = await awaitWithAbort(lookupFn(normalizedHost, options.signal), options.signal)
  } catch (error) {
    options.signal.throwIfAborted()
    throw error
  }
  for (const candidate of resolved) {
    if (isNonLoopbackBlockedAddress(candidate.address)) {
      throw new WebEmbedProbeInvalidUrlError(
        `Refusing to probe host '${target.hostname}' resolving to private or link-local address '${candidate.address}'.`,
      )
    }
    if (options.selfOrigin && isLoopbackHost(candidate.address)) {
      const resolvedUrl = new URL(target.toString())
      resolvedUrl.hostname = candidate.address.includes(":") ? `[${candidate.address}]` : candidate.address
      if (isSelfServerTarget(resolvedUrl, options.selfOrigin)) {
        throw new WebEmbedProbeInvalidUrlError("Refusing to probe the OpenCorvus server origin.")
      }
    }
  }
}

export const WebEmbedProbeBlockReasonSchema = z.enum([
  "x-frame-options",
  "csp-frame-ancestors",
  "unreachable",
])
export type WebEmbedProbeBlockReason = z.infer<typeof WebEmbedProbeBlockReasonSchema>

export const WebEmbedProbeResultSchema = z
  .object({
    url: z.string(),
    finalUrl: z.string(),
    status: z.number().int().nonnegative().optional(),
    contentType: z.string().optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    embeddable: z.boolean(),
    blockReason: WebEmbedProbeBlockReasonSchema.optional(),
    detail: z.string().optional(),
  })
  .strict()
export type WebEmbedProbeResult = z.infer<typeof WebEmbedProbeResultSchema>

export class WebEmbedProbeInvalidUrlError extends Error {
  override readonly name = "WebEmbedProbeInvalidUrlError"
  constructor(message: string) {
    super(message)
  }
}

export function validateWebEmbedUrl(raw: string): URL {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new WebEmbedProbeInvalidUrlError("Expected a valid http:// or https:// URL.")
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WebEmbedProbeInvalidUrlError("Only http:// and https:// URLs can be probed for preview.")
  }
  return parsed
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""
    })
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);/gi, (entity) => {
      switch (entity.toLowerCase()) {
        case "&amp;":
          return "&"
        case "&lt;":
          return "<"
        case "&gt;":
          return ">"
        case "&quot;":
          return '"'
        case "&apos;":
          return "'"
        case "&nbsp;":
          return " "
        default:
          return entity
      }
    })
}

function normalizeMetadataText(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return undefined
  const collapsed = decodeHtmlEntities(value).replace(/\s+/g, " ").trim()
  if (!collapsed) return undefined
  return collapsed.length > maxLength ? `${collapsed.slice(0, maxLength - 1).trimEnd()}…` : collapsed
}

function parseTagAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const pattern = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(tag)) !== null) {
    const key = match[1]!.toLowerCase()
    const value = match[2] ?? match[3] ?? match[4] ?? ""
    attrs[key] = value
  }
  return attrs
}

export function extractHtmlMetadata(html: string): { title?: string; description?: string } {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = normalizeMetadataText(titleMatch?.[1], MAX_TITLE_CHARS)

  let standardDescription: string | undefined
  let ogDescription: string | undefined
  const metaPattern = /<meta\b[^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = metaPattern.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[0])
    const content = attrs.content
    if (!content) continue
    const name = attrs.name?.trim().toLowerCase()
    const property = attrs.property?.trim().toLowerCase()
    if (name === "description" && !standardDescription) {
      standardDescription = normalizeMetadataText(content, MAX_DESCRIPTION_CHARS)
    } else if ((property === "og:description" || name === "twitter:description") && !ogDescription) {
      ogDescription = normalizeMetadataText(content, MAX_DESCRIPTION_CHARS)
    }
  }
  return {
    ...(title ? { title } : {}),
    ...(standardDescription || ogDescription ? { description: standardDescription ?? ogDescription } : {}),
  }
}

function defaultPortForProtocol(protocol: string): string {
  return protocol === "https:" ? "443" : protocol === "http:" ? "80" : ""
}

function effectivePort(url: URL): string {
  return url.port || defaultPortForProtocol(url.protocol)
}

function matchesCspHostSource(source: string, viewer: URL): boolean {
  const trimmed = source.trim()
  if (!trimmed) return false
  if (trimmed === "*") {
    return viewer.protocol === "http:" || viewer.protocol === "https:"
  }
  if (/^[a-z][a-z0-9+.-]*:$/i.test(trimmed)) {
    return viewer.protocol.toLowerCase() === trimmed.toLowerCase()
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
  const candidate = hasScheme ? trimmed : `${viewer.protocol}//${trimmed}`
  const wildcardHost = /^([a-z][a-z0-9+.-]*):\/\/\*\.([^/:]+)(?::(\d+|\*))?(?:\/.*)?$/i.exec(candidate)
  if (wildcardHost) {
    const [, scheme, suffix, port] = wildcardHost
    if (hasScheme && `${scheme!.toLowerCase()}:` !== viewer.protocol.toLowerCase()) return false
    const host = viewer.hostname.toLowerCase()
    const lowerSuffix = suffix!.toLowerCase()
    if (host !== lowerSuffix && !host.endsWith(`.${lowerSuffix}`)) return false
    if (!port) return !hasScheme || effectivePort(viewer) === defaultPortForProtocol(`${scheme!.toLowerCase()}:`)
    if (port === "*") return true
    return effectivePort(viewer) === port
  }
  const wildcardPort = /^([a-z][a-z0-9+.-]*):\/\/([^/:]+):\*(\/.*)?$/i.exec(candidate)
  if (wildcardPort) {
    const [, scheme, host] = wildcardPort
    if (hasScheme && `${scheme!.toLowerCase()}:` !== viewer.protocol.toLowerCase()) return false
    return viewer.hostname.toLowerCase() === host!.toLowerCase()
  }
  try {
    const parsed = new URL(candidate)
    if (hasScheme && parsed.protocol !== viewer.protocol) return false
    if (parsed.hostname.toLowerCase() !== viewer.hostname.toLowerCase()) return false
    if (parsed.port) return effectivePort(viewer) === parsed.port
    return effectivePort(viewer) === defaultPortForProtocol(parsed.protocol)
  } catch {
    return false
  }
}

function extractFrameAncestorsPolicies(cspHeader: string): string[][] {
  const policies: string[][] = []
  for (const policy of cspHeader.split(",")) {
    for (const directive of policy.split(";")) {
      const tokens = directive.trim().split(/\s+/).filter(Boolean)
      if (tokens.length === 0) continue
      if (tokens[0]!.toLowerCase() === "frame-ancestors") {
        policies.push(tokens.slice(1))
      }
    }
  }
  return policies
}

export function evaluateFrameEmbedPolicy(input: {
  headers: Headers
  finalUrl: string
  viewerOrigin?: string
}): { embeddable: boolean; blockReason?: WebEmbedProbeBlockReason; detail?: string } {
  const targetOrigin = (() => {
    try {
      return new URL(input.finalUrl).origin
    } catch {
      return undefined
    }
  })()
  const viewerUrl = (() => {
    if (!input.viewerOrigin) return undefined
    try {
      return new URL(input.viewerOrigin)
    } catch {
      return undefined
    }
  })()

  const csp = input.headers.get("content-security-policy")
  if (csp) {
    const policies = extractFrameAncestorsPolicies(csp)
    if (policies.length > 0) {
      for (const sources of policies) {
        const lowerSources = sources.map((item) => item.toLowerCase())
        if (lowerSources.length === 0 || lowerSources.includes("'none'")) {
          return {
            embeddable: false,
            blockReason: "csp-frame-ancestors",
            detail: `Content-Security-Policy: frame-ancestors ${sources.join(" ") || "'none'"}`,
          }
        }
        if (!viewerUrl) {
          if (!lowerSources.includes("*")) {
            return {
              embeddable: false,
              blockReason: "csp-frame-ancestors",
              detail: `Content-Security-Policy: frame-ancestors ${sources.join(" ")}`,
            }
          }
          continue
        }
        const allowed = sources.some((token) => {
          const lower = token.toLowerCase()
          if (lower === "'self'") return Boolean(targetOrigin && viewerUrl.origin === targetOrigin)
          return matchesCspHostSource(token, viewerUrl)
        })
        if (!allowed) {
          return {
            embeddable: false,
            blockReason: "csp-frame-ancestors",
            detail: `Content-Security-Policy: frame-ancestors ${sources.join(" ")}`,
          }
        }
      }
      return { embeddable: true }
    }
  }

  const xfo = input.headers.get("x-frame-options")
  if (xfo) {
    const values = xfo
      .split(",")
      .map((part) => part.trim().toUpperCase())
      .filter(Boolean)
    for (const value of values) {
      if (value === "DENY") {
        return { embeddable: false, blockReason: "x-frame-options", detail: "X-Frame-Options: DENY" }
      }
      if (value === "SAMEORIGIN") {
        if (!viewerUrl || !targetOrigin || viewerUrl.origin !== targetOrigin) {
          return { embeddable: false, blockReason: "x-frame-options", detail: "X-Frame-Options: SAMEORIGIN" }
        }
      }
    }
  }

  return { embeddable: true }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return ""
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read()
      if (done || !value) break
      const remaining = maxBytes - total
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value
      chunks.push(slice)
      total += slice.byteLength
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged)
}

export async function probeWebEmbedUrl(input: {
  url: string
  viewerOrigin?: string
  selfOrigin?: string
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  lookup?: (hostname: string, signal: AbortSignal) => Promise<readonly ResolvedHostAddress[]>
}): Promise<WebEmbedProbeResult> {
  const parsed = validateWebEmbedUrl(input.url)
  const selfOrigin = input.selfOrigin
  const skipDnsLookup = Boolean(input.fetchImpl && !input.lookup)
  const fetchFn = input.fetchImpl ?? fetch
  const timeoutSignal = AbortSignal.timeout(PROBE_TIMEOUT_MS)
  const combinedSignal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal

  let currentUrl = parsed
  let response: Response
  try {
    let hops = 0
    while (true) {
      combinedSignal.throwIfAborted()
      await assertWebEmbedTargetAllowed(currentUrl, { selfOrigin, skipDnsLookup, lookup: input.lookup, signal: combinedSignal })
      response = await fetchFn(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: combinedSignal,
        headers: {
          Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
          "User-Agent": "Mozilla/5.0 (compatible; OpenCorvusPreview/1.0)",
        },
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location")
        if (location) {
          await response.body?.cancel().catch(() => undefined)
          if (hops >= MAX_REDIRECT_HOPS) {
            return {
              url: parsed.toString(),
              finalUrl: currentUrl.toString(),
              embeddable: false,
              blockReason: "unreachable",
              detail: `Too many redirects (exceeded ${MAX_REDIRECT_HOPS} hops)`,
            }
          }
          const nextUrl = validateWebEmbedUrl(new URL(location, currentUrl).toString())
          currentUrl = nextUrl
          hops += 1
          continue
        }
      }
      break
    }
  } catch (error) {
    if (error instanceof WebEmbedProbeInvalidUrlError) throw error
    if (input.signal?.aborted) throw error
    return {
      url: parsed.toString(),
      finalUrl: currentUrl.toString(),
      embeddable: false,
      blockReason: "unreachable",
      detail: error instanceof Error ? error.message : String(error),
    }
  }

  const finalUrl = response.url || currentUrl.toString()
  const contentType = response.headers.get("content-type")?.trim() || undefined
  const policy = evaluateFrameEmbedPolicy({
    headers: response.headers,
    finalUrl,
    viewerOrigin: input.viewerOrigin,
  })

  let metadata: { title?: string; description?: string } = {}
  const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase()
  if (!mediaType || mediaType === "text/html" || mediaType === "application/xhtml+xml") {
    try {
      const snippet = await awaitWithAbort(readBoundedText(response, MAX_HTML_SNIFF_BYTES), combinedSignal)
      metadata = extractHtmlMetadata(snippet)
    } catch {
      input.signal?.throwIfAborted()
      // Preserve header verdict if body streaming fails.
    }
  } else {
    await response.body?.cancel().catch(() => undefined)
  }

  return {
    url: parsed.toString(),
    finalUrl,
    status: response.status,
    ...(contentType ? { contentType } : {}),
    ...metadata,
    embeddable: policy.embeddable,
    ...(policy.blockReason ? { blockReason: policy.blockReason } : {}),
    ...(policy.detail ? { detail: policy.detail } : {}),
  }
}
