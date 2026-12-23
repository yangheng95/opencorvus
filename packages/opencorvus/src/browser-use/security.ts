import {
  isLoopbackHost as isCanonicalLoopbackHost,
  isPrivateOrLoopbackHost as isCanonicalPrivateOrLoopbackHost,
} from "@/sandbox/network-proxy"
import { BrowserUseError, type BrowserUseConfig } from "./protocol"

const ALLOWED_SCHEMES = new Set(["http:", "https:", "about:"])

export function isLoopbackHost(rawHostname: string): boolean {
  return isCanonicalLoopbackHost(rawHostname)
}

export function isPrivateOrLoopbackHost(rawHostname: string): boolean {
  return isCanonicalPrivateOrLoopbackHost(rawHostname)
}

export function normalizeOrigin(rawUrl: string): string {
  const parsed = new URL(rawUrl)
  if (parsed.protocol === "about:") return parsed.href
  return parsed.origin.toLowerCase()
}

export type OriginPolicy = Pick<BrowserUseConfig, "allowed_origins" | "blocked_origins"> &
  Partial<Pick<BrowserUseConfig, "allow_private_network">>

// Also embedded in the extension to recheck a tab just before physical attachment.
// Keep self-contained (no outer helper calls) because ExtensionBundle embeds `.toString()`.
export function browserOriginDecision(url: URL, policy: OriginPolicy) {
  if (url.href === "about:blank") return "default"
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "")
  const originMatchesRule = (rule: string) => {
    const trimmed = rule.trim().toLowerCase()
    if (!trimmed) return false
    if (trimmed === "*") return true
    if (trimmed.includes("://")) {
      if (!URL.canParse(trimmed)) return false
      const parsedRule = new URL(trimmed)
      const ruleHost = parsedRule.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "")
      return parsedRule.protocol === url.protocol && parsedRule.port === url.port && ruleHost === host
    }
    const ruleHost = trimmed.replace(/^\[|\]$/g, "").replace(/\.+$/, "")
    if (!ruleHost.startsWith("*.")) return host === ruleHost
    return host === ruleHost.slice(2) || host.endsWith(ruleHost.slice(1))
  }
  const isPrivateIpv4 = (a: number, b: number, c: number, d: number) => {
    if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) return false
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 169 && b === 254) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }
  const isPrivateHost = (candidate: string) => {
    if (
      candidate === "localhost" ||
      candidate.endsWith(".localhost") ||
      candidate === "0.0.0.0" ||
      candidate === "::" ||
      candidate === "::1" ||
      /^0*(:0*)+:0*1$/.test(candidate) ||
      /^0*(:0*)+$/.test(candidate)
    ) {
      return true
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(candidate)
    if (ipv4) return isPrivateIpv4(Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4]))
    const mappedDotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(candidate)
    if (mappedDotted) {
      return isPrivateIpv4(
        Number(mappedDotted[1]),
        Number(mappedDotted[2]),
        Number(mappedDotted[3]),
        Number(mappedDotted[4]),
      )
    }
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(candidate)
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1]!, 16)
      const lo = Number.parseInt(mappedHex[2]!, 16)
      return isPrivateIpv4((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff)
    }
    if (/^f[cd][0-9a-f]{2}:/.test(candidate) || /^fe[89ab][0-9a-f]:/.test(candidate)) return true
    return false
  }
  if (policy.blocked_origins.some(originMatchesRule)) return "blocked"
  if (!policy.allowed_origins.length) {
    if (policy.allow_private_network === false && isPrivateHost(host)) return "private"
    return "default"
  }
  return policy.allowed_origins.some(originMatchesRule) ? "allowed" : "outside"
}

