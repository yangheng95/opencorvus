import { createSignal } from "solid-js"
import {
  SCREENSHOT_BROWSER_THUMBNAIL_VARIANT,
  ArtifactSpaceDownloadTarget,
  ArtifactSpaceTaskResourceLocatorPayload,
  attachmentNameFromUrl,
  type ArtifactSpaceSubtitleMetric,
  type ArtifactSpaceCategory,
  type ArtifactSpaceCursor,
  type ArtifactSpaceItem,
  type ArtifactSpaceOwnerKind,
  type ArtifactSpacePage,
  type ArtifactSpacePinResult,
  type ArtifactSpaceSort,
  type ArtifactSpaceSourceKind,
} from "@opencorvus-ai/transport-protocol"
import { tc } from "../utils/i18n"
import { apiJson, onAuthChange, assertApiAuthorityCurrent, captureApiAuthority, fetchResourceAsBlob, type ApiAuthority } from "./api"
import { loadConversationArtifactContent } from "./conversation-artifact"
import { downloadBlob } from "./file-download"
import { directoryScopedPath } from "./task-path"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import type { IconName } from "../components/ui/Icon"

export type {
  ArtifactSpaceCategory,
  ArtifactSpaceCursor,
  ArtifactSpaceItem,
  ArtifactSpaceOwnerKind,
  ArtifactSpacePage,
  ArtifactSpacePinResult,
  ArtifactSpaceSort,
  ArtifactSpaceSourceKind,
}

export interface ArtifactSpaceQueryParams {
  directory?: string
  projectID?: string
  category?: ArtifactSpaceCategory
  ownerKind?: ArtifactSpaceOwnerKind
  sourceKind?: ArtifactSpaceSourceKind
  pinnedOnly?: boolean
  includeArchived?: boolean
  includeForkCopies?: boolean
  includeScreenshots?: boolean
  search?: string
  sort?: ArtifactSpaceSort
  limit?: number
  cursor?: ArtifactSpaceCursor
}

export interface ArtifactSpaceNavigationIntent {
  directory?: string
  category?: ArtifactSpaceCategory
  entryID?: string
  resetFilters?: boolean
}

const [artifactSpaceRefreshToken, setArtifactSpaceRefreshToken] = createSignal(0)
const [pendingArtifactSpaceIntent, setPendingArtifactSpaceIntent] = createSignal<ArtifactSpaceNavigationIntent | null>(
  null,
)

onAuthChange(() => setPendingArtifactSpaceIntent(null))

export { artifactSpaceRefreshToken, pendingArtifactSpaceIntent, setPendingArtifactSpaceIntent }

export function bumpArtifactSpaceRefresh(): void {
  setArtifactSpaceRefreshToken((value) => value + 1)
}

/** Notifications share the first deadline. A slow window or page read owns
 * its result until settlement, then consumes one overdue refresh. */
export function createArtifactSpaceRefresh(busy: () => boolean, refresh: () => void, delay = 250) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let due = false
  function settle() {
    if (!due || busy()) return
    due = false
    refresh()
  }
  return {
    settle,
    invalidate() {
      if (timer !== undefined || due) return
      timer = setTimeout(() => {
        timer = undefined
        due = true
        settle()
      }, delay)
    },
    reset() {
      clearTimeout(timer)
      timer = undefined
      due = false
    },
  }
}

export function buildArtifactSpaceQueryPath(query: ArtifactSpaceQueryParams): string {
  const params = new URLSearchParams()
  if (query.directory?.trim()) params.set("directory", query.directory.trim())
  if (query.projectID?.trim()) params.set("projectID", query.projectID.trim())
  if (query.category) params.set("category", query.category)
  if (query.ownerKind) params.set("ownerKind", query.ownerKind)
  if (query.sourceKind) params.set("sourceKind", query.sourceKind)
  if (query.pinnedOnly) params.set("pinnedOnly", "true")
  if (query.includeArchived) params.set("includeArchived", "true")
  if (query.includeForkCopies) params.set("includeForkCopies", "true")
  if (query.includeScreenshots) params.set("includeScreenshots", "true")
  if (query.search?.trim()) params.set("search", query.search.trim())
  if (query.sort) params.set("sort", query.sort)
  if (query.limit !== undefined) params.set("limit", String(query.limit))
  if (query.cursor) {
    params.set("cursorPinned", query.cursor.pinned ? "true" : "false")
    params.set("cursorTime", String(query.cursor.time))
    if (query.cursor.name !== undefined) params.set("cursorName", query.cursor.name)
    params.set("cursorID", query.cursor.id)
  }
  const qs = params.toString()
  return qs ? `/space/artifacts?${qs}` : "/space/artifacts"
}

