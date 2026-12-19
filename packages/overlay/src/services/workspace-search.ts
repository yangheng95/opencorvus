import type {
  FileReadData, FileReadResponse, FileWriteData, FileWriteResponse, FindTextData, FindTextResponse,
} from "@opencorvus-ai/sdk"
import { normalizeProjectFilePath } from "../utils/server-path"
import { searchPathKey } from "../utils/workspace-search-filter"
import { createSignal } from "solid-js"
import { ApiAuthorityChangedError, ApiError, apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { projectScopedPath } from "./project-directory"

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

function splitRelativePath(normalized: string): { fileName: string; directory: string } {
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

function compileWorkspaceSearchRegex(input: {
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
      const substituted = single ? matchStr.replace(single, input.replacement) : input.replacement
      const replacement = input.preserveCase ? applyPreserveCase(matchStr, substituted) : substituted
      if (replacement !== matchStr) count += 1
      return replacement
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

type ReplaceScope = Readonly<{ directory: string; selectionEpoch: number; authority: ApiAuthority }>
type OwnsPlan = (scope: ReplaceScope) => boolean
type ReplaceOptions = Pick<WorkspaceSearchOptions, "pattern" | "caseSensitive" | "regex" | "wholeWord" | "glob"> & {
  replacement: string
  preserveCase?: boolean
}

type PlannedFile = Readonly<{
  path: string
  expectedRevision: string
  nextContent: string
  replacementCount: number
  excludedLines: readonly number[]
}>

export type WorkspaceReplacePlan = ReplaceScope & Readonly<ReplaceOptions & {
  files: readonly PlannedFile[]
  totalReplacements: number
}>

type WorkspaceFileReplaceResult =
  | { path: string; status: "replaced"; replacementCount: number }
  | { path: string; status: "conflict" | "error"; error: unknown }

function currentOwner(scope: ReplaceScope, ownsPlan: OwnsPlan) {
  return isApiAuthorityCurrent(scope.authority) && ownsPlan(scope)
}

export async function prepareWorkspaceReplacePlan(
  input: ReplaceScope & ReplaceOptions & {
    targets: readonly { path: string; excludedLines?: ReadonlySet<number> }[]
  },
  ownsPlan: OwnsPlan,
): Promise<WorkspaceReplacePlan | undefined> {
  const { targets, ...options } = input
  const scope = Object.freeze({ ...options, authority: Object.freeze({ ...options.authority }) })
  if (!scope.directory.trim() || !scope.pattern || !currentOwner(scope, ownsPlan)) return
  // Copy every exclusion before the first read. Freezing a Set would still allow add/delete.
  const snapshot = targets.map(({ path, excludedLines }) => ({
    path, excludedLines: Object.freeze(Array.from(excludedLines ?? [])),
  }))
  const files: PlannedFile[] = []
  let totalReplacements = 0
  for (const { path, excludedLines } of snapshot) {
    if (!currentOwner(scope, ownsPlan)) return
    const query = new URLSearchParams({
      path, directory: scope.directory, includeDiff: "false",
    } satisfies FileReadData["query"])
    const loaded = await apiJson<FileReadResponse>(`file/content?${query}`, { authority: scope.authority })
    if (!currentOwner(scope, ownsPlan)) return
    if (loaded.type !== "text" || loaded.encoding || typeof loaded.content !== "string" || !loaded.revision) {
      throw new Error(`Expected revisioned text for ${path}`)
    }
    const { nextContent, replacementCount } = computeWorkspaceTextReplacement({
      ...scope, content: loaded.content, excludedLines: new Set(excludedLines),
    })
    if (!replacementCount || nextContent === loaded.content) continue
    files.push(Object.freeze({ path, expectedRevision: loaded.revision, nextContent, replacementCount, excludedLines }))
    totalReplacements += replacementCount
  }
  return Object.freeze({ ...scope, files: Object.freeze(files), totalReplacements })
}

export async function executeWorkspaceReplacePlan(plan: WorkspaceReplacePlan, ownsPlan: OwnsPlan) {
  const outcomes: WorkspaceFileReplaceResult[] = []
  let totalReplacements = 0
  for (const { path, expectedRevision, nextContent, replacementCount } of plan.files) {
    if (!currentOwner(plan, ownsPlan)) break
    try {
      await apiJson<FileWriteResponse>(projectScopedPath("file/content", plan.directory), {
        authority: plan.authority,
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, content: nextContent, expectedRevision } satisfies FileWriteData["body"]),
      })
    } catch (error) {
      // A successful in-flight write belongs to the old connection's receipt.
      const retired = error instanceof ApiAuthorityChangedError ? error.outcome : undefined
      if (retired?.phase !== "response" || !retired.response.ok) {
        const conflict = error instanceof ApiError && error.status === 409 &&
          (error.body as { name?: unknown } | null)?.name === "FileWriteConflictError"
        outcomes.push({ path, status: conflict ? "conflict" : "error", error })
        continue
      }
    }
    totalReplacements += replacementCount
    outcomes.push({ path, status: "replaced", replacementCount })
  }
  const remaining = plan.files.length - outcomes.length
  return { outcomes, totalReplacements, remaining, stopped: remaining > 0 }
}

export function workspaceMatchCount(group: WorkspaceSearchFileGroup): number {
  return group.matches.reduce((sum, match) => sum + match.submatches.length, 0)
}

export function groupWorkspaceSearchMatches(
  rawMatches: Readonly<FindTextResponse>,
  directory: string,
  limit = DEFAULT_WORKSPACE_SEARCH_LIMIT,
): WorkspaceSearchResult {
  const truncated = rawMatches.length > limit
  const bounded = truncated ? rawMatches.slice(0, limit) : rawMatches
  const byPath = new Map<string, WorkspaceSearchFileGroup>()

  for (const raw of bounded) {
    const filePath = normalizeProjectFilePath(raw.path.text, directory)
    const key = searchPathKey(filePath, directory)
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
    const existing = byPath.get(key)
    if (existing) {
      existing.matches.push(match)
    } else {
      const { fileName, directory } = splitRelativePath(filePath)
      byPath.set(key, {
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
    totalMatches: groups.reduce((sum, group) => sum + workspaceMatchCount(group), 0),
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
  const glob = options.glob?.trim() || buildWorkspaceSearchGlobParam(options.includeGlob, options.excludeGlob)
  const query: FindTextData["query"] = {
    pattern, directory, limit: limit + 1,
    caseSensitive: options.caseSensitive ? "true" : "false",
    fixedStrings: options.regex ? "false" : "true",
    ...(options.wholeWord ? { wholeWord: "true" } : {}),
    ...(glob ? { glob } : {}),
  }
  const params = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]))
  const authority = scope.authority ?? captureApiAuthority()
  const raw = await apiJson<FindTextResponse>(`find?${params.toString()}`, {
    authority,
    signal: scope.signal,
  })
  return groupWorkspaceSearchMatches(raw, directory, limit)
}
