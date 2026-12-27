import type { ReviewedFile } from "../services/meta"
import type { FileChange } from "./file-change"

const REVIEW_VIEWED_STORAGE_KEY = "opencorvus.review.viewed"
const MAX_STORED_SCOPES = 40

type StoredViewedIndex = Record<string, Record<string, string>>

export type ChangeStatusFilter = "all" | "changed" | NonNullable<FileChange["status"]>

const CHANGE_STATUS_FILTERS: readonly ChangeStatusFilter[] = [
  "all",
  "conflicted",
  "modified",
  "added",
  "deleted",
  "changed",
]

export function visibleChangeStatusFilters(
  counts: Readonly<Partial<Record<ChangeStatusFilter, number>>>,
  activeFilter: ChangeStatusFilter,
): ChangeStatusFilter[] {
  return CHANGE_STATUS_FILTERS.filter(
    (status) => (status !== "changed" && status !== "conflicted") || counts[status] > 0 || activeFilter === status,
  )
}

export function reviewEntryKey(file: string, groupScope?: string): string {
  const normalizedFile = file.trim()
  if (!normalizedFile) return ""
  const normalizedScope = groupScope?.trim()
  return normalizedScope ? `${normalizedScope}\0${normalizedFile}` : normalizedFile
}

export type ReviewFingerprintInput = Pick<FileChange,
  "status" | "additions" | "deletions" | "previousPath" | "gitPatch" | "before" | "after" |
  "beforeObject" | "afterObject" | "beforeAttachment" | "afterAttachment" | "excerpt"
>

// Keep source text out of the persisted viewed index. Two independent 32-bit
// accumulators keep the synchronous fingerprint bounded even for full-file diffs.
function reviewTextIdentity(text: string | undefined) {
  if (text === undefined) return null
  let left = 0x811c9dc5
  let right = 5381
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    left = Math.imul(left ^ code, 0x01000193)
    right = Math.imul(right, 33) ^ code
  }
  return [text.length, left, right]
}

export function reviewItemFingerprint(
  item: ReviewFingerprintInput,
  reviewed?: Pick<ReviewedFile, "revision" | "entryIdentity">,
): string {
  const excerpt = item.excerpt
  return JSON.stringify([
    item.status, item.additions, item.deletions, item.previousPath,
    reviewed?.revision, reviewed?.entryIdentity,
    item.beforeObject?.oid, item.afterObject?.oid, item.beforeAttachment?.sha, item.afterAttachment?.sha,
    reviewTextIdentity(item.gitPatch), reviewTextIdentity(item.before), reviewTextIdentity(item.after),
    excerpt && [excerpt.firstLine, excerpt.beforeLines, excerpt.afterLines,
      reviewTextIdentity(excerpt.before), reviewTextIdentity(excerpt.after)],
  ])
}

export function isReviewItemViewed(
  map: Readonly<Record<string, string>>,
  fileKey: string,
  fingerprint: string,
): boolean {
  if (!fileKey) return false
  return map[fileKey] === fingerprint
}

export function toggleReviewItemViewed(
  map: Readonly<Record<string, string>>,
  fileKey: string,
  fingerprint: string,
): Record<string, string> {
  if (!fileKey) return { ...map }
  const next: Record<string, string> = { ...map }
  if (next[fileKey] === fingerprint) {
    delete next[fileKey]
  } else {
    next[fileKey] = fingerprint
  }
  return next
}

export function countReviewedItems(
  items: ReadonlyArray<{ key: string; fingerprint: string }>,
  map: Readonly<Record<string, string>>,
): number {
  let count = 0
  for (const item of items) {
    if (isReviewItemViewed(map, item.key, item.fingerprint)) count += 1
  }
  return count
}

export function markAllReviewItemsViewed(
  map: Readonly<Record<string, string>>,
  items: ReadonlyArray<{ key: string; fingerprint: string }>,
): Record<string, string> {
  const next: Record<string, string> = { ...map }
  for (const item of items) {
    if (item.key) next[item.key] = item.fingerprint
  }
  return next
}

