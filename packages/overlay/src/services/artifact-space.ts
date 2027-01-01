import { createSignal } from "solid-js"
import {
  SCREENSHOT_BROWSER_THUMBNAIL_VARIANT,
  ArtifactSpaceDownloadTarget,
  ArtifactSpaceTaskResourceLocatorPayload,
  artifactSpaceRemovalScope,
  attachmentNameFromUrl,
  type ArtifactSpaceRemovalHint,
  type ArtifactSpaceSubtitleMetric,
  type ArtifactSpaceCategory,
  type ArtifactSpaceCursor,
  type ArtifactSpaceFacets,
  type ArtifactSpaceItem,
  type ArtifactSpaceOwnerKind,
  type ArtifactSpacePage,
  type ArtifactSpacePinResult,
  type ArtifactSpaceSort,
  type ArtifactSpaceSourceKind,
} from "@opencorvus-ai/transport-protocol"
import { localeTag, t, tc } from "../utils/i18n"
import { formatLocalizedSessionTitle } from "../utils/session-title"
import { apiJson, onAuthChange, assertApiAuthorityCurrent, captureApiAuthority, fetchResourceAsBlob, type ApiAuthority } from "./api"
import { loadConversationArtifactContent } from "./conversation-artifact"
import { downloadBlob } from "./file-download"
import { directoryScopedPath } from "./task-path"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import {
  isImplicitProjectDirectory,
  projectDirectoryHints,
  projectDirectoryKey,
  projectDirectoryLabel,
  projectLedgerDisplayName,
  projectNameWithDirectoryHint,
} from "../utils/project-directory"
import type { IconName } from "../components/ui/Icon"
import type { ArtifactSpaceLayout } from "./workspace-location"

export type {
  ArtifactSpaceRemovalHint,
  ArtifactSpaceCategory,
  ArtifactSpaceItem,
  ArtifactSpaceOwnerKind,
  ArtifactSpacePage,
  ArtifactSpacePinResult,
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
  category?: ArtifactSpaceCategory | "all"
  ownerKind?: ArtifactSpaceOwnerKind | "all"
  pinnedOnly?: boolean
  includeArchived?: boolean
  includeForkCopies?: boolean
  sort?: ArtifactSpaceSort
  layout?: ArtifactSpaceLayout
  entryID?: string
  search?: string
  resetFilters?: boolean
}

export function matchesArtifactSpaceRemoval(item: ArtifactSpaceItem, hint: ArtifactSpaceRemovalHint): boolean {
  if (hint.projectID && item.projectID !== hint.projectID) return false
  const scope = artifactSpaceRemovalScope(hint)
  if (scope === "invalidate") return false
  if (scope === "project") return true
  if (hint.directory && !sameSpaceDirectory(item.directory, hint.directory)) return false
  if (hint.sessionID && item.sessionID !== hint.sessionID &&
    !(item.ownerKind !== "task" && item.ownerID === hint.sessionID)) return false
  if (hint.taskID && item.taskID !== hint.taskID &&
    !(item.ownerKind === "task" && item.ownerID === hint.taskID)) return false
  switch (scope) {
    case "entry": return item.id === hint.entryID
    case "artifact": return item.locator.kind === "interactive" && item.locator.artifactID === hint.artifactID
    case "owner": return true
  }
}

export function sameSpaceDirectory(a: string | undefined, b: string | undefined): boolean {
  const left = a?.trim() ?? ""
  const right = b?.trim() ?? ""
  if (!left || !right) return left === right
  return projectDirectoryKey(left) === projectDirectoryKey(right)
}

export const EMPTY_ARTIFACT_SPACE_FACETS: ArtifactSpaceFacets = {
  total: 0,
  pinned: 0,
  screenshots: 0,
  byCategory: {
    document: 0,
    presentation: 0,
    spreadsheet: 0,
    chart_dashboard: 0,
    code_diff: 0,
    interactive_app: 0,
    media: 0,
    file: 0,
    screenshot: 0,
  },
  projects: [],
}

export function hasRestrictiveSpaceFilters(query: ArtifactSpaceQueryParams): boolean {
  return Boolean(query.search?.trim() || query.directory?.trim() || query.projectID || query.category ||
    query.ownerKind || query.sourceKind || query.pinnedOnly)
}

export function artifactSpaceReadState(itemCount: number, loading: boolean, error: unknown) {
  if (itemCount > 0) return "items"
  if (error != null) return "unavailable"
  return loading ? "loading" : "empty"
}

export interface ArtifactSpaceEmptyState {
  titleKey: string
  descKey: string
  action: "clear_filters" | "include_archived" | "none"
}

/**
 * Derive Artifact Space empty-state copy and primary recovery action from the
 * actual queried scope so excluding archived conversations by default never
 * claims the entire library is empty without offering archived visibility.
 */
export function resolveArtifactSpaceEmptyState(input: {
  hasActiveFilters: boolean
  includeArchived: boolean
}): ArtifactSpaceEmptyState {
  if (input.hasActiveFilters) {
    return {
      titleKey: "space.empty.filtered_title",
      descKey: "space.empty.filtered_desc",
      action: "clear_filters",
    }
  }
  if (!input.includeArchived) {
    return {
      titleKey: "space.empty.active_title",
      descKey: "space.empty.active_desc",
      action: "include_archived",
    }
  }
  return {
    titleKey: "space.empty.title",
    descKey: "space.empty.desc",
    action: "none",
  }
}

