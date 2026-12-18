import { createSignal } from "solid-js"
import { ApiError, apiJson, captureApiAuthority, type ApiAuthority } from "./api"
import { projectScopedPath } from "./project-directory"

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
  includeGlob?: string
  excludeGlob?: string
  limit?: number
}

export interface HighlightSegment {
  text: string
  matched: boolean
  replacement?: string
}

export interface WorkspaceSearchExternalRequest {
  id: number
  directory: string
  includeGlob?: string
  excludeGlob?: string
  query?: string
}

const DEFAULT_WORKSPACE_SEARCH_LIMIT = 200
const utf8Encoder = new TextEncoder()

let nextSearchRequestID = 0
const [workspaceSearchRequest, setWorkspaceSearchRequest] = createSignal<WorkspaceSearchExternalRequest | undefined>()

export { workspaceSearchRequest }

export function requestWorkspaceSearch(input: {
  directory: string
  includeGlob?: string
  excludeGlob?: string
  query?: string
}): void {
  const directory = input.directory.trim()
  if (!directory) return
  setWorkspaceSearchRequest({
    id: ++nextSearchRequestID,
    directory,
    ...(input.includeGlob !== undefined ? { includeGlob: input.includeGlob } : {}),
    ...(input.excludeGlob !== undefined ? { excludeGlob: input.excludeGlob } : {}),
    ...(input.query !== undefined ? { query: input.query } : {}),
  })
}

export function consumeWorkspaceSearchRequest(request: WorkspaceSearchExternalRequest): void {
  setWorkspaceSearchRequest((current) => (current?.id === request.id ? undefined : current))
}

function splitRelativePath(rawPath: string): { fileName: string; directory: string } {
  const normalized = rawPath.replace(/\\/g, "/")
  const slashIndex = normalized.lastIndexOf("/")
  if (slashIndex < 0) return { fileName: normalized, directory: "" }
  return {
    fileName: normalized.slice(slashIndex + 1) || normalized,
    directory: normalized.slice(0, slashIndex),
  }
}

export function splitBraceAwareGlobs(raw: string | undefined): string[] {
  if (!raw) return []
  const parts: string[] = []
  let current = ""
  let braceDepth = 0
  for (const ch of raw) {
    if (ch === "{") {
      braceDepth += 1
      current += ch
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1)
      current += ch
    } else if (ch === "," && braceDepth === 0) {
      const trimmed = current.trim()
      if (trimmed) parts.push(trimmed)
      current = ""
    } else {
      current += ch
    }
  }
  const tail = current.trim()
  if (tail) parts.push(tail)
  return parts
}