export async function listArtifactSpace(
  query: ArtifactSpaceQueryParams,
  options?: { authority?: ApiAuthority; signal?: AbortSignal },
): Promise<ArtifactSpacePage> {
  const authority = options?.authority ?? captureApiAuthority()
  return apiJson<ArtifactSpacePage>(buildArtifactSpaceQueryPath(query), {
    authority,
    signal: options?.signal,
  })
}

/** Re-read the loaded window from the head. Publish only one coherent cursor and collection. */
export async function readArtifactSpaceWindow(
  query: ArtifactSpaceQueryParams,
  goal: number,
  options: { authority: ApiAuthority; signal: AbortSignal },
): Promise<ArtifactSpacePage> {
  let cursor: ArtifactSpaceCursor | undefined
  const items = new Map<string, ArtifactSpaceItem>()
  const seen = new Set<string>()
  for (;;) {
    options.signal.throwIfAborted()
    assertApiAuthorityCurrent(options.authority)
    const limit = Math.min(100, Math.max(1, goal - items.size))
    const page = await listArtifactSpace({ ...query, cursor, limit }, options)
    options.signal.throwIfAborted()
    for (const row of page.items) items.set(row.id, row)
    if (!page.nextCursor || items.size >= goal) return { ...page, items: [...items.values()] }
    cursor = page.nextCursor
    if (seen.has(cursor.id)) throw new TypeError("Artifact Space cursor repeated")
    seen.add(cursor.id)
  }
}

export async function getArtifactSpaceEntry(
  entryID: string,
  options?: { authority?: ApiAuthority; signal?: AbortSignal },
): Promise<ArtifactSpaceItem> {
  const authority = options?.authority ?? captureApiAuthority()
  return apiJson<ArtifactSpaceItem>(`/space/artifacts/${encodeURIComponent(entryID)}`, {
    authority,
    signal: options?.signal,
  })
}

export async function setArtifactSpacePin(
  input: { entryID: string; directory: string; pinned: boolean },
  options?: { authority?: ApiAuthority; signal?: AbortSignal },
): Promise<ArtifactSpacePinResult> {
  const authority = options?.authority ?? captureApiAuthority()
  const url = directoryScopedPath(
    `space/artifacts/${encodeURIComponent(input.entryID)}/pin`,
    input.directory,
    "setArtifactSpacePin",
  )
  return apiJson<ArtifactSpacePinResult>(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pinned: input.pinned }),
    authority,
    signal: options?.signal,
  })
}

export function mergeArtifactSpaceItems(
  existing: readonly ArtifactSpaceItem[],
  incoming: readonly ArtifactSpaceItem[],
): ArtifactSpaceItem[] {
  const seen = new Set(existing.map((item) => item.id))
  const merged = [...existing]
  for (const item of incoming) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    merged.push(item)
  }
  return merged
}

export function artifactSpaceThumbnailUrl(coverUrl: string | null): string | null {
  if (!coverUrl || !isStoredAttachmentUrl(coverUrl)) return null
  const separator = coverUrl.includes("?") ? "&" : "?"
  return `${coverUrl}${separator}variant=${SCREENSHOT_BROWSER_THUMBNAIL_VARIANT}`
}

export function artifactSpaceCategoryIcon(category: ArtifactSpaceCategory): IconName {
  switch (category) {
    case "document":
      return "file-document"
    case "presentation":
      return "presentation"
    case "spreadsheet":
      return "file-spreadsheet"
    case "chart_dashboard":
      return "usage-metrics"
    case "code_diff":
      return "file-code"
    case "interactive_app":
      return "web-search"
    case "media":
      return "file-image"
    case "screenshot":
      return "screenshots"
    case "file":
    default:
      return "files"
  }
}