export interface ArtifactSpaceProjectOption {
  value: string
  label: string
}

/**
 * Single authoritative display name for a project or workspace inside Artifact
 * Space, matching the sidebar's `Workspace <suffix>` projection for implicit
 * default workspaces while preserving custom project names.
 */
export function artifactSpaceProjectDisplayName(directory: string, rawName?: string | null): string {
  const trimmedDir = directory.trim()
  const trimmedName = rawName?.trim() || ""
  const fallbackSegment = trimmedDir ? projectDirectoryLabel(trimmedDir, trimmedDir).name : ""
  if (trimmedName && (!isImplicitProjectDirectory(trimmedDir) || trimmedName !== fallbackSegment)) {
    return trimmedName
  }
  return projectLedgerDisplayName({
    directory: trimmedDir,
    unknownName: trimmedName || trimmedDir || t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project_row"),
  })
}

export function buildArtifactSpaceProjectOptions(input: {
  facetProjects: ArtifactSpaceFacets["projects"]
  projectDirectories: readonly string[]
  activeDirectory: string
}): ArtifactSpaceProjectOption[] {
  const activeDir = input.activeDirectory.trim()
  const activeKey = activeDir ? projectDirectoryKey(activeDir) : ""
  const byKey = new Map<string, { directory: string; label: string; count?: number; current: boolean }>()
  for (const facet of input.facetProjects) {
    const key = projectDirectoryKey(facet.directory)
    byKey.set(key, {
      directory: facet.directory,
      label: artifactSpaceProjectDisplayName(facet.directory, facet.name),
      count: facet.count,
      current: key === activeKey,
    })
  }
  for (const dir of [activeDir, ...input.projectDirectories]) {
    const trimmed = dir.trim()
    if (!trimmed) continue
    const key = projectDirectoryKey(trimmed)
    if (byKey.has(key)) continue
    byKey.set(key, {
      directory: trimmed,
      label: artifactSpaceProjectDisplayName(trimmed),
      current: key === activeKey,
    })
  }
  const list = [...byKey.values()].sort(
    (a, b) => Number(b.current) - Number(a.current) || (b.count ?? 0) - (a.count ?? 0) || a.label.localeCompare(b.label),
  )
  const hints = projectDirectoryHints(list.map((entry) => ({ directory: entry.directory, name: entry.label })))
  return [
    { value: "", label: t("space.filter.all_projects") },
    ...list.map((entry) => {
      const disambiguated = projectNameWithDirectoryHint(entry.label, hints.get(entry.directory))
      const base = entry.current ? t("space.filter.current_project", { name: disambiguated }) : disambiguated
      return {
        value: entry.directory,
        label: entry.count !== undefined ? `${base} (${entry.count.toLocaleString(localeTag())})` : base,
      }
    }),
  ]
}

const [artifactSpaceRefresh, setArtifactSpaceRefresh] = createSignal<{ removal?: ArtifactSpaceRemovalHint }>()
const [pendingArtifactSpaceIntent, setPendingArtifactSpaceIntent] = createSignal<ArtifactSpaceNavigationIntent | null>(
  null,
)

onAuthChange(() => {
  setPendingArtifactSpaceIntent(null)
  setArtifactSpaceRefresh(undefined)
})

export { artifactSpaceRefresh, pendingArtifactSpaceIntent, setPendingArtifactSpaceIntent }

export function bumpArtifactSpaceRefresh(removal?: ArtifactSpaceRemovalHint): void {
  setArtifactSpaceRefresh({ removal })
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
  const entry = await apiJson<ArtifactSpaceItem>(`/space/artifacts/${encodeURIComponent(entryID)}`, {
    authority,
    signal: options?.signal,
  })
  options?.signal?.throwIfAborted()
  assertApiAuthorityCurrent(authority)
  if (entry.id !== entryID) throw new TypeError("Artifact Space detail identity mismatch")
  return entry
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
  if (ownerKind === "mission") return "work_ledger.kind.mission"
  return `space.owner.${ownerKind}`
}

export function artifactSpaceForkCopyLabel(item: ArtifactSpaceItem): string | null {
  if (!item.isForkCopy) return null
  return item.sessionID && item.sessionID !== item.ownerID ? t("side_chat.title") : t("chat.git.branch")
}

export function artifactSpaceActionSubject(item: ArtifactSpaceItem): string {
  const ownerTitle = formatLocalizedSessionTitle(item.ownerTitle)
  const qualifiers = [
    artifactSpaceForkCopyLabel(item),
    ownerTitle === item.title ? null : ownerTitle,
    item.archived !== null ? t("space.badge.archived") : null,
    item.disambiguator ? artifactSpaceSubtitle(item) : null,
    item.disambiguator,
  ].filter(Boolean)
  return qualifiers.length ? `${item.title} (${qualifiers.join(" · ")})` : item.title
}

