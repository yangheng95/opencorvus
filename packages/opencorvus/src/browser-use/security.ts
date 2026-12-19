import { BrowserUseError, type BrowserUseConfig } from "./protocol"

const ALLOWED_SCHEMES = new Set(["http:", "https:", "about:"])

function stripBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname
}

export function isLoopbackHost(rawHostname: string): boolean {
  const host = stripBrackets(rawHostname.trim().toLowerCase())
  if (!host) return false
  if (host === "localhost" || host.endsWith(".localhost")) return true
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!ipv4) return false
  const octets = ipv4.slice(1).map((segment) => Number(segment))
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false
  return octets[0] === 127
}

export function isPrivateOrLoopbackHost(rawHostname: string): boolean {
  const host = stripBrackets(rawHostname.trim().toLowerCase())
  if (!host) return true
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true
  if (host === "::1" || host === "0:0:0:0:0:0:0:1" || host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    return true
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!ipv4) return false
  const octets = ipv4.slice(1).map((segment) => Number(segment))
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return true
  const [a, b] = octets as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

export function normalizeOrigin(rawUrl: string): string {
  const parsed = new URL(rawUrl)
  if (parsed.protocol === "about:") return parsed.href
  return parsed.origin.toLowerCase()
}

export type OriginPolicy = Pick<BrowserUseConfig, "allowed_origins" | "blocked_origins">

// Also embedded in the extension to recheck a tab just before physical attachment.
export function browserOriginDecision(url: URL, policy: OriginPolicy) {
  if (url.href === "about:blank") return "default"
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "")
  const originMatchesRule = (rule: string) => {
    const trimmed = rule.trim().toLowerCase()
    if (!trimmed) return false
    if (trimmed === "*") return true
    if (trimmed.includes("://")) return URL.canParse(trimmed) && new URL(trimmed).origin === url.origin
    if (!trimmed.startsWith("*.")) return host === trimmed
    return host === trimmed.slice(2) || host.endsWith(trimmed.slice(1))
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
  return [
    `<untrusted_web_data origin="${safeOrigin}" url="${safeUrl}" kind="${input.kind}">`,
    input.body,
    "</untrusted_web_data>",
  ].join("\n")
}