export function assertBrowserUrlAllowed(
  rawUrl: string,
  config: BrowserUseConfig,
  options?: { trustedLoopbackOrigins?: ReadonlySet<string> },
): { url: string; origin: string } {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new BrowserUseError("BROWSER_ORIGIN_BLOCKED", `Invalid browser URL: ${rawUrl}`, { url: rawUrl })
  }
  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    throw new BrowserUseError(
      "BROWSER_SSRF_BLOCKED",
      `Blocked disallowed URL scheme ${JSON.stringify(parsed.protocol)}. Only http:, https:, and about: are permitted.`,
      { url: rawUrl, protocol: parsed.protocol },
    )
  }
  if (parsed.protocol === "about:") {
    if (parsed.href !== "about:blank") {
      throw new BrowserUseError("BROWSER_ORIGIN_BLOCKED", `Only about:blank is permitted under the about: scheme.`, {
        url: rawUrl,
      })
    }
    return { url: parsed.href, origin: "about:blank" }
  }

  const origin = parsed.origin.toLowerCase()
  const hostname = parsed.hostname.toLowerCase()

  const decision = browserOriginDecision(parsed, config)
  if (decision === "blocked") {
    throw new BrowserUseError("BROWSER_ORIGIN_BLOCKED", `Navigation to blocked origin ${origin} was refused by policy.`, {
      url: parsed.href,
      origin,
    })
  }

  if (decision === "outside") {
    throw new BrowserUseError(
      "BROWSER_ORIGIN_BLOCKED",
      `Origin ${origin} is outside browser.allowed_origins policy.`,
      { url: parsed.href, origin, allowed_origins: config.allowed_origins },
    )
  }

  const trustedLoopback = options?.trustedLoopbackOrigins?.has(origin) === true && isLoopbackHost(hostname)

  if (
    (decision === "private" || (!config.allow_private_network && decision !== "allowed" && isPrivateOrLoopbackHost(hostname))) &&
    !trustedLoopback
  ) {
    throw new BrowserUseError(
      "BROWSER_SSRF_BLOCKED",
      `Blocked private or loopback host ${hostname}. Enable browser.allow_private_network or explicitly allowlist ${origin}.`,
      { url: parsed.href, origin, hostname },
    )
  }

  return { url: parsed.href, origin }
}

export function assertBrowserWebSocketAllowed(
  rawUrl: string,
  config: BrowserUseConfig,
  options?: { trustedLoopbackOrigins?: ReadonlySet<string> },
): { url: string; origin: string } {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new BrowserUseError("BROWSER_ORIGIN_BLOCKED", `Invalid browser WebSocket URL: ${rawUrl}`, { url: rawUrl })
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new BrowserUseError(
      "BROWSER_SSRF_BLOCKED",
      `Blocked disallowed WebSocket scheme ${JSON.stringify(parsed.protocol)}. Only ws: and wss: are permitted.`,
      { url: rawUrl, protocol: parsed.protocol },
    )
  }
  const normalized = new URL(parsed.href)
  normalized.protocol = parsed.protocol === "wss:" ? "https:" : "http:"
  assertBrowserUrlAllowed(normalized.href, config, options)
  return { url: parsed.href, origin: parsed.origin.toLowerCase() }
}

const INTERACTIVE_ROLE_PATTERN =
  /^\s*-\s+(?:button|link|textbox|searchbox|combobox|listbox|option|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|slider|spinbutton|treeitem|gridcell|heading|dialog|alertdialog|navigation|form)\b/i

export function filterInteractiveAriaSnapshot(snapshot: string): string {
  const lines = snapshot.split(/\r?\n/)
  const keep = new Set<number>()
  const indentOf = (line: string) => line.length - line.trimStart().length

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!line.trim()) continue
    if (line.includes("[ref=") && INTERACTIVE_ROLE_PATTERN.test(line)) {
      keep.add(i)
      // Preserve ancestor chain for structural orientation
      let currentIndent = indentOf(line)
      for (let j = i - 1; j >= 0 && currentIndent > 0; j--) {
        const candidate = lines[j]!
        if (!candidate.trim()) continue
        const candidateIndent = indentOf(candidate)
        if (candidateIndent < currentIndent) {
          keep.add(j)
          currentIndent = candidateIndent
        }
      }
    }
  }

  if (keep.size === 0) return snapshot
  return lines.filter((_, index) => keep.has(index)).join("\n")
}

export function wrapUntrustedWebContent(input: {
  origin: string
  url: string
  kind: string
  body: string
}): string {
  const safeOrigin = input.origin.replace(/["<>]/g, "")
  const safeUrl = input.url.replace(/["<>]/g, "")
  const safeKind = input.kind.replace(/["<>]/g, "")
  const safeBody = input.body.replace(/<(\/?untrusted_web_data\b)/gi, "&lt;$1")
  return [
    `<untrusted_web_data origin="${safeOrigin}" url="${safeUrl}" kind="${safeKind}">`,
    safeBody,
    "</untrusted_web_data>",
  ].join("\n")
}