export function buildWorkspaceSearchGlobParam(includeGlob?: string, excludeGlob?: string): string {
  const includes = splitBraceAwareGlobs(includeGlob)
  const excludes = splitBraceAwareGlobs(excludeGlob).map((item) => (item.startsWith("!") ? item : `!${item}`))
  return [...includes, ...excludes].join(",")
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function compileWorkspaceSearchRegex(input: {
  pattern: string
  caseSensitive: boolean
  regex: boolean
  wholeWord?: boolean
}): RegExp {
  const body = input.regex ? input.pattern : escapeRegExp(input.pattern)
  const source = input.wholeWord ? `\\b(?:${body})\\b` : body
  const flags = input.caseSensitive ? "gm" : "gim"
  return new RegExp(source, flags)
}

export function applyPreserveCase(matched: string, replacement: string): string {
  if (!matched || !replacement) return replacement
  const letters = matched.replace(/[^A-Za-z]/g, "")
  if (!letters) return replacement
  if (letters === letters.toUpperCase() && letters !== letters.toLowerCase()) {
    return replacement.toUpperCase()
  }
  if (letters === letters.toLowerCase() && letters !== letters.toUpperCase()) {
    return replacement.toLowerCase()
  }
  const firstLetter = letters[0]!
  const restLetters = letters.slice(1)
  if (
    firstLetter === firstLetter.toUpperCase() &&
    firstLetter !== firstLetter.toLowerCase() &&
    restLetters === restLetters.toLowerCase()
  ) {
    return replacement.replace(/[A-Za-z]/, (ch) => ch.toUpperCase()).replace(/(?<=[A-Za-z]).*/s, (tail) => tail.toLowerCase())
  }
  return replacement
}

function resolveMatchReplacement(
  matchedText: string,
  replacement: string,
  matcher: RegExp | null,
  preserveCase = false,
): string {
  const base = matcher
    ? matchedText.replace(new RegExp(matcher.source, matcher.flags.replace(/g/g, "")), replacement)
    : replacement
  return preserveCase ? applyPreserveCase(matchedText, base) : base
}

export function highlightLineSegments(
  lineText: string,
  submatches: readonly WorkspaceSearchSubmatch[],
  previewReplacement?: {
    replacement: string
    regex: boolean
    pattern: string
    caseSensitive: boolean
    wholeWord?: boolean
    preserveCase?: boolean
  },
): HighlightSegment[] {
  const cleanLine = lineText.replace(/\r?\n$/, "")
  if (!cleanLine || submatches.length === 0) {
    return cleanLine ? [{ text: cleanLine, matched: false }] : []
  }

  let matcher: RegExp | null = null
  if (previewReplacement?.regex && previewReplacement.pattern) {
    try {
      matcher = compileWorkspaceSearchRegex({
        pattern: previewReplacement.pattern,
        caseSensitive: previewReplacement.caseSensitive,
        regex: true,
        wholeWord: previewReplacement.wholeWord,
      })
    } catch {
      matcher = null
    }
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
    const matchedText = cleanLine.slice(range.start, range.end)
    segments.push({
      text: matchedText,
      matched: true,
      ...(previewReplacement
        ? {
            replacement: resolveMatchReplacement(
              matchedText,
              previewReplacement.replacement,
              matcher,
              Boolean(previewReplacement.preserveCase),
            ),
          }
        : {}),
    })
    cursor = range.end
  }
  if (cursor < cleanLine.length) {
    segments.push({ text: cleanLine.slice(cursor), matched: false })
  }
  return segments
}

export function computeWorkspaceTextReplacement(input: {
  content: string
  pattern: string
  replacement: string
  caseSensitive: boolean
  regex: boolean
  wholeWord?: boolean
  preserveCase?: boolean
  excludedLines?: ReadonlySet<number>
}): { nextContent: string; replacementCount: number } {
  if (!input.pattern) return { nextContent: input.content, replacementCount: 0 }
  const matcher = compileWorkspaceSearchRegex(input)
  const single = input.regex ? new RegExp(matcher.source, matcher.flags.replace(/g/g, "")) : null
  const replaceSegment = (segment: string): { text: string; count: number } => {
    let count = 0
    const text = segment.replace(matcher, (matchStr) => {
      count += 1
      const substituted = single ? matchStr.replace(single, input.replacement) : input.replacement
      return input.preserveCase ? applyPreserveCase(matchStr, substituted) : substituted
    })
    return { text, count }
  }

  if (input.excludedLines && input.excludedLines.size > 0) {
    const tokens = input.content.split(/(\r\n|\n|\r)/)
    let replacementCount = 0
    for (let i = 0; i < tokens.length; i += 2) {
      const lineNumber = i / 2 + 1
      if (input.excludedLines.has(lineNumber)) continue
      const res = replaceSegment(tokens[i]!)
      tokens[i] = res.text
      replacementCount += res.count
    }
    return { nextContent: tokens.join(""), replacementCount }
  }

  const full = replaceSegment(input.content)
  return { nextContent: full.text, replacementCount: full.count }
}

export type WorkspaceFileReplaceResult =
  | { path: string; status: "replaced"; replacementCount: number }
  | { path: string; status: "unchanged"; replacementCount: 0 }
  | { path: string; status: "conflict"; error: unknown }
  | { path: string; status: "non-text" }
  | { path: string; status: "error"; error: unknown }

export async function replaceWorkspaceFileMatches(input: {
  directory: string
  path: string
  pattern: string
  replacement: string
  caseSensitive: boolean
  regex: boolean
  wholeWord?: boolean
  preserveCase?: boolean
  excludedLines?: ReadonlySet<number>
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<WorkspaceFileReplaceResult> {
  const authority = input.authority ?? captureApiAuthority()
  const directory = input.directory.trim()
  if (!directory || !input.path || !input.pattern) {
    return { path: input.path, status: "unchanged", replacementCount: 0 }
  }
  try {
    const query = new URLSearchParams({
      path: input.path,
      directory,
      includeDiff: "false",
    })
    const loaded = (await apiJson(`file/content?${query.toString()}`, {
      authority,
      signal: input.signal,
    })) as { type?: string; content?: string; encoding?: string; revision?: string }

    if (loaded.type !== "text" || loaded.encoding || typeof loaded.content !== "string" || !loaded.revision) {
      return { path: input.path, status: "non-text" }
    }

    const { nextContent, replacementCount } = computeWorkspaceTextReplacement({
      content: loaded.content,
      pattern: input.pattern,
      replacement: input.replacement,
      caseSensitive: input.caseSensitive,
      regex: input.regex,
      wholeWord: input.wholeWord,
      preserveCase: input.preserveCase,
      excludedLines: input.excludedLines,
    })

    if (replacementCount === 0 || nextContent === loaded.content) {
      return { path: input.path, status: "unchanged", replacementCount: 0 }
    }

    await apiJson(projectScopedPath("file/content", directory), {
      authority,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: input.path,
        content: nextContent,
        expectedRevision: loaded.revision,
      }),
      signal: input.signal,
    })

    return { path: input.path, status: "replaced", replacementCount }
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 409 &&
      error.body &&
      typeof error.body === "object" &&
      (error.body as { name?: unknown }).name === "FileWriteConflictError"
    ) {
      return { path: input.path, status: "conflict", error }
    }
    return { path: input.path, status: "error", error }
  }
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
  const combinedGlob =
    options.glob?.trim() || buildWorkspaceSearchGlobParam(options.includeGlob, options.excludeGlob)
  if (combinedGlob) params.set("glob", combinedGlob)
  const authority = scope.authority ?? captureApiAuthority()
  const raw = (await apiJson(`find?${params.toString()}`, {
    authority,
    signal: scope.signal,
  })) as RawWorkspaceSearchMatch[]
  return groupWorkspaceSearchMatches(raw, limit)
}
