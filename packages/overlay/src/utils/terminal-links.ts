import { isAbsoluteServerPath, normalizeProjectFilePath } from "./server-path"
import { relativePathFrom } from "./tool"

export type TerminalDetectedLink =
  | {
      kind: "url"
      startIndex: number
      endIndex: number
      text: string
      url: string
    }
  | {
      kind: "file"
      startIndex: number
      endIndex: number
      text: string
      rawPath: string
      line?: number
      column?: number
    }

const URL_PATTERN = /https?:\/\/[^\s<>"'`\u0000-\u001f]+/g

// Matches common compiler, test-runner, and stack-trace file references:
// - `packages/overlay/src/main.tsx:420:12`
// - `./README.md:10`
// - `src\app.ts(42,8)`
// - `D:\repo\src\index.ts:15`
// - `/workspace/src/index.ts:15:3`
const FILE_LINK_PATTERN =
  /(?:[A-Za-z]:[\\/]|\/|\.\.?[\\/])?(?:[A-Za-z0-9_.@-]+[\\/])+[A-Za-z0-9_.@-]+\.[A-Za-z0-9]{1,12}(?::(\d+)(?::(\d+))?|\((\d+)(?:,(\d+))?\))?|\b[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,10}(?::(\d+)(?::(\d+))?|\((\d+)(?:,(\d+))?\))/g

function trimBalancedUrlTail(raw: string): string {
  let end = raw.length
  while (end > 0) {
    const ch = raw[end - 1]!
    if (ch === "." || ch === "," || ch === ";" || ch === ":" || ch === "!" || ch === "?" || ch === "'" || ch === '"') {
      end -= 1
      continue
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      const open = ch === ")" ? "(" : ch === "]" ? "[" : "{"
      const slice = raw.slice(0, end)
      let opens = 0
      let closes = 0
      for (const c of slice) {
        if (c === open) opens += 1
        else if (c === ch) closes += 1
      }
      if (closes > opens) {
        end -= 1
        continue
      }
    }
    break
  }
  return raw.slice(0, end)
}

function parseOptionalInt(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

function overlaps(ranges: readonly { startIndex: number; endIndex: number }[], start: number, end: number): boolean {
  return ranges.some((range) => start < range.endIndex && end > range.startIndex)
}

function stripLocationSuffix(fullText: string): string {
  return fullText.replace(/(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\))$/, "")
}

export function findTerminalLinksInLine(lineText: string): TerminalDetectedLink[] {
  if (!lineText) return []
  const links: TerminalDetectedLink[] = []

  URL_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = URL_PATTERN.exec(lineText)) !== null) {
    const cleaned = trimBalancedUrlTail(match[0])
    if (cleaned.length < "http://a".length) continue
    try {
      const parsed = new URL(cleaned)
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue
    } catch {
      continue
    }
    links.push({
      kind: "url",
      startIndex: match.index,
      endIndex: match.index + cleaned.length,
      text: cleaned,
      url: cleaned,
    })
  }

  FILE_LINK_PATTERN.lastIndex = 0
  while ((match = FILE_LINK_PATTERN.exec(lineText)) !== null) {
    const fullText = match[0]
    const startIndex = match.index
    const endIndex = startIndex + fullText.length
    if (overlaps(links, startIndex, endIndex)) continue
    // Ignore version numbers like `1.2.3:4` or IP:port like `127.0.0.1:8080`
    const rawPath = stripLocationSuffix(fullText)
    if (/^\d+(?:\.\d+)+$/.test(rawPath)) continue
    // Require a valid extension or directory separator (avoid matching bare `foo.bar` unless it has line/col or path sep)
    const hasSlash = rawPath.includes("/") || rawPath.includes("\\")
    const line = parseOptionalInt(match[1] ?? match[3] ?? match[5] ?? match[7])
    const column = parseOptionalInt(match[2] ?? match[4] ?? match[6] ?? match[8])
    if (!hasSlash && line === undefined) continue
    // Avoid matching domain-like tokens inside emails or host:port like `localhost.local:3000`
    if (!hasSlash && /\.(?:com|org|net|io|dev|app|local|localhost)$/i.test(rawPath)) continue

    links.push({
      kind: "file",
      startIndex,
      endIndex,
      text: fullText,
      rawPath,
      ...(line !== undefined ? { line } : {}),
      ...(column !== undefined ? { column } : {}),
    })
  }

  return links.sort((left, right) => left.startIndex - right.startIndex)
}

export function resolveTerminalFileLink(rawPath: string, projectDirectory: string): string | null {
  const dir = projectDirectory.trim()
  const trimmed = rawPath.trim()
  if (!dir || !trimmed) return null

  if (isAbsoluteServerPath(trimmed)) {
    const relative = relativePathFrom(dir, trimmed)
    if (!relative) return null
    const normalized = normalizeProjectFilePath(relative, dir)
    if (!normalized || normalized.startsWith("..")) return null
    return normalized
  }

  const stripped = trimmed.replace(/^\.[\\/]/, "")
  const normalized = normalizeProjectFilePath(stripped, dir)
  if (!normalized || normalized.startsWith("..")) return null
  return normalized
}