const KNOWN_INTERACTIVE_RENDERERS = new Set([
  "document@1",
  "table@1",
  "candlestick@1",
  "chart@1",
  "diagram@1",
  "code@1",
  "diff@1",
  "media@1",
  "file-preview@1",
  "map@1",
  "notebook@1",
  "presentation@1",
  "spreadsheet@1",
  "dashboard@1",
  "timeline@1",
  "network@1",
  "tree@1",
  "terminal@1",
  "model-3d@1",
  "mcp-app@1",
])

const REDUNDANT_CATEGORY_RENDERERS: Readonly<Partial<Record<ArtifactSpaceCategory, ReadonlySet<string>>>> = {
  document: new Set(["document@1"]),
  presentation: new Set(["presentation@1"]),
  spreadsheet: new Set(["spreadsheet@1"]),
  media: new Set(["media@1"]),
}

/** Decide whether the format badge only repeats the primary category semantically,
 *  independently of locale string coincidences (e.g. English "Documents" vs "Document"). */
export function artifactSpaceFormatBadgeRedundant(item: ArtifactSpaceItem): boolean {
  if (item.sourceDownload?.kind === "attachment" && item.sourceDownload.filename) {
    const ext = item.sourceDownload.filename.split(".").pop()?.trim().toUpperCase()
    if (ext && ext.length <= 5 && ext !== item.sourceDownload.filename.toUpperCase()) return false
  }
  if (item.locator.kind === "interactive") {
    return Boolean(REDUNDANT_CATEGORY_RENDERERS[item.category]?.has(item.locator.renderer))
  }
  return false
}

export function artifactSpaceFormatBadge(item: ArtifactSpaceItem): string {
  if (item.sourceDownload?.kind === "attachment" && item.sourceDownload.filename) {
    const ext = item.sourceDownload.filename.split(".").pop()?.trim().toUpperCase()
    if (ext && ext.length <= 5 && ext !== item.sourceDownload.filename.toUpperCase()) return ext
  }
  if (item.locator.kind === "interactive") {
    if (KNOWN_INTERACTIVE_RENDERERS.has(item.locator.renderer)) {
      return t(`artifact.kind.${item.locator.renderer}`)
    }
    return t(artifactSpaceCategoryLabelKey(item.category))
  }
  if (item.locator.kind === "task_resource" || item.locator.kind === "session_file") {
    const filename = item.locator.kind === "task_resource" ? item.locator.path : item.locator.filename
    const ext = filename.split(".").pop()?.trim().toUpperCase()
    if (ext && ext.length <= 5 && ext !== filename.toUpperCase()) return ext
  }
  const subtype = item.rendererOrMime.split("/")[1]?.split(";")[0]?.trim().toUpperCase()
  return subtype && subtype.length <= 8 ? subtype : t(artifactSpaceCategoryLabelKey(item.category))
}

export function artifactSpaceSubtitle(item: ArtifactSpaceItem): string {
  const metricLabel = ({ kind, count }: ArtifactSpaceSubtitleMetric) => tc(`space.metric.${kind}`, count)
  return [item.subtitle, ...(item.subtitleMetrics ?? []).map(metricLabel)].filter(Boolean).join(" · ")
}

type TaskResourceOwner = Pick<ArtifactSpaceItem, "projectID" | "taskID" | "directory">

export function taskResourceLocator(item: TaskResourceOwner, taskID: string, locator: ArtifactSpaceTaskResourceLocatorPayload) {
  const payload = ArtifactSpaceTaskResourceLocatorPayload.parse(locator)
  const snapshot = payload.ref.snapshot
  if (snapshot.project_id !== item.projectID || snapshot.task_id !== taskID || taskID !== item.taskID)
    throw new TypeError("Artifact Space task resource owner mismatch")
  return payload
}

export async function loadArtifactSpaceTaskFile(
  item: TaskResourceOwner,
  target: { taskID: string; locator: ArtifactSpaceTaskResourceLocatorPayload },
  options?: { authority?: ApiAuthority; signal?: AbortSignal },
): Promise<File> {
  const locator = taskResourceLocator(item, target.taskID, target.locator)
  const content = await loadConversationArtifactContent({
    taskID: target.taskID, locator, directory: item.directory, ...options,
  })
  options?.signal?.throwIfAborted()
  return new File([new Uint8Array(content.bytes).buffer], locator.ref.path.split("/").at(-1)!, { type: content.mediaType })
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
    blob = await loadArtifactSpaceTaskFile(item, target, { authority, signal })
  }
  signal?.throwIfAborted()
  assertApiAuthorityCurrent(authority)
  return downloadBlob(blob, target.filename?.split(/[\\/]/).at(-1) || item.title)
}

/**
 * Determine whether an inner ArtifactFrame should expose its own fullscreen
 * workspace toggle. When hosted inside Artifact Space Inspector, the inspector
 * header already owns maximize/restore so nested popovers are suppressed.
 */
export function isArtifactFrameExpandable(input: {
  propExpandable?: boolean
  hostedInSpaceInspector?: boolean
}): boolean {
  return input.propExpandable !== false && !input.hostedInSpaceInspector
}
