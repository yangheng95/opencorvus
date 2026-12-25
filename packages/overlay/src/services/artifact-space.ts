import { createSignal } from "solid-js"
import {
  SCREENSHOT_BROWSER_THUMBNAIL_VARIANT,
  type ArtifactSpaceCategory,
  type ArtifactSpaceCursor,
  type ArtifactSpaceItem,
  type ArtifactSpaceOwnerKind,
  type ArtifactSpacePage,
  type ArtifactSpacePinResult,
  type ArtifactSpaceSort,
  type ArtifactSpaceSourceKind,
} from "@opencorvus-ai/transport-protocol"
import { apiJson, captureApiAuthority, fetchResourceAsBlob, type ApiAuthority } from "./api"
import { loadConversationArtifactContent, type ArtifactReadLocator } from "./conversation-artifact"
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

export { artifactSpaceRefreshToken, pendingArtifactSpaceIntent, setPendingArtifactSpaceIntent }

export function bumpArtifactSpaceRefresh(): void {
  setArtifactSpaceRefreshToken((value) => value + 1)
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

export async function downloadArtifactSpaceItem(
  item: ArtifactSpaceItem,
  options?: { authority?: ApiAuthority; signal?: AbortSignal },
): Promise<boolean> {
  const authority = options?.authority ?? captureApiAuthority()
  const target = item.sourceDownload
  if (target?.kind === "attachment") {
    const blob = await fetchResourceAsBlob(target.url, { authority, signal: options?.signal })
    const filename = target.filename || item.title
    return downloadBlob(blob, filename)
  }
  if (target?.kind === "task_resource") {
    const content = await loadConversationArtifactContent({
      taskID: target.taskID,
      locator: target.locator as ArtifactReadLocator,
      directory: item.directory,
      authority,
      signal: options?.signal,
    })
    const filename = target.filename.split(/[\\/]/).at(-1) || item.title
    return downloadBlob(new Blob([new Uint8Array(content.bytes).buffer], { type: content.mediaType }), filename)
  }
  if (item.locator.kind === "session_file") {
    const blob = await fetchResourceAsBlob(item.locator.url, { authority, signal: options?.signal })
    return downloadBlob(blob, item.locator.filename || item.title)
  }
  if (item.locator.kind === "task_resource") {
    const content = await loadConversationArtifactContent({
      taskID: item.locator.taskID,
      locator: item.locator.locator as ArtifactReadLocator,
      directory: item.directory,
      authority,
      signal: options?.signal,
    })
    const filename = item.locator.path.split(/[\\/]/).at(-1) || item.title
    return downloadBlob(new Blob([new Uint8Array(content.bytes).buffer], { type: content.mediaType }), filename)
  }
  return false
}
