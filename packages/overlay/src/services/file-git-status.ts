import { apiJson, captureApiAuthority, type ApiAuthority } from "./api"
import { projectScopedPath } from "./project-directory"
import { isWindowsPath, normalizeProjectFilePath, parentProjectPath } from "../utils/server-path"

export type FileGitStatus = "added" | "modified" | "deleted" | "conflicted"

export interface FileGitStatusEntry {
  path: string
  added: number
  removed: number
  status: FileGitStatus
}

export interface ProjectGitStatusIndex {
  readonly children: ReadonlyMap<string, ReadonlyMap<string, IndexedGitPath>>
  readonly totalChanged: number
}

interface IndexedGitPath extends ResolvedExplorerGitStatus {
  path: string
}

export interface ResolvedExplorerGitStatus {
  status: FileGitStatus
  kind: "file" | "directory"
}

export const EMPTY_PROJECT_GIT_STATUS: ProjectGitStatusIndex = {
  children: new Map(),
  totalChanged: 0,
}

const STATUS_PRIORITY: Record<FileGitStatus, number> = {
  deleted: 1,
  added: 2,
  modified: 3,
  conflicted: 4,
}

function isFileGitStatus(value: unknown): value is FileGitStatus {
  return value === "added" || value === "modified" || value === "deleted" || value === "conflicted"
}

function higherPriorityStatus(current: FileGitStatus | undefined, candidate: FileGitStatus): FileGitStatus {
  if (!current) return candidate
  return STATUS_PRIORITY[candidate] > STATUS_PRIORITY[current] ? candidate : current
}

function statusLookupKey(relativePath: string, directory: string): string {
  const normalized = normalizeProjectFilePath(relativePath, directory)
  return isWindowsPath(directory) ? normalized.toLowerCase() : normalized
}

export function fileGitStatusLetter(status: FileGitStatus): "A" | "M" | "D" | "U" {
  if (status === "conflicted") return "U"
  if (status === "added") return "A"
  if (status === "deleted") return "D"
  return "M"
}

export function fileGitStatusLabelKey(status: FileGitStatus): string {
  if (status === "conflicted") return "rsi.operation.conflict"
  if (status === "added") return "files.status.added"
  if (status === "deleted") return "files.status.deleted"
  return "files.status.modified"
}

/**
 * Index `GET /file/status` entries by normalized project-relative path and
 * propagate change status up to every non-root ancestor directory so Explorer
 * rows can render both per-file badges (`A`/`M`/`D`) and dirty-folder dots.
 */
export function indexProjectGitStatus(
  entries: readonly FileGitStatusEntry[],
  directory: string,
): ProjectGitStatusIndex {
  const trimmedDirectory = directory.trim()
  if (!trimmedDirectory || entries.length === 0) return EMPTY_PROJECT_GIT_STATUS

  const windows = isWindowsPath(trimmedDirectory)
  const children = new Map<string, Map<string, IndexedGitPath>>()
  const key = (path: string) => windows ? path.toLowerCase() : path
  let totalChanged = 0

  for (const entry of entries) {
    if (!entry || typeof entry.path !== "string" || !isFileGitStatus(entry.status)) continue
    const normalized = normalizeProjectFilePath(entry.path, trimmedDirectory)
    if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../")) continue

    for (let path = normalized; path;) {
      const parent = parentProjectPath(path, trimmedDirectory)
      const kind = path === normalized ? "file" : "directory"
      const parentKey = key(parent)
      const siblings = children.get(parentKey) ?? new Map<string, IndexedGitPath>()
      const itemKey = kind + ":" + key(path)
      const previous = siblings.get(itemKey)
      const status = higherPriorityStatus(previous?.status, entry.status)
      if (previous?.status === status) break
      if (kind === "file" && !previous) totalChanged++
      siblings.set(itemKey, { path, kind, status })
      children.set(parentKey, siblings)
      path = parent
    }
  }

  return { children, totalChanged }
}

export function changedChildren(index: ProjectGitStatusIndex, parent: string, directory: string) {
  return index.children.get(statusLookupKey(parent, directory))?.values() ?? []
}

export function lookupExplorerGitStatus(
  index: ProjectGitStatusIndex,
  relativePath: string,
  isDirectory: boolean,
  directory: string,
): ResolvedExplorerGitStatus | undefined {
  if (index.totalChanged === 0 || !relativePath || !directory.trim()) return undefined
  const key = statusLookupKey(relativePath, directory)
  if (!key) return undefined
  const parent = parentProjectPath(key, directory)
  const kind = isDirectory ? "directory" : "file"
  return index.children.get(parent)?.get(kind + ":" + key)
}

export async function loadProjectGitStatus(
  directory: string,
  options?: { authority?: ApiAuthority; signal?: AbortSignal },
): Promise<FileGitStatusEntry[]> {
  const trimmedDirectory = directory.trim()
  if (!trimmedDirectory) return []
  const authority = options?.authority ?? captureApiAuthority()
  const raw = await apiJson(projectScopedPath("file/status", trimmedDirectory), {
    authority,
    signal: options?.signal,
  })
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (item): item is FileGitStatusEntry =>
      !!item &&
      typeof item === "object" &&
      typeof (item as FileGitStatusEntry).path === "string" &&
      isFileGitStatus((item as FileGitStatusEntry).status),
  )
}