export function artifactSpaceCategoryLabelKey(category: ArtifactSpaceCategory): string {
  return `space.category.${category}`
}

export function artifactSpaceOwnerKindLabelKey(ownerKind: ArtifactSpaceOwnerKind): string {
  return `space.owner.${ownerKind}`
}

export function artifactSpaceFormatBadge(item: ArtifactSpaceItem): string {
  if (item.sourceDownload?.kind === "attachment" && item.sourceDownload.filename) {
    const ext = item.sourceDownload.filename.split(".").pop()?.trim().toUpperCase()
    if (ext && ext.length <= 5 && ext !== item.sourceDownload.filename.toUpperCase()) return ext
  }
  if (item.locator.kind === "interactive") {
    const base = item.locator.renderer.split("@")[0] ?? item.locator.renderer
    return base.replace(/-/g, " ").toUpperCase()
  }
  if (item.locator.kind === "task_resource" || item.locator.kind === "session_file") {
    const filename = item.locator.kind === "task_resource" ? item.locator.path : item.locator.filename
    const ext = filename.split(".").pop()?.trim().toUpperCase()
    if (ext && ext.length <= 5 && ext !== filename.toUpperCase()) return ext
  }
  const subtype = item.rendererOrMime.split("/")[1]?.split(";")[0]?.trim().toUpperCase()
  return subtype && subtype.length <= 8 ? subtype : item.category.toUpperCase()
}

export function artifactSpaceSubtitle(item: ArtifactSpaceItem): string {
  const metricLabel = ({ kind, count }: ArtifactSpaceSubtitleMetric) => tc(`space.metric.${kind}`, count)
  return [item.subtitle, ...(item.subtitleMetrics ?? []).map(metricLabel)].filter(Boolean).join(" · ")
}

export function taskResourceLocator(item: ArtifactSpaceItem, taskID: string, locator: ArtifactSpaceTaskResourceLocatorPayload) {
  const payload = ArtifactSpaceTaskResourceLocatorPayload.parse(locator)
  const snapshot = payload.ref.snapshot
  if (snapshot.project_id !== item.projectID || snapshot.task_id !== taskID || taskID !== item.taskID)
    throw new TypeError("Artifact Space task resource owner mismatch")
  return payload
}

function downloadTarget(item: ArtifactSpaceItem): ArtifactSpaceDownloadTarget | undefined {
  const loc = item.locator
  const target = item.sourceDownload ?? (loc.kind === "session_file"
    ? { kind: "attachment", url: loc.url, filename: loc.filename, mime: loc.mime, bytes: loc.bytes, sha: loc.sha }
    : loc.kind === "task_resource"
      ? { kind: "task_resource", taskID: loc.taskID, locator: loc.locator, filename: loc.path, mime: loc.mediaType }
      : undefined)
  return target && ArtifactSpaceDownloadTarget.parse(target)
}

export async function downloadArtifactSpaceItem(
  item: ArtifactSpaceItem,
  options?: { authority?: ApiAuthority; signal?: AbortSignal },
): Promise<boolean> {
  const authority = options?.authority ?? captureApiAuthority()
  const signal = options?.signal
  const target = downloadTarget(item)
  if (!target) return false
  let blob: Blob
  if (target.kind === "attachment") {
    if (attachmentNameFromUrl(target.url)?.projectID !== item.projectID)
      throw new TypeError("Artifact Space attachment owner mismatch")
    blob = await fetchResourceAsBlob(target.url, { authority, signal })
  } else {
    const content = await loadConversationArtifactContent({
      taskID: target.taskID, locator: taskResourceLocator(item, target.taskID, target.locator),
      directory: item.directory, authority, signal,
    })
    blob = new Blob([new Uint8Array(content.bytes).buffer], { type: content.mediaType })
  }
  signal?.throwIfAborted()
  assertApiAuthorityCurrent(authority)
  return downloadBlob(blob, target.filename?.split(/[\\/]/).at(-1) || item.title)
}
