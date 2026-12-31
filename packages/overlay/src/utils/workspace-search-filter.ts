import { isWindowsPath, normalizeProjectFilePath } from "./server-path"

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

export function searchPathKey(path: string, directory: string): string {
  const normalized = normalizeProjectFilePath(path, directory)
  return isWindowsPath(directory) ? normalized.toLowerCase() : normalized
}

export function searchMatchKey(path: string, lineNumber: number, directory: string): string {
  return `${searchPathKey(path, directory)}:${lineNumber}`
}

export function retainDismissedSearchRows(
  dismissed: ReadonlyMap<string, string>,
  groups: readonly WorkspaceSearchFileGroup[],
  directory: string,
): Map<string, string> {
  const retained = new Map<string, string>()
  if (!dismissed.size) return retained
  // Another row in this file may have been replaced. A different row at the
  // same position must be presented for review on the next search.
  for (const group of groups) {
    for (const match of group.matches) {
      const key = searchMatchKey(match.path, match.lineNumber, directory)
      if (dismissed.get(key) === match.lineText) retained.set(key, match.lineText)
    }
  }
  return retained
}

export function workspaceSearchDismissRowLabel(
  match: Pick<WorkspaceSearchMatch, "submatches">,
  translate: (key: string, vars?: Record<string, string | number>) => string,
  locale?: string,
): string {
  const count = match.submatches.length
  if (count > 1) {
    return translate("workspace_search.dismiss_line_matches", {
      count: count.toLocaleString(locale),
    })
  }
  return translate("workspace_search.dismiss_match")
}

export interface WorkspaceSearchGroupFilterOptions {
  directory: string
  dismissedFiles: ReadonlySet<string>
  dismissedMatchKeys: ReadonlySet<string>
  openEditorPaths?: readonly string[]
  openEditorsOnly?: boolean
}

export function filterWorkspaceSearchGroups(
  groups: readonly WorkspaceSearchFileGroup[],
  options: WorkspaceSearchGroupFilterOptions,
): WorkspaceSearchFileGroup[] {
  const openSet = options.openEditorsOnly
    ? new Set((options.openEditorPaths ?? []).map((path) => searchPathKey(path, options.directory)))
    : null

  const out: WorkspaceSearchFileGroup[] = []
  for (const group of groups) {
    if (options.dismissedFiles.has(group.path)) continue
    if (openSet && !openSet.has(searchPathKey(group.path, options.directory))) continue
    const matches =
      options.dismissedMatchKeys.size === 0
        ? group.matches
        : group.matches.filter((match) => !options.dismissedMatchKeys.has(searchMatchKey(match.path, match.lineNumber, options.directory)))
    if (matches.length === 0) continue
    out.push(matches === group.matches ? group : { ...group, matches })
  }
  return out
}

export function excludedLinesForFile(
  path: string,
  dismissedMatchKeys: ReadonlySet<string>,
  directory: string,
): ReadonlySet<number> | undefined {
  if (dismissedMatchKeys.size === 0) return undefined
  const prefix = `${searchPathKey(path, directory)}:`
  const excluded = new Set<number>()
  for (const key of dismissedMatchKeys) {
    if (!key.startsWith(prefix)) continue
    const lineNum = Number(key.slice(prefix.length))
    if (Number.isSafeInteger(lineNum) && lineNum > 0) excluded.add(lineNum)
  }
  return excluded.size > 0 ? excluded : undefined
}

export function formatWorkspaceSearchResultsForCopy(
  groups: readonly WorkspaceSearchFileGroup[],
): string {
  const lines: string[] = []
  for (const group of groups) {
    for (const match of group.matches) {
      lines.push(`${match.path}:${match.lineNumber}: ${match.lineText.trimEnd()}`)
    }
  }
  return lines.join("\n")
}

/**
 * Validate regular expression syntax before firing a workspace search request.
 * Supports common Rust/ripgrep inline flags such as `(?i)` and `(?m:...)` so
 * valid ripgrep patterns are not falsely rejected by JavaScript `RegExp`.
 */
export function validateWorkspaceSearchRegex(pattern: string, regexEnabled: boolean): string | null {
  if (!regexEnabled || !pattern.trim()) return null
  const normalized = pattern
    .replace(/\(\?[imsuxU-]+:/g, "(?:")
    .replace(/\(\?[imsuxU-]+\)/g, "")
  const flags = /\\[pP]\{/.test(normalized) ? "u" : undefined
  try {
    new RegExp(normalized, flags)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
