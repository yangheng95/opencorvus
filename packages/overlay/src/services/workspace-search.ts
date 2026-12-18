import { apiJson, captureApiAuthority, type ApiAuthority } from "./api"

export interface RawWorkspaceSearchSubmatch {
  match: { text: string }
  start: number
  end: number
}

export interface RawWorkspaceSearchMatch {
  path: { text: string }
  lines: { text: string }
  line_number: number
  absolute_offset: number
  submatches: RawWorkspaceSearchSubmatch[]
}

export interface WorkspaceSearchSubmatch {
  startByte: number
  endByte: number
  text: string
}

export interface WorkspaceSearchMatch {
  path: string
  lineNumber: number
  lineText: string
  submatches: WorkspaceSearchSubmatch[]
  firstColumn: number
}

export interface WorkspaceSearchFileGroup {
  path: string
  fileName: string
  directory: string
  matches: WorkspaceSearchMatch[]
}

export interface WorkspaceSearchResult {
  groups: WorkspaceSearchFileGroup[]
  totalMatches: number
  fileCount: number
  truncated: boolean
}

export interface WorkspaceSearchOptions {
  pattern: string
  caseSensitive: boolean
  regex: boolean
  wholeWord?: boolean
  glob?: string
  limit?: number
}

export interface HighlightSegment {
  text: string
  matched: boolean
}

const DEFAULT_WORKSPACE_SEARCH_LIMIT = 200
const utf8Encoder = new TextEncoder()

function splitRelativePath(rawPath: string): { fileName: string; directory: string } {
  const normalized = rawPath.replace(/\\/g, "/")
  const slashIndex = normalized.lastIndexOf("/")
  if (slashIndex < 0) return { fileName: normalized, directory: "" }
  return {
    fileName: normalized.slice(slashIndex + 1) || normalized,
    directory: normalized.slice(0, slashIndex),
  }
}

/**
 * Convert UTF-8 byte offsets returned by Ripgrep into UTF-16 code unit indices
 * on a JavaScript string so multibyte Unicode (CJK, emoji) highlights align accurately.
 */
export function utf8ByteOffsetToCodeUnitIndex(text: string, targetByteOffset: number): number {
  if (targetByteOffset <= 0 || text.length === 0) return 0
  let bytes = 0
  let index = 0
  while (index < text.length) {
    if (bytes >= targetByteOffset) return index
    const codePoint = text.codePointAt(index)!
    const step = codePoint > 0xffff ? 2 : 1
    const charBytes =
      codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (bytes + charBytes > targetByteOffset) return index
    bytes += charBytes
    index += step
  }
  return text.length
}

export function highlightLineSegments(
  lineText: string,
  submatches: readonly WorkspaceSearchSubmatch[],
): HighlightSegment[] {
  const cleanLine = lineText.replace(/\r?\n$/, "")
  if (!cleanLine || submatches.length === 0) {
    return cleanLine ? [{ text: cleanLine, matched: false }] : []
  }

  const maxBytes = utf8Encoder.encode(cleanLine).length
  const ranges = submatches
    .map((item) => {
      const startByte = Math.max(0, Math.min(maxBytes, item.startByte))
      const endByte = Math.max(startByte, Math.min(maxBytes, item.endByte))
      return {
        start: utf8ByteOffsetToCodeUnitIndex(cleanLine, startByte),
        end: utf8ByteOffsetToCodeUnitIndex(cleanLine, endByte),
      }
    })
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start || left.end - right.end)

  if (ranges.length === 0) {
    return [{ text: cleanLine, matched: false }]
  }

  const segments: HighlightSegment[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start < cursor) continue
    if (range.start > cursor) {
      segments.push({ text: cleanLine.slice(cursor, range.start), matched: false })
    }
    segments.push({ text: cleanLine.slice(range.start, range.end), matched: true })
    cursor = range.end
  }
  if (cursor < cleanLine.length) {
    segments.push({ text: cleanLine.slice(cursor), matched: false })
  }
  return segments
}

export function groupWorkspaceSearchMatches(
  rawMatches: readonly RawWorkspaceSearchMatch[],
  limit = DEFAULT_WORKSPACE_SEARCH_LIMIT,
): WorkspaceSearchResult {
  const truncated = rawMatches.length > limit
  const bounded = truncated ? rawMatches.slice(0, limit) : rawMatches
  const byPath = new Map<string, WorkspaceSearchFileGroup>()

  for (const raw of bounded) {
    const filePath = raw.path.text.replace(/\\/g, "/")
    const lineText = raw.lines.text.replace(/\r?\n$/, "")
    const submatches: WorkspaceSearchSubmatch[] = raw.submatches.map((sub) => ({
      startByte: sub.start,
      endByte: sub.end,
      text: sub.match.text,
    }))
    const firstSub = submatches[0]
    const firstColumn = firstSub ? utf8ByteOffsetToCodeUnitIndex(lineText, firstSub.startByte) + 1 : 1
    const match: WorkspaceSearchMatch = {
      path: filePath,
      lineNumber: raw.line_number,
      lineText,
      submatches,
      firstColumn,
    }
    const existing = byPath.get(filePath)
    if (existing) {
      existing.matches.push(match)
    } else {
      const { fileName, directory } = splitRelativePath(filePath)
      byPath.set(filePath, {
        path: filePath,
        fileName,
        directory,
        matches: [match],
      })
    }
  }

  const groups = Array.from(byPath.values())
  return {
    groups,
    totalMatches: bounded.length,
    fileCount: groups.length,
    truncated,
  }
}

export async function searchWorkspaceText(
  options: WorkspaceSearchOptions,
  scope: { directory: string; authority?: ApiAuthority; signal?: AbortSignal },
): Promise<WorkspaceSearchResult> {
  const pattern = options.pattern
  const directory = scope.directory.trim()
  if (!pattern || !directory) {
    return { groups: [], totalMatches: 0, fileCount: 0, truncated: false }
  }
  const limit = Math.max(1, Math.min(499, options.limit ?? DEFAULT_WORKSPACE_SEARCH_LIMIT))
  const params = new URLSearchParams({
    pattern,
    directory,
    limit: String(limit + 1),
    caseSensitive: options.caseSensitive ? "true" : "false",
    fixedStrings: options.regex ? "false" : "true",
    ...(options.wholeWord ? { wholeWord: "true" } : {}),
  })
  const glob = options.glob?.trim()
  if (glob) params.set("glob", glob)
  const authority = scope.authority ?? captureApiAuthority()
  const raw = (await apiJson(`find?${params.toString()}`, {
    authority,
    signal: scope.signal,
  })) as RawWorkspaceSearchMatch[]
  return groupWorkspaceSearchMatches(raw, limit)
}
