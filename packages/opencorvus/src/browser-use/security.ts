import { BrowserUseError, type BrowserUseConfig } from "./protocol"

const ALLOWED_SCHEMES = new Set(["http:", "https:", "about:"])

function stripBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname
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

function originMatchesRule(origin: string, hostname: string, rule: string): boolean {
  const trimmed = rule.trim().toLowerCase()
  if (!trimmed) return false
  if (trimmed === "*") return true
  if (trimmed.includes("://")) {
    try {
      return normalizeOrigin(trimmed) === origin
    } catch {
      return trimmed === origin
    }
  }
  const normalizedHost = stripBrackets(hostname.toLowerCase())
  if (trimmed.startsWith("*.")) {
    const suffix = trimmed.slice(2)
    return normalizedHost === suffix || normalizedHost.endsWith(`.${suffix}`)
  }
  return normalizedHost === trimmed
}

export function assertBrowserUrlAllowed(rawUrl: string, config: BrowserUseConfig): { url: string; origin: string } {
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

  const explicitlyAllowed =
    config.allowed_origins.length > 0 &&
    config.allowed_origins.some((rule) => originMatchesRule(origin, hostname, rule))

  if (config.blocked_origins.some((rule) => originMatchesRule(origin, hostname, rule))) {
    throw new BrowserUseError("BROWSER_ORIGIN_BLOCKED", `Navigation to blocked origin ${origin} was refused by policy.`, {
      url: parsed.href,
      origin,
    })
  }

  if (config.allowed_origins.length > 0 && !explicitlyAllowed) {
    throw new BrowserUseError(
      "BROWSER_ORIGIN_BLOCKED",
      `Origin ${origin} is outside browser.allowed_origins policy.`,
      { url: parsed.href, origin, allowed_origins: config.allowed_origins },
    )
  }

  if (!config.allow_private_network && !explicitlyAllowed && isPrivateOrLoopbackHost(hostname)) {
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

export interface SnapshotDiffResult {
  kind: "full" | "diff"
  content: string
  addedLines: number
  removedLines: number
  totalLines: number
}

export function computeAriaSnapshotDiff(
  previous: string | undefined,
  current: string,
  options: { forceFull?: boolean; maxChangeRatio?: number } = {},
): SnapshotDiffResult {
  const currentLines = current.split(/\r?\n/)
  if (options.forceFull || !previous) {
    return {
      kind: "full",
      content: current,
      addedLines: currentLines.length,
      removedLines: 0,
      totalLines: currentLines.length,
    }
  }

  if (previous === current) {
    return {
      kind: "diff",
      content: "(no structural accessibility changes)",
      addedLines: 0,
      removedLines: 0,
      totalLines: currentLines.length,
    }
  }

  const prevLines = previous.split(/\r?\n/)
  const prevCounts = new Map<string, number>()
  for (const line of prevLines) prevCounts.set(line, (prevCounts.get(line) ?? 0) + 1)

  const currCounts = new Map<string, number>()
  for (const line of currentLines) currCounts.set(line, (currCounts.get(line) ?? 0) + 1)

  const removed: string[] = []
  const added: string[] = []
  const seenPrev = new Map<string, number>()
  for (const line of prevLines) {
    const count = (seenPrev.get(line) ?? 0) + 1
    seenPrev.set(line, count)
    if (count > (currCounts.get(line) ?? 0)) removed.push(`- ${line}`)
  }
  const seenCurr = new Map<string, number>()
  for (const line of currentLines) {
    const count = (seenCurr.get(line) ?? 0) + 1
    seenCurr.set(line, count)
    if (count > (prevCounts.get(line) ?? 0)) added.push(`+ ${line}`)
  }

  const maxLines = Math.max(prevLines.length, currentLines.length, 1)
  const changeRatio = Math.max(added.length, removed.length) / maxLines
  const threshold = options.maxChangeRatio ?? 0.6
  if (changeRatio > threshold) {
    return {
      kind: "full",
      content: current,
      addedLines: added.length,
      removedLines: removed.length,
      totalLines: currentLines.length,
    }
  }

  const diffBody = [
    ...(removed.length > 0 ? ["# Removed", ...removed] : []),
    ...(added.length > 0 ? ["# Added / Updated", ...added] : []),
  ].join("\n")

  return {
    kind: "diff",
    content: diffBody,
    addedLines: added.length,
    removedLines: removed.length,
    totalLines: currentLines.length,
  }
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
