import type { WorkspaceSearchFileGroup } from "../services/workspace-search"

export function searchMatchKey(path: string, lineNumber: number): string {
  return `${path.replace(/\\/g, "/")}:${lineNumber}`
}

export interface WorkspaceSearchGroupFilterOptions {
  dismissedFiles: ReadonlySet<string>
  dismissedMatchKeys: ReadonlySet<string>
  openEditorPaths?: readonly string[]
  openEditorsOnly?: boolean
}

function normalizeSearchPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "")
}

export function filterWorkspaceSearchGroups(
  groups: readonly WorkspaceSearchFileGroup[],
  options: WorkspaceSearchGroupFilterOptions,
): WorkspaceSearchFileGroup[] {
  const openSet = options.openEditorsOnly
    ? new Set((options.openEditorPaths ?? []).map(normalizeSearchPath))
    : null

  const out: WorkspaceSearchFileGroup[] = []
  for (const group of groups) {
    if (options.dismissedFiles.has(group.path)) continue
    if (openSet && !openSet.has(normalizeSearchPath(group.path))) continue
    const matches =
      options.dismissedMatchKeys.size === 0
        ? group.matches
        : group.matches.filter((match) => !options.dismissedMatchKeys.has(searchMatchKey(match.path, match.lineNumber)))
    if (matches.length === 0) continue
    out.push(matches === group.matches ? group : { ...group, matches })
  }
  return out
}

export function excludedLinesForFile(
  path: string,
  dismissedMatchKeys: ReadonlySet<string>,
): ReadonlySet<number> | undefined {
  if (dismissedMatchKeys.size === 0) return undefined
  const prefix = `${path.replace(/\\/g, "/")}:`
  const excluded = new Set<number>()
  for (const key of dismissedMatchKeys) {
    if (!key.startsWith(prefix)) continue
    const lineNum = Number.parseInt(key.slice(prefix.length), 10)
    if (Number.isSafeInteger(lineNum) && lineNum > 0) excluded.add(lineNum)
  }
  return excluded.size > 0 ? excluded : undefined
}

export function validateWorkspaceSearchRegex(pattern: string, enabled: boolean): string | null {
  if (!enabled || !pattern) return null
  try {
    new RegExp(pattern)
    return null
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    return raw.replace(/^Invalid regular expression:\s*/i, "").trim() || raw
  }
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
