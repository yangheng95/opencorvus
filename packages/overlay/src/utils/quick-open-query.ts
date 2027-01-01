import fuzzysort from "fuzzysort"
import { parseFileReference, type FileReference, type FileReferenceLocation } from "./file-reference"
import { isAbsoluteServerPath, normalizeProjectFilePath, normalizeWorkspaceDirectoryInput, pathWithForwardSeparators } from "./server-path"

export interface ParsedQuickOpenQuery extends Partial<FileReferenceLocation> {
  mode: "file" | "line" | "symbol"
  pathQuery: string
  symbolQuery?: string
}

export interface QuickOpenHighlightSegment {
  text: string
  matched: boolean
}

export interface QuickOpenCandidate {
  path: string
  fileName: string
  directory: string
  isOpen: boolean
  isDirty: boolean
  tabID?: string
  fileNameMatchIndexes?: readonly number[]
  directoryMatchIndexes?: readonly number[]
}

function splitPathParts(normalized: string): { fileName: string; directory: string } {
  const slashIndex = normalized.lastIndexOf("/")
  if (slashIndex < 0) return { fileName: normalized, directory: "" }
  return {
    fileName: normalized.slice(slashIndex + 1) || normalized,
    directory: normalized.slice(0, slashIndex),
  }
}

export function parsePositiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

export function splitHighlightSegments(
  text: string,
  indexes?: readonly number[],
): QuickOpenHighlightSegment[] {
  if (!text) return []
  if (!indexes || indexes.length === 0) return [{ text, matched: false }]
  const hit = new Set<number>()
  for (const idx of indexes) {
    if (Number.isInteger(idx) && idx >= 0 && idx < text.length) hit.add(idx)
  }
  if (hit.size === 0) return [{ text, matched: false }]
  const segments: QuickOpenHighlightSegment[] = []
  let start = 0
  let currentMatched = hit.has(0)
  for (let i = 1; i < text.length; i += 1) {
    const matched = hit.has(i)
    if (matched !== currentMatched) {
      segments.push({ text: text.slice(start, i), matched: currentMatched })
      start = i
      currentMatched = matched
    }
  }
  segments.push({ text: text.slice(start), matched: currentMatched })
  return segments
}

function quickOpenLocation(text: string): FileReference {
  const hashMatch = text.match(/^(.*?)#L(\d+)(?:C(\d+))?$/i)
  if (!hashMatch) return parseFileReference(text, "quick-open")
  const line = parsePositiveInt(hashMatch[2])
  const column = line ? parsePositiveInt(hashMatch[3]) : undefined
  return { path: hashMatch[1]!, ...(line ? { line } : {}), ...(column ? { column } : {}) }
}

/**
 * Parse Quick Open queries such as:
 * - `RightDock.tsx`
 * - `src/main.tsx:420`
 * - `src/main.tsx:420:12`
 * - `src/main.tsx#L420`
 * - `src/main.tsx:L420-L425` (copied editor selection)
 * - `:42` (jump to line in active file)
 * - `@render` (jump to symbol in active file)
 */
export function parseQuickOpenQuery(raw: string): ParsedQuickOpenQuery {
  const trimmed = raw.trim()
  if (!trimmed) return { mode: "file", pathQuery: "" }

  if (trimmed.startsWith(":")) {
    const lineSpec = trimmed.slice(1).trim()
    const activeLineMatch = lineSpec.match(/^(\d+)(?::(\d*))?$/)
    const line = activeLineMatch ? parsePositiveInt(activeLineMatch[1]) : undefined
    const column = line && activeLineMatch ? parsePositiveInt(activeLineMatch[2]) : undefined
    return {
      mode: "line",
      pathQuery: "",
      ...(line ? { line } : {}),
      ...(column ? { column } : {}),
    }
  }

  const { path, ...location } = quickOpenLocation(trimmed)
  // An explicit file location or scoped path takes precedence over @symbol.
  if (trimmed.startsWith("@") && path === trimmed && !/[\\/]/.test(path)) {
    return { mode: "symbol", pathQuery: "", symbolQuery: trimmed.slice(1).trim() }
  }

  return { mode: "file", pathQuery: path.trim(), ...location }
}

export function isAbsoluteQuickOpenPath(term: string): boolean {
  return isAbsoluteServerPath(normalizeWorkspaceDirectoryInput(term))
}

export function mergeQuickOpenWorkspacePaths(
  latest: readonly string[],
  baseline: readonly string[] = [],
  directory = "",
): string[] {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const entry of [...latest, ...baseline]) {
    const key = normalizeProjectFilePath(entry, directory)
    if (!key || seen.has(key)) continue
    seen.add(key)
    merged.push(entry)
  }
  return merged
}

