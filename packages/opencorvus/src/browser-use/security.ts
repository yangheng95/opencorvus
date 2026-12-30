import { browserOriginDecision, type OriginPolicy } from "../browser/network-policy"
export {
  browserOriginDecision,
  isLoopbackHost,
  isPrivateOrLoopbackHost,
  isSelfServerTarget,
  type OriginPolicy,
} from "../browser/network-policy"
import { BrowserUseError, type BrowserUseConfig } from "./protocol"

const ALLOWED_SCHEMES = new Set(["http:", "https:", "about:"])

export function normalizeOrigin(rawUrl: string): string {
  const parsed = new URL(rawUrl)
  if (parsed.protocol === "about:") return parsed.href
  return parsed.origin.toLowerCase()
}

export function assertBrowserUrlAllowed(
  rawUrl: string,
  config: BrowserUseConfig & Pick<OriginPolicy, "self_origin" | "trusted_loopback_origins">,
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

  const decision = browserOriginDecision(parsed, options?.trustedLoopbackOrigins
    ? { ...config, trusted_loopback_origins: [...options.trustedLoopbackOrigins] }
    : config)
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

  if (decision === "private") {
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
