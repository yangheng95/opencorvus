import type {
  FileReplacePlanData,
  FileReplacePlanResponse,
  FileWriteData,
  FileWriteResponse,
  FindTextData,
  FindTextResponse,
} from "@opencorvus-ai/sdk"
import { committedFileWarning } from "./file-workbench"
import { apiPrincipal } from "./api-state"
import { boardStore } from "../store/board"
import { projectDirectoryKey } from "../utils/project-directory"
import { normalizeProjectFilePath } from "../utils/server-path"
import {
  searchPathKey,
  type WorkspaceSearchSubmatch,
  type WorkspaceSearchMatch,
  type WorkspaceSearchFileGroup,
} from "../utils/workspace-search-filter"
import { createSignal } from "solid-js"
import {
  ApiAuthorityChangedError,
  ApiError,
  apiJson,
  captureApiAuthority,
  getServerUrl,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { projectScopedPath } from "./project-directory"

export type {
  WorkspaceSearchSubmatch,
  WorkspaceSearchMatch,
  WorkspaceSearchFileGroup,
} from "../utils/workspace-search-filter"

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
  path?: string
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
  authority: ApiAuthority
  selectionEpoch: number
  id: number
  directory: string
  folderPath?: string
  includeGlob?: string
  excludeGlob?: string
  openEditorsOnly?: boolean
  query?: string
}

const DEFAULT_WORKSPACE_SEARCH_LIMIT = 200
const utf8Encoder = new TextEncoder()

let nextSearchRequestID = 0
const [workspaceSearchRequest, setWorkspaceSearchRequest] = createSignal<WorkspaceSearchExternalRequest | undefined>()

export { workspaceSearchRequest }

export function requestWorkspaceSearch(input: {
  directory: string
  folderPath?: string
  includeGlob?: string
  excludeGlob?: string
  openEditorsOnly?: boolean
  query?: string
}): void {
  const directory = input.directory.trim()
  if (!directory) return
  setWorkspaceSearchRequest({
    id: ++nextSearchRequestID,
    authority: captureApiAuthority(),
    selectionEpoch: boardStore.selectEpoch,
    directory,
    ...(input.folderPath !== undefined ? { folderPath: input.folderPath } : {}),
    ...(input.includeGlob !== undefined ? { includeGlob: input.includeGlob } : {}),
    ...(input.excludeGlob !== undefined ? { excludeGlob: input.excludeGlob } : {}),
    ...(input.openEditorsOnly !== undefined ? { openEditorsOnly: input.openEditorsOnly } : {}),
    ...(input.query !== undefined ? { query: input.query } : {}),
  })
}

export function ownsWorkspaceSearchRequest(request: WorkspaceSearchExternalRequest, directory: string) {
  return request.id === nextSearchRequestID && isApiAuthorityCurrent(request.authority) &&
    request.selectionEpoch === boardStore.selectEpoch && projectDirectoryKey(request.directory) === projectDirectoryKey(directory)
}

const WORKSPACE_SEARCH_HISTORY_PREFIX = "opencorvus.workspaceSearch.history"

export function workspaceHistoryKey(directory: string, authority: ApiAuthority) {
  const server = new URL(getServerUrl())
  return JSON.stringify([WORKSPACE_SEARCH_HISTORY_PREFIX, server.origin, server.pathname, apiPrincipal(), authority.revision, projectDirectoryKey(directory)])
}

export function isWorkspaceSearchHistoryKeyForDirectory(
  rawKey: string,
  target: { origin: string; pathname: string; principal: string; directoryKey: string },
): boolean {
  try {
    const parsed = JSON.parse(rawKey)
    return (
      Array.isArray(parsed) &&
      parsed.length === 6 &&
      parsed[0] === WORKSPACE_SEARCH_HISTORY_PREFIX &&
      parsed[1] === target.origin &&
      parsed[2] === target.pathname &&
      parsed[3] === target.principal &&
      parsed[5] === target.directoryKey
    )
  } catch {
    return false
  }
}

export function clearWorkspaceSearchHistoryForDirectory(directory: string): number {
  const trimmed = directory.trim()
  if (!trimmed || typeof localStorage === "undefined") return 0
  let server: URL
  try {
    server = new URL(getServerUrl())
  } catch {
    return 0
  }
  const target = {
    origin: server.origin,
    pathname: server.pathname,
    principal: apiPrincipal(),
    directoryKey: projectDirectoryKey(trimmed),
  }
  const keysToRemove: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key && isWorkspaceSearchHistoryKeyForDirectory(key, target)) keysToRemove.push(key)
    }
    for (const key of keysToRemove) localStorage.removeItem(key)
  } catch {
    return 0
  }
  return keysToRemove.length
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
  let inBracket = false
  let bracketStart = -1
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1]!
      if (next === "," || next === "{" || next === "}" || next === "[" || next === "]" || next === "\\") {
        current += ch + next
        i += 1
        continue
      }
    }
    if (inBracket) {
      current += ch
      const rel = i - bracketStart
      const negated = raw[bracketStart + 1] === "!" || raw[bracketStart + 1] === "^"
      const canClose = rel > (negated ? 2 : 1)
      if (ch === "]" && canClose) inBracket = false
      continue
    }
    if (ch === "[") {
      inBracket = true
      bracketStart = i
      current += ch
    } else if (ch === "{") {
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
    const charBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (bytes + charBytes > targetByteOffset) return index
    bytes += charBytes
    index += step
  }
  return text.length
}

