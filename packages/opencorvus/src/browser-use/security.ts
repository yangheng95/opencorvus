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

export type OriginPolicy = Pick<BrowserUseConfig, "allowed_origins" | "blocked_origins">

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
  if (policy.blocked_origins.some(originMatchesRule)) return "blocked"
  if (!policy.allowed_origins.length) return "default"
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

  if (!config.allow_private_network && decision !== "allowed" && !trustedLoopback && isPrivateOrLoopbackHost(hostname)) {
    throw new BrowserUseError(
      "BROWSER_SSRF_BLOCKED",
      `Blocked private or loopback host ${hostname}. Enable browser.allow_private_network or explicitly allowlist ${origin}.`,
      { url: parsed.href, origin, hostname },
    )
  }

  return { url: parsed.href, origin }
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