export function clearReviewItemsViewed(
  map: Readonly<Record<string, string>>,
  keys: ReadonlyArray<string>,
): Record<string, string> {
  const next: Record<string, string> = { ...map }
  for (const key of keys) {
    delete next[key]
  }
  return next
}

export type ReviewSortMode = "default" | "changes" | "path"

export interface ReviewSortableItem {
  readonly index: number
  readonly file: string
  readonly additions: number | null
  readonly deletions: number | null
}

export function sortReviewEntries<T extends ReviewSortableItem>(
  items: readonly T[],
  mode: ReviewSortMode,
): T[] {
  const list = [...items]
  if (mode === "default") return list
  if (mode === "path") {
    return list.sort((left, right) => left.file.localeCompare(right.file) || left.index - right.index)
  }
  return list.sort((left, right) => {
    const leftChurn = (left.additions ?? -1) + (left.deletions ?? -1)
    const rightChurn = (right.additions ?? -1) + (right.deletions ?? -1)
    if (rightChurn !== leftChurn) return rightChurn - leftChurn
    return left.file.localeCompare(right.file) || left.index - right.index
  })
}

export function findNextUnviewedRowKey(
  rows: ReadonlyArray<{ rowKey: string; fileKey: string; fingerprint: string }>,
  currentRowKey: string,
  map: Readonly<Record<string, string>>,
): string | null {
  if (rows.length === 0) return null
  const currentIndex = rows.findIndex((row) => row.rowKey === currentRowKey)
  const start = currentIndex >= 0 ? currentIndex + 1 : 0
  for (let offset = 0; offset < rows.length; offset++) {
    const candidate = rows[(start + offset) % rows.length]!
    if (candidate.rowKey === currentRowKey) continue
    if (!isReviewItemViewed(map, candidate.fileKey, candidate.fingerprint)) {
      return candidate.rowKey
    }
  }
  return null
}

function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

function parseStoredIndex(raw: string | null): StoredViewedIndex {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const out: StoredViewedIndex = {}
    for (const [scope, entries] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entries || typeof entries !== "object" || Array.isArray(entries)) continue
      const cleanEntries: Record<string, string> = {}
      for (const [file, fp] of Object.entries(entries as Record<string, unknown>)) {
        if (typeof fp === "string" && file) cleanEntries[file] = fp
      }
      if (Object.keys(cleanEntries).length > 0) out[scope] = cleanEntries
    }
    return out
  } catch {
    return {}
  }
}

export function loadReviewedMap(
  scopeKey: string,
  storage: Pick<Storage, "getItem"> | undefined = defaultStorage(),
): Record<string, string> {
  const normalizedScope = scopeKey.trim()
  if (!normalizedScope || !storage) return {}
  try {
    const index = parseStoredIndex(storage.getItem(REVIEW_VIEWED_STORAGE_KEY))
    return { ...(index[normalizedScope] ?? {}) }
  } catch {
    return {}
  }
}

export function saveReviewedMap(
  scopeKey: string,
  map: Readonly<Record<string, string>>,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = defaultStorage(),
): void {
  const normalizedScope = scopeKey.trim()
  if (!normalizedScope || !storage) return
  try {
    const index = parseStoredIndex(storage.getItem(REVIEW_VIEWED_STORAGE_KEY))
    delete index[normalizedScope]
    const keys = Object.keys(map)
    if (keys.length > 0) {
      index[normalizedScope] = { ...map }
    }
    const scopes = Object.keys(index)
    if (scopes.length > MAX_STORED_SCOPES) {
      for (const staleScope of scopes.slice(0, scopes.length - MAX_STORED_SCOPES)) {
        delete index[staleScope]
      }
    }
    storage.setItem(REVIEW_VIEWED_STORAGE_KEY, JSON.stringify(index))
  } catch {
    // Ignore storage quota/access errors.
  }
}