export function highlightLineSegments(
  lineText: string,
  submatches: readonly WorkspaceSearchSubmatch[],
  changes: readonly FileReplacePlanResponse["files"][number]["changes"][number][] = [],
): HighlightSegment[] {
  const cleanLine = lineText.replace(/\r?\n$/, "")
  const prepared = new Map(changes.map((change) => [change.startByte, change]))
  const maxBytes = utf8Encoder.encode(cleanLine).length
  const ranges = submatches
    .map((item) => {
      const startByte = Math.max(0, Math.min(maxBytes, item.startByte))
      const endByte = Math.max(startByte, Math.min(maxBytes, item.endByte))
      const change = prepared.get(item.startByte)
      return {
        replacement: change?.endByte === item.endByte && change.text === item.text ? change.replacement : undefined,
        start: utf8ByteOffsetToCodeUnitIndex(cleanLine, startByte),
        end: utf8ByteOffsetToCodeUnitIndex(cleanLine, endByte),
      }
    })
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
      ...(range.replacement !== undefined && { replacement: range.replacement }),
    })
    cursor = range.end
  }
  if (cursor < cleanLine.length) {
    segments.push({ text: cleanLine.slice(cursor), matched: false })
  }
  return segments
}

const DEFAULT_LEADING_MATCH_CONTEXT = 18

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function chooseLeadingWindowStart(text: string, target: number, keep: number): number {
  const lookback = Math.min(4, Math.floor(keep / 2))
  const minStart = Math.max(1, target - lookback)
  const maxStart = Math.min(text.length - 1, target + 4)
  for (let offset = 0; offset <= 4; offset++) {
    for (const candidate of offset === 0 ? [target] : [target - offset, target + offset]) {
      if (candidate < minStart || candidate > maxStart) continue
      const prev = text[candidate - 1] ?? ""
      if (/[\s([{.:,/\\=]/.test(prev)) return candidate
    }
  }
  return target
}

/**
 * Compute how many leading characters can fit before the first match/replacement
 * span inside a narrow search results column without clipping the match.
 */
export function leadingMatchContextBudget(
  segments: readonly HighlightSegment[],
  availableChars: number | undefined,
  defaultBudget = DEFAULT_LEADING_MATCH_CONTEXT,
): number {
  if (availableChars === undefined || !Number.isFinite(availableChars) || availableChars <= 0) {
    return defaultBudget
  }
  const firstMatch = segments.find((segment) => segment.matched)
  if (!firstMatch) return defaultBudget
  const matchChars =
    firstMatch.text.length + (firstMatch.replacement !== undefined ? firstMatch.replacement.length + 1 : 0)
  return Math.max(0, Math.min(defaultBudget, Math.floor(availableChars) - matchChars - 2))
}

/**
 * Trim leading indentation and long unmatched prefixes before the first match so
 * search hits and replacement previews stay visible in narrow dock panels.
 */
export function windowHighlightSegments(
  segments: readonly HighlightSegment[],
  maxLeadingContext = DEFAULT_LEADING_MATCH_CONTEXT,
): HighlightSegment[] {
  if (segments.length === 0) return []
  const firstMatchIndex = segments.findIndex((segment) => segment.matched)
  if (firstMatchIndex < 0) {
    const joined = segments.map((segment) => segment.text).join("").trimStart()
    return joined ? [{ text: joined, matched: false }] : []
  }

  const rawLeading = segments
    .slice(0, firstMatchIndex)
    .map((segment) => segment.text)
    .join("")
    .trimStart()
  const tail = segments.slice(firstMatchIndex)
  if (!rawLeading) return [...tail]

  const budget = Math.max(0, Math.floor(maxLeadingContext))
  if (budget === 0) {
    return [{ text: "…", matched: false }, ...tail]
  }
  if (rawLeading.length <= budget) {
    return [{ text: rawLeading, matched: false }, ...tail]
  }

  const keep = Math.max(1, budget - 2)
  let start = chooseLeadingWindowStart(rawLeading, rawLeading.length - keep, keep)
  while (start < rawLeading.length && isLowSurrogate(rawLeading.charCodeAt(start))) {
    start += 1
  }
  const kept = rawLeading.slice(start).trimStart()
  return [{ text: `…${kept}`, matched: false }, ...tail]
}

type ReplaceScope = Readonly<{ directory: string; selectionEpoch: number; authority: ApiAuthority }>
type OwnsPlan = (scope: ReplaceScope) => boolean
type ReplaceOptions = Pick<WorkspaceSearchOptions, "pattern" | "caseSensitive" | "regex" | "wholeWord" | "path" | "glob"> & {
  replacement: string
  preserveCase?: boolean
}

type PlannedFile = Readonly<FileReplacePlanResponse["files"][number]>

export type WorkspaceReplacePlan = ReplaceScope &
  Readonly<
    ReplaceOptions & {
      files: readonly PlannedFile[]
      totalReplacements: number
    }
  >

type WorkspaceFileReplaceResult =
  | { path: string; status: "replaced"; replacementCount: number; warning?: ReturnType<typeof committedFileWarning> }
  | { path: string; status: "conflict" | "error"; error: unknown }

function currentOwner(scope: ReplaceScope, ownsPlan: OwnsPlan) {
  return isApiAuthorityCurrent(scope.authority) && ownsPlan(scope)
}

export async function prepareWorkspaceReplacePlan(
  input: ReplaceScope &
    ReplaceOptions & {
      targets: readonly { path: string; matches: readonly WorkspaceSearchMatch[]; excludedLines?: ReadonlySet<number> }[]
    },
  ownsPlan: OwnsPlan,
  signal?: AbortSignal,
): Promise<WorkspaceReplacePlan | undefined> {
  const { targets, ...options } = input
  const scope = Object.freeze({ ...options, authority: Object.freeze({ ...options.authority }) })
  if (!scope.directory.trim() || !scope.pattern || !currentOwner(scope, ownsPlan)) return
  const { authority, directory, pattern, caseSensitive, regex, wholeWord, replacement, preserveCase, path, glob } = scope
  const scopedPath = path?.trim()
  const body = {
    scope: "matches",
    pattern,
    caseSensitive,
    regex,
    wholeWord,
    replacement,
    preserveCase,
    ...(scopedPath ? { path: scopedPath } : {}),
    glob,
    targets: targets.map(({ path, matches, excludedLines }) => ({
      path, excludedLines: Array.from(excludedLines ?? []),
      matches: matches.flatMap(({ lineNumber, submatches }) => submatches.map(match => ({ lineNumber, ...match }))),
    })),
  } satisfies FileReplacePlanData["body"] & { scope: "matches" }
  const result = await apiJson<FileReplacePlanResponse & { scope: "matches" }>(projectScopedPath("file/replace-plan", directory), {
    authority,
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!currentOwner(scope, ownsPlan)) return
  if (result.scope !== body.scope) throw new Error("Unexpected replacement scope")
  for (const file of result.files) {
    file.changes.forEach(Object.freeze)
    Object.freeze(file.changes)
    Object.freeze(file.excludedLines)
    Object.freeze(file)
  }
  return Object.freeze({ ...scope, files: Object.freeze(result.files), totalReplacements: result.totalReplacements })
}

export async function executeWorkspaceReplacePlan(plan: WorkspaceReplacePlan, ownsPlan: OwnsPlan) {
  const outcomes: WorkspaceFileReplaceResult[] = []
  let totalReplacements = 0
  for (const { path, expectedRevision, expectedEntryIdentity, nextContent, replacementCount } of plan.files) {
    if (!currentOwner(plan, ownsPlan)) break
    let receipt: unknown
    try {
      receipt = await apiJson<FileWriteResponse>(projectScopedPath("file/content", plan.directory), {
        authority: plan.authority,
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path,
          content: nextContent,
          expectedRevision,
          expectedEntryIdentity,
        } satisfies FileWriteData["body"]),
      })
    } catch (error) {
      // A successful in-flight write belongs to the old connection's receipt.
      const retired = error instanceof ApiAuthorityChangedError ? error.outcome : undefined
      if (retired?.phase !== "response" || !retired.response.ok) {
        const conflict =
          error instanceof ApiError &&
          error.status === 409 &&
          (error.body as { name?: unknown } | null)?.name === "FileWriteConflictError"
        outcomes.push({ path, status: conflict ? "conflict" : "error", error })
        continue
      }
      receipt = retired.response.body
    }
    const warning = receipt && typeof receipt === "object" ? committedFileWarning(receipt) : undefined
    totalReplacements += replacementCount
    outcomes.push({ path, status: "replaced", replacementCount, ...(warning && { warning }) })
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
  const scopedPath = options.path?.trim()
  const glob = options.glob?.trim() || buildWorkspaceSearchGlobParam(options.includeGlob, options.excludeGlob)
  const query: FindTextData["query"] = {
    pattern,
    directory,
    limit: limit + 1,
    caseSensitive: options.caseSensitive ? "true" : "false",
    fixedStrings: options.regex ? "false" : "true",
    ...(options.wholeWord ? { wholeWord: "true" } : {}),
    ...(scopedPath ? { path: scopedPath } : {}),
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
