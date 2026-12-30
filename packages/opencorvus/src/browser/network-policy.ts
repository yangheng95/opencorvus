export type OriginPolicy = {
  allowed_origins: string[]
  blocked_origins: string[]
  allow_private_network?: boolean
  trusted_loopback_origins?: string[]
  self_origin?: string
}

// The extension and Node sidecars embed this closure verbatim. Keep it free
// of module variables, runtime imports and host-specific network APIs.
export function createBrowserNetworkPolicy() {
  function normalizeHostname(raw: string): string {
    const trimmed = raw.trim().toLowerCase()
    const unbracketed = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed
    const host = unbracketed.replace(/\.+$/, "")
    // Match URL's canonical numeric notation even for raw host rules and DNS answers.
    if (/^(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+)){0,3}$/.test(host) && URL.canParse("http://" + host))
      return new URL("http://" + host).hostname
    return host
  }

  function parseIpv4Octets(host: string): [number, number, number, number] | undefined {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
    if (!match) return undefined
    const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])]
    if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return undefined
    return octets as [number, number, number, number]
  }

  function isIpv4Loopback(octets: readonly [number, number, number, number]): boolean {
    return octets[0] === 127
  }

  function isIpv4PrivateOrLoopback(octets: readonly [number, number, number, number]): boolean {
    const [a, b] = octets
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }

  function parseIpv6Groups(rawHost: string): number[] | undefined {
    const withoutZone = rawHost.split("%", 1)[0] ?? ""
    if (!withoutZone.includes(":")) return undefined
    let working = withoutZone
    let embeddedIpv4Groups: [number, number] | undefined
    if (working.includes(".")) {
      const lastColon = working.lastIndexOf(":")
      if (lastColon === -1) return undefined
      const octets = parseIpv4Octets(working.slice(lastColon + 1))
      if (!octets) return undefined
      embeddedIpv4Groups = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]]
      working = working.slice(0, lastColon)
      if (working.endsWith(":")) {
        // Preserve `::` compression when the embedded IPv4 follows `::`, e.g. `::127.0.0.1`
        working = working.endsWith("::") ? working : `${working}:`
      }
    }

    const targetCount = embeddedIpv4Groups ? 6 : 8
    const doubleColonParts = working.split("::")
    if (doubleColonParts.length > 2) return undefined

    const parseSegmentList = (part: string): number[] | undefined => {
      if (!part) return []
      const segments = part.split(":")
      const parsed: number[] = []
      for (const seg of segments) {
        if (!/^[0-9a-f]{1,4}$/.test(seg)) return undefined
        parsed.push(Number.parseInt(seg, 16))
      }
      return parsed
    }

    let groups: number[]
    if (doubleColonParts.length === 2) {
      const left = parseSegmentList(doubleColonParts[0]!)
      const right = parseSegmentList(doubleColonParts[1]!)
      if (!left || !right) return undefined
      const missing = targetCount - (left.length + right.length)
      if (missing < 1) return undefined
      groups = [...left, ...Array<number>(missing).fill(0), ...right]
    } else {
      const parsed = parseSegmentList(doubleColonParts[0]!)
      if (!parsed || parsed.length !== targetCount) return undefined
      groups = parsed
    }

    if (embeddedIpv4Groups) groups.push(embeddedIpv4Groups[0], embeddedIpv4Groups[1])
    return groups.length === 8 ? groups : undefined
  }

  function extractEmbeddedIpv4FromIpv6(groups: readonly number[]): [number, number, number, number] | undefined {
    const toOctets = (hi: number, lo: number): [number, number, number, number] => [
      (hi >> 8) & 0xff,
      hi & 0xff,
      (lo >> 8) & 0xff,
      lo & 0xff,
    ]
    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
      return toOctets(groups[6]!, groups[7]!)
    }
    // IPv4-translated SIIT (::ffff:0:0:0/96, RFC 2765)
    if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0xffff && groups[5] === 0) {
      return toOctets(groups[6]!, groups[7]!)
    }
    // NAT64 well-known prefix (64:ff9b::/96, RFC 6052)
    if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
      return toOctets(groups[6]!, groups[7]!)
    }
    // Deprecated IPv4-compatible IPv6 (::/96, excluding :: and ::1)
    if (
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0 &&
      (groups[6]! !== 0 || groups[7]! > 1)
    ) {
      return toOctets(groups[6]!, groups[7]!)
    }
    return undefined
  }

  function isLoopbackHost(hostname: string): boolean {
    const host = normalizeHostname(hostname)
    if (!host) return false
    if (host === "localhost" || host.endsWith(".localhost")) return true
    const ipv4 = parseIpv4Octets(host)
    if (ipv4) return isIpv4Loopback(ipv4)
    if (host.includes(":")) {
      const groups = parseIpv6Groups(host)
      if (!groups) return false
      if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true
      const embeddedIpv4 = extractEmbeddedIpv4FromIpv6(groups)
      if (embeddedIpv4) return isIpv4Loopback(embeddedIpv4)
    }
    return false
  }

  function isPrivateOrLoopbackHost(hostname: string): boolean {
    const host = normalizeHostname(hostname)
    if (!host) return true
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
        host === "metadata.goog" || host.endsWith(".internal") || host.endsWith(".lan") || host.endsWith(".home.arpa")) return true
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) {
      const octets = parseIpv4Octets(host)
      return !octets || isIpv4PrivateOrLoopback(octets)
    }
    if (host.includes(":")) {
      const groups = parseIpv6Groups(host)
      if (!groups) return true
      const isUnspecified = groups.every((g) => g === 0)
      const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1
      if (isUnspecified || isLoopback) return true
      const embeddedIpv4 = extractEmbeddedIpv4FromIpv6(groups)
      if (embeddedIpv4) return isIpv4PrivateOrLoopback(embeddedIpv4)
      const first = groups[0]!
      // IPv6 link-local fe80::/10 (fe80..febf) and unique-local fc00::/7 (fc00..fdff)
      if ((first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00) {
        return true
      }
    }
    return false
  }

  function effectivePort(url: URL): string {
    if (url.port) return url.port
    return url.protocol === "https:" ? "443" : "80"
  }

  function isWildcardBindHost(hostname: string): boolean {
    const host = normalizeHostname(hostname)
    if (host === "0.0.0.0") return true
    if (host.includes(":")) {
      const groups = parseIpv6Groups(host)
      return Boolean(groups && groups.every((g) => g === 0))
    }
    return false
  }

  function isSelfServerTarget(target: URL, selfOrigin?: string): boolean {
    if (!selfOrigin || !URL.canParse(selfOrigin)) return false
    const selfUrl = new URL(selfOrigin)
    if (target.origin.toLowerCase() === selfUrl.origin.toLowerCase()) return true
    if (target.protocol !== selfUrl.protocol || effectivePort(target) !== effectivePort(selfUrl)) return false
    const targetLoopback = isLoopbackHost(target.hostname) || isWildcardBindHost(target.hostname)
    const selfLoopback = isLoopbackHost(selfUrl.hostname) || isWildcardBindHost(selfUrl.hostname)
    return targetLoopback && selfLoopback
  }

  function browserOriginDecision(url: URL, policy: OriginPolicy) {
    if (url.href === "about:blank") return "default"
    if (url.protocol !== "http:" && url.protocol !== "https:") return "blocked"
    if (isSelfServerTarget(url, policy.self_origin)) return "blocked"
    const host = normalizeHostname(url.hostname)
    const originMatchesRule = (rule: string) => {
      const trimmed = rule.trim().toLowerCase()
      if (!trimmed) return false
      if (trimmed === "*") return true
      if (trimmed.includes("://")) {
        if (!URL.canParse(trimmed)) return false
        const parsedRule = new URL(trimmed)
        const ruleHost = normalizeHostname(parsedRule.hostname)
        return parsedRule.protocol === url.protocol && parsedRule.port === url.port && ruleHost === host
      }
      const ruleHost = normalizeHostname(trimmed)
      if (!ruleHost.startsWith("*.")) return host === ruleHost
      return host === ruleHost.slice(2) || host.endsWith(ruleHost.slice(1))
    }
    if (policy.blocked_origins.some(originMatchesRule)) return "blocked"
    if (!policy.allowed_origins.length) {
      if (policy.allow_private_network === false && isPrivateOrLoopbackHost(host)) {
        if (isLoopbackHost(host) && policy.trusted_loopback_origins?.includes(url.origin.toLowerCase())) return "allowed"
        return "private"
      }
      return "default"
    }
    return policy.allowed_origins.some(originMatchesRule) ? "allowed" : "outside"
  }

  function extensionTabAllowed(raw: string, serverUrl: string) {
    if (raw === "about:blank") return true
    if (!URL.canParse(raw)) return false
    const url = new URL(raw)
    if (url.protocol !== "http:" && url.protocol !== "https:") return false
    const local = isLoopbackHost(url.hostname)
    return !(local && url.port === new URL(serverUrl).port && /^\/ui(?:\/|$)/.test(url.pathname))
  }

  function isPublicWebpageUrl(raw: string): boolean {
    if (!URL.canParse(raw)) return false
    const url = new URL(raw)
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password &&
      !isPrivateOrLoopbackHost(url.hostname)
  }

  return {
    isPublicWebpageUrl,
    normalizeHostname,
    isLoopbackHost,
    isPrivateOrLoopbackHost,
    isSelfServerTarget,
    browserOriginDecision,
    extensionTabAllowed,
  }
}

export const {
  isPublicWebpageUrl,
  normalizeHostname,
  isLoopbackHost,
  isPrivateOrLoopbackHost,
  isSelfServerTarget,
  browserOriginDecision,
  extensionTabAllowed,
} = createBrowserNetworkPolicy()
