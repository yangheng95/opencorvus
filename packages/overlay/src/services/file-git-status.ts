import { apiJson, captureApiAuthority, type ApiAuthority } from "./api"
import { projectScopedPath } from "./project-directory"
import { isWindowsPath, normalizeProjectFilePath, parentProjectPath } from "../utils/server-path"

export type FileGitStatus = "added" | "modified" | "deleted"

export interface FileGitStatusEntry {
  path: string
  added: number
  removed: number
  status: FileGitStatus
}

export interface ProjectGitStatusIndex {
  readonly fileStatusByKey: ReadonlyMap<string, FileGitStatus>
  readonly directoryStatusByKey: ReadonlyMap<string, FileGitStatus>
  readonly totalChanged: number
}

export interface ResolvedExplorerGitStatus {
  status: FileGitStatus
  kind: "file" | "directory"
}

export const EMPTY_PROJECT_GIT_STATUS: ProjectGitStatusIndex = {
  fileStatusByKey: new Map(),
  directoryStatusByKey: new Map(),
  totalChanged: 0,
}

const STATUS_PRIORITY: Record<FileGitStatus, number> = {
  deleted: 1,
  added: 2,
  modified: 3,
}

function isFileGitStatus(value: unknown): value is FileGitStatus {
  return value === "added" || value === "modified" || value === "deleted"
}

function higherPriorityStatus(current: FileGitStatus | undefined, candidate: FileGitStatus): FileGitStatus {
  if (!current) return candidate
  return STATUS_PRIORITY[candidate] > STATUS_PRIORITY[current] ? candidate : current
}

function statusLookupKey(relativePath: string, directory: string): string {
  const normalized = normalizeProjectFilePath(relativePath, directory)
  return isWindowsPath(directory) ? normalized.toLowerCase() : normalized
}

export function fileGitStatusLetter(status: FileGitStatus): "A" | "M" | "D" {
  if (status === "added") return "A"
  if (status === "deleted") return "D"
  return "M"
}

export function fileGitStatusLabelKey(status: FileGitStatus): string {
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
  const fileStatusByKey = new Map<string, FileGitStatus>()
  const directoryStatusByKey = new Map<string, FileGitStatus>()

  for (const entry of entries) {
    if (!entry || typeof entry.path !== "string" || !isFileGitStatus(entry.status)) continue
    const normalized = normalizeProjectFilePath(entry.path, trimmedDirectory)
    if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../")) continue

    const fileKey = windows ? normalized.toLowerCase() : normalized
    fileStatusByKey.set(fileKey, higherPriorityStatus(fileStatusByKey.get(fileKey), entry.status))

    for (let ancestor = parentProjectPath(normalized, trimmedDirectory); ancestor; ancestor = parentProjectPath(ancestor, trimmedDirectory)) {
      if (ancestor === "." || ancestor === ".." || ancestor.startsWith("../")) break
      const dirKey = windows ? ancestor.toLowerCase() : ancestor
      directoryStatusByKey.set(dirKey, higherPriorityStatus(directoryStatusByKey.get(dirKey), entry.status))
    }
  }

  if (fileStatusByKey.size === 0) return EMPTY_PROJECT_GIT_STATUS
  return {
    fileStatusByKey,
    directoryStatusByKey,
    totalChanged: fileStatusByKey.size,
  }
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
  if (isDirectory) {
    const status = index.directoryStatusByKey.get(key)
    return status ? { status, kind: "directory" } : undefined
  }
  const status = index.fileStatusByKey.get(key)
  return status ? { status, kind: "file" } : undefined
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
