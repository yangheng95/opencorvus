import z from "zod"

const MAX_HTML_SNIFF_BYTES = 64 * 1024
const PROBE_TIMEOUT_MS = 6_000
const MAX_TITLE_CHARS = 240
const MAX_DESCRIPTION_CHARS = 360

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
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}): Promise<WebEmbedProbeResult> {
  const parsed = validateWebEmbedUrl(input.url)
  const fetchFn = input.fetchImpl ?? fetch
  const timeoutSignal = AbortSignal.timeout(PROBE_TIMEOUT_MS)
  const combinedSignal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal

  let response: Response
  try {
    response = await fetchFn(parsed.toString(), {
      method: "GET",
      redirect: "follow",
      signal: combinedSignal,
      headers: {
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        "User-Agent": "Mozilla/5.0 (compatible; OpenCorvusPreview/1.0)",
      },
    })
  } catch (error) {
    if (input.signal?.aborted) throw error
    return {
      url: parsed.toString(),
      finalUrl: parsed.toString(),
      embeddable: false,
      blockReason: "unreachable",
      detail: error instanceof Error ? error.message : String(error),
    }
  }

  const finalUrl = response.url || parsed.toString()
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
      const snippet = await readBoundedText(response, MAX_HTML_SNIFF_BYTES)
      metadata = extractHtmlMetadata(snippet)
    } catch {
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
