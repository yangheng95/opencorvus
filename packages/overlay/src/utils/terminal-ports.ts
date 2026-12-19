import stripAnsi from "strip-ansi"
import { findTerminalUrlsInLine } from "./terminal-links"

export interface DetectedLocalServer {
  url: string
  host: string
  port: number
  protocol: "http" | "https"
}

export function localServerKey({ protocol, host, port }: DetectedLocalServer) {
  return `${protocol}://${host}:${port}`
}

const localHost = /^(?:(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])$/i

export function normalizeDetectedLocalUrl(rawUrl: string): DetectedLocalServer | null {
  const raw = rawUrl.trim()
  const match = /^(https?):\/\/(\[[^\]]+\]|[^:/?#\\]+)(?::(\d+))?(?=[/?#]|$)/i.exec(raw)
  if (!match || !localHost.test(match[2])) return null
  const protocol = match[1].toLowerCase() === "https" ? "https" : "http"
  const name = match[2].toLowerCase()
  if (!match[3] && name !== "localhost") return null
  const port = match[3] ? Number(match[3]) : protocol === "https" ? 443 : 80
  if (port < 1 || port > 65535) return null
  const host = name === "0.0.0.0" || name === "[::]" ? "localhost" : name
  const parsed = new URL(raw)
  parsed.hostname = host
  const url = parsed.href === parsed.origin + "/" ? parsed.origin : parsed.href
  return { url, host, port, protocol }
}

const listening = /\b(?:listening|started|running)\s+(?:(?:on|at)\s+)?(?:port\s+|(\[[^\]\s]+\]|[\w.-]+)?:)(\d+)(?=$|[\s,;.)/])/gi
const bareAddress = /^[ \t]*(?:local:[ \t]+)?((?:\[[^\]\s]+\]|[\w.-]+):\d+(?:\/\S*)?)[ \t]*$/gim

export function extractLocalServersFromText(rawText: string): DetectedLocalServer[] {
  const text = stripAnsi(rawText)
  const candidates = findTerminalUrlsInLine(text).map(link => ({ index: link.startIndex, url: link.url }))
  for (const match of text.matchAll(bareAddress)) {
    candidates.push({ index: match.index, url: `http://${match[1]}` })
  }
  for (const match of text.matchAll(listening)) {
    if (match[1] && !localHost.test(match[1])) continue
    candidates.push({ index: match.index, url: `http://localhost:${match[2]}` })
  }
  const servers = new Map<string, DetectedLocalServer>()
  for (const candidate of candidates.sort((a, b) => a.index - b.index)) {
    const server = normalizeDetectedLocalUrl(candidate.url)
    if (server) servers.set(localServerKey(server), server)
  }
  return [...servers.values()]
}

export function createTerminalLineScanner(onLine: (line: string) => void) {
  let partial = ""
  return {
    push(chunk: string) {
      let start = 0
      for (const match of chunk.matchAll(/[\r\n]+/g)) {
        const line = partial + chunk.slice(start, match.index)
        if (line) onLine(line)
        partial = ""
        start = match.index + match[0].length
      }
      partial = (partial + chunk.slice(start)).slice(-4096)
    },
  }
}
