import fuzzysort from "fuzzysort"

export interface ParsedQuickOpenQuery {
  pathQuery: string
  line?: number
  column?: number
}

export interface QuickOpenCandidate {
  path: string
  fileName: string
  directory: string
  isOpen: boolean
  isDirty: boolean
  tabID?: string
}

function splitPathParts(rawPath: string): { fileName: string; directory: string } {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "")
  const slashIndex = normalized.lastIndexOf("/")
  if (slashIndex < 0) return { fileName: normalized, directory: "" }
  return {
    fileName: normalized.slice(slashIndex + 1) || normalized,
    directory: normalized.slice(0, slashIndex),
  }
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

/**
 * Parse Quick Open queries such as:
 * - `RightDock.tsx`
 * - `src/main.tsx:420`
 * - `src/main.tsx:420:12`
 * - `src/main.tsx#L420`
 */
export function parseQuickOpenQuery(raw: string): ParsedQuickOpenQuery {
  const trimmed = raw.trim()
  if (!trimmed) return { pathQuery: "" }

  const hashMatch = trimmed.match(/^(.*?)#L(\d+)(?:C(\d+))?$/i)
  if (hashMatch) {
    const pathQuery = hashMatch[1]!.trim()
    const line = parsePositiveInt(hashMatch[2])
    const column = parsePositiveInt(hashMatch[3])
    return { pathQuery, ...(line ? { line } : {}), ...(column ? { column } : {}) }
  }

  const colonMatch = trimmed.match(/^(.*?):(\d+)(?::(\d+))?$/)
  if (colonMatch) {
    const pathQuery = colonMatch[1]!.trim()
    const line = parsePositiveInt(colonMatch[2])
    const column = parsePositiveInt(colonMatch[3])
    return { pathQuery, ...(line ? { line } : {}), ...(column ? { column } : {}) }
  }

  return { pathQuery: trimmed }
}

export function rankQuickOpenCandidates(input: {
  query: string
  openTabs: readonly { tabID: string; path: string; dirty: boolean }[]
  workspacePaths: readonly string[]
  limit?: number
}): QuickOpenCandidate[] {
  const limit = input.limit ?? 50
  const openByNormalized = new Map<string, { tabID: string; path: string; dirty: boolean }>()
  for (const tab of input.openTabs) {
    const normalized = tab.path.replace(/\\/g, "/")
    if (!openByNormalized.has(normalized)) openByNormalized.set(normalized, tab)
  }

  const seen = new Set<string>()
  const pool: QuickOpenCandidate[] = []

  const addCandidate = (rawPath: string) => {
    const normalized = rawPath.replace(/\\/g, "/").replace(/\/+$/, "")
    if (!normalized || seen.has(normalized)) return
    seen.add(normalized)
    const open = openByNormalized.get(normalized)
    const { fileName, directory } = splitPathParts(normalized)
    pool.push({
      path: normalized,
      fileName,
      directory,
      isOpen: Boolean(open),
      isDirty: Boolean(open?.dirty),
      tabID: open?.tabID,
    })
  }

  for (const tab of input.openTabs) addCandidate(tab.path)
  for (const item of input.workspacePaths) {
    if (!item.endsWith("/")) addCandidate(item)
  }

  const term = input.query.trim()
  if (!term) {
    return pool.slice(0, limit)
  }

  const results = fuzzysort.go(term, pool, {
    keys: ["fileName", "path"],
    limit,
    threshold: -10_000,
  })

  return results
    .map((entry) => ({
      item: entry.obj,
      score: entry.score + (entry.obj.isOpen ? 0.05 : 0),
    }))
    .sort((left, right) => right.score - left.score)
    .map((entry) => entry.item)
}