export function rankQuickOpenCandidates(input: {
  query: string
  projectDirectory?: string
  openTabs: readonly { tabID: string; path: string; dirty: boolean }[]
  workspacePaths: readonly string[]
  recentTabIDs?: readonly string[]
  limit?: number
}): QuickOpenCandidate[] {
  const limit = input.limit ?? 50
  const mruRank = new Map<string, number>()
  if (input.recentTabIDs) {
    input.recentTabIDs.forEach((id, index) => {
      if (!mruRank.has(id)) mruRank.set(id, index)
    })
  }
  const orderedOpenTabs = [...input.openTabs].sort((left, right) => {
    const leftRank = mruRank.get(left.tabID) ?? Number.MAX_SAFE_INTEGER
    const rightRank = mruRank.get(right.tabID) ?? Number.MAX_SAFE_INTEGER
    return leftRank - rightRank
  })

  const openByNormalized = new Map<string, { tabID: string; path: string; dirty: boolean }>()
  for (const tab of orderedOpenTabs) {
    const normalized = normalizeProjectFilePath(tab.path, input.projectDirectory ?? "")
    if (!openByNormalized.has(normalized)) openByNormalized.set(normalized, tab)
  }

  const seen = new Set<string>()
  const pool: QuickOpenCandidate[] = []

  const addCandidate = (rawPath: string) => {
    const normalized = normalizeProjectFilePath(rawPath, input.projectDirectory ?? "")
    if (!normalized || seen.has(normalized)) return
    seen.add(normalized)
    const open = openByNormalized.get(normalized)
    const { fileName, directory } = splitPathParts(normalized)
    pool.push({
      path: rawPath,
      fileName,
      directory,
      isOpen: Boolean(open),
      isDirty: Boolean(open?.dirty),
      tabID: open?.tabID,
    })
  }

  // The project index resolves absolute paths to exact relative paths.
  // Open tabs annotate those results but cannot supply additional matches.
  const exact = isAbsoluteQuickOpenPath(input.query)
  if (!exact) {
    for (const tab of orderedOpenTabs) addCandidate(tab.path)
  }
  for (const item of input.workspacePaths) {
    if (!item.endsWith("/")) addCandidate(item)
  }

  const term = pathWithForwardSeparators(input.query.trim(), input.projectDirectory ?? "")
  if (exact || !term) {
    return pool.slice(0, limit)
  }

  const results = fuzzysort.go(term, pool, {
    keys: ["fileName", candidate => pathWithForwardSeparators(candidate.path, input.projectDirectory ?? "")],
    limit,
    threshold: -10_000,
  })

  return results
    .map((entry) => {
      const fileNameResult = entry[0]
      const pathResult = entry[1]
      const split = splitPathMatchIndexes(pathResult?.indexes, entry.obj.directory.length)
      const fileNameIndexes =
        fileNameResult?.indexes && fileNameResult.indexes.length > 0
          ? Array.from(fileNameResult.indexes)
          : split.fileNameIndexes
      const directoryIndexes = split.directoryIndexes
      const mruBoost =
        entry.obj.tabID && mruRank.has(entry.obj.tabID)
          ? Math.max(0.01, 0.08 - mruRank.get(entry.obj.tabID)! * 0.005)
          : entry.obj.isOpen
            ? 0.04
            : 0
      return {
        item: {
          ...entry.obj,
          ...(fileNameIndexes && fileNameIndexes.length > 0 ? { fileNameMatchIndexes: fileNameIndexes } : {}),
          ...(directoryIndexes && directoryIndexes.length > 0 ? { directoryMatchIndexes: directoryIndexes } : {}),
        },
        score: entry.score + mruBoost,
      }
    })
    .sort((left, right) => right.score - left.score)
    .map((entry) => entry.item)
}

export function splitPathMatchIndexes(
  pathIndexes: readonly number[] | undefined,
  directoryLength: number,
): { directoryIndexes?: number[]; fileNameIndexes?: number[] } {
  if (!pathIndexes || pathIndexes.length === 0) return {}
  if (directoryLength <= 0) {
    return { fileNameIndexes: Array.from(pathIndexes) }
  }
  const directoryIndexes: number[] = []
  const fileNameIndexes: number[] = []
  const fileOffset = directoryLength + 1
  for (const idx of pathIndexes) {
    if (idx < directoryLength) directoryIndexes.push(idx)
    else if (idx >= fileOffset) fileNameIndexes.push(idx - fileOffset)
  }
  return {
    ...(directoryIndexes.length > 0 ? { directoryIndexes } : {}),
    ...(fileNameIndexes.length > 0 ? { fileNameIndexes } : {}),
  }
}
