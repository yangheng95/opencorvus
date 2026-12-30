import { batch, createSignal } from "solid-js"
import type { FileEditorTarget } from "../services/file-workbench"
import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../services/api-state"
import { projectDirectoryKey } from "../utils/project-directory"
import { isWindowsPath, normalizeProjectFilePath } from "../utils/server-path"
import { clearRightDockArtifacts, rightDockArtifactOwnedBy, type RightDockArtifactEntry } from "../services/right-dock-artifact"
import type { BrowserDockMode } from "../utils/browser-dock"
import { setRsiDockOpenState } from "./rsi-dock"

export type RightDockPanel =
  | "explorer"
  | "search"
  | "terminal"
  | "diff"
  | "problems"
  | "browser"
  | "deliveries"
  | "screenshots"
  | "requirements"
  | "goals"
  | "file"
  | "artifact"
  | "subagent"
  | "side-chat"

export interface RightDockTab {
  id: string
  panel: RightDockPanel
  pinned?: boolean
  taskPreview?: true
  initialUrl?: string
  initialBrowserMode?: BrowserDockMode
  profileID?: string
  ptyID?: string
  title?: string
  initialRelativeDirectory?: string
}

type RightDockReopenPayload =
  | { kind: "panel"; panel: RightDockPanel }
  | { kind: "browser"; url?: string; mode?: BrowserDockMode; taskPreview?: true }
  | { kind: "terminal"; profileID?: string; title?: string }
  | { kind: "file"; target: FileEditorTarget }
  | { kind: "artifact"; entry: RightDockArtifactEntry }

export interface RightDockClosedTabRecord {
  authorityRevision: number
  directory: string
  id: string
  panel: RightDockPanel
  title?: string
  payload: RightDockReopenPayload
  closedAt: number
}

const MAX_CLOSED_TAB_HISTORY = 20
export const MIN_SPLIT_RATIO = 0.25
export const MAX_SPLIT_RATIO = 0.75
export const SPLIT_RATIO_PRECISION = 1000
const DEFAULT_SPLIT_RATIO = 0.5

export function quantizeSplitRatio(ratio: number): number {
  return Math.round(ratio * SPLIT_RATIO_PRECISION) / SPLIT_RATIO_PRECISION
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, quantizeSplitRatio(ratio)))
}

const WORKSPACE_SCOPED_PANELS = new Set<RightDockPanel>(["explorer", "search", "problems", "terminal", "file"])
const CONVERSATION_REACTIVE_PANELS = new Set<RightDockPanel>([
  "diff",
  "deliveries",
  "screenshots",
  "requirements",
  "goals",
])

const [rightDockOpen, setRightDockOpen] = createSignal(false)
const [rightDockExpanded, setRightDockExpandedSignal] = createSignal(false)
const [rightDockTabs, setRightDockTabs] = createSignal<RightDockTab[]>([])
const [rightDockActiveTabID, setRightDockActiveTabID] = createSignal<string | null>(null)
const [rightDockSplitTabID, setRightDockSplitTabID] = createSignal<string | null>(null)
const [rightDockSplitRatio, setRightDockSplitRatioSignal] = createSignal<number>(DEFAULT_SPLIT_RATIO)
const [rightDockAddMenuOpen, setRightDockAddMenuOpen] = createSignal(false)
const [rightDockOverflowMenuOpen, setRightDockOverflowMenuOpen] = createSignal(false)
const [rightDockClosedHistory, setRightDockClosedHistory] = createSignal<RightDockClosedTabRecord[]>([])

// During a cross-project transition, reconcileRightDockForContextChange clears the outgoing
// project's live tabs before activeDirectory() switches to the incoming project. Track the
// outgoing project key so right-dock persistence does not overwrite its saved snapshot with [].
let suspendedPersistenceScope: { directoryKey: string; authorityRevision: number } | undefined

onAuthChange(() => {
  suspendedPersistenceScope = undefined
})

export function isRightDockPersistenceSuspendedFor(directory: string, authorityRevision: number): boolean {
  if (!suspendedPersistenceScope) return false
  const key = directory.trim() ? projectDirectoryKey(directory.trim()) : ""
  return (
    Boolean(key) &&
    suspendedPersistenceScope.directoryKey === key &&
    suspendedPersistenceScope.authorityRevision === authorityRevision
  )
}

export function clearRightDockPersistenceSuspension(): void {
  suspendedPersistenceScope = undefined
}

export {
  rightDockOpen,
  rightDockExpanded,
  rightDockTabs,
  rightDockActiveTabID,
  rightDockSplitTabID,
  rightDockSplitRatio,
  rightDockAddMenuOpen,
  rightDockOverflowMenuOpen,
  rightDockClosedHistory,
  setRightDockAddMenuOpen,
  setRightDockOverflowMenuOpen,
}

export function rightDockActiveTab(tabs = rightDockTabs()): RightDockTab | null {
  const activeID = rightDockActiveTabID()
  if (!activeID) return null
  return tabs.find((tab) => tab.id === activeID) ?? null
}

export function isRightDockTabVisible(tabID: string): boolean {
  if (!rightDockOpen()) return false
  return rightDockActiveTabID() === tabID || rightDockSplitTabID() === tabID
}

export function rightDockSplitRole(tabID: string): "primary" | "secondary" | undefined {
  const splitID = rightDockSplitTabID()
  const activeID = rightDockActiveTabID()
  if (!splitID || !activeID || splitID === activeID) return undefined
  if (tabID === activeID) return "primary"
  if (tabID === splitID) return "secondary"
  return undefined
}

export function setRightDockSplitRatio(ratio: number): void {
  setRightDockSplitRatioSignal(clampSplitRatio(ratio))
}

export function closeRightDockSplit(): void {
  setRightDockSplitTabID(null)
}

export function openRightDockSplitTab(tabID: string): boolean {
  const tabs = rightDockTabs()
  if (!tabs.some((tab) => tab.id === tabID)) return false
  const activeID = rightDockActiveTabID()
  if (activeID === tabID) {
    const other = tabs.find((tab) => tab.id !== tabID)
    if (!other) return false
    batch(() => {
      setRsiDockOpenState(false)
      setRightDockOpen(true)
      setRightDockActiveTabID(other.id)
      setRightDockSplitTabID(tabID)
    })
    return true
  }
  batch(() => {
    setRsiDockOpenState(false)
    setRightDockOpen(true)
    if (!activeID) {
      const firstOther = tabs.find((tab) => tab.id !== tabID)
      if (firstOther) setRightDockActiveTabID(firstOther.id)
    }
    setRightDockSplitTabID(tabID)
  })
  return true
}

export function swapRightDockSplitPanes(): boolean {
  const activeID = rightDockActiveTabID()
  const splitID = rightDockSplitTabID()
  if (!activeID || !splitID || activeID === splitID) return false
  batch(() => {
    setRightDockActiveTabID(splitID)
    setRightDockSplitTabID(activeID)
  })
  return true
}

export function toggleRightDockSplit(): boolean {
  if (rightDockSplitTabID()) {
    closeRightDockSplit()
    return false
  }
  const tabs = rightDockTabs()
  const activeID = rightDockActiveTabID()
  const candidates = tabs.filter((tab) => tab.id !== activeID)
  if (candidates.length === 0) return false
  const preferred =
    candidates.find((tab) => tab.panel === "terminal") ??
    candidates.find((tab) => tab.panel === "diff") ??
    candidates.find((tab) => tab.panel === "browser") ??
    candidates[candidates.length - 1]
  if (!preferred) return false
  return openRightDockSplitTab(preferred.id)
}

export function isRightDockPanelOpen(panel: RightDockPanel): boolean {
  return rightDockTabs().some((tab) => tab.panel === panel)
}

export function setRightDockVisible(open: boolean): void {
  if (open) suspendedPersistenceScope = undefined
  batch(() => {
    if (open) setRsiDockOpenState(false)
    setRightDockOpen(open)
    if (!open) {
      setRightDockExpandedSignal(false)
      setRightDockAddMenuOpen(false)
      setRightDockOverflowMenuOpen(false)
    }
  })
}

export function toggleRightDockVisible(): void {
  setRightDockVisible(!rightDockOpen())
}

export function setRightDockExpanded(expanded: boolean): void {
  batch(() => {
    if (expanded) {
      setRsiDockOpenState(false)
      setRightDockOpen(true)
    }
    setRightDockExpandedSignal(expanded)
  })
}

export function toggleRightDockExpanded(): void {
  setRightDockExpanded(!rightDockExpanded())
}

function normalizeTabPartition(tabs: readonly RightDockTab[]): RightDockTab[] {
  const pinned: RightDockTab[] = []
  const regular: RightDockTab[] = []
  for (const tab of tabs) {
    if (tab.pinned) pinned.push(tab)
    else regular.push(tab)
  }
  return [...pinned, ...regular]
}

export function openRightDockTab(tab: RightDockTab, options?: { reveal?: boolean }): void {
  suspendedPersistenceScope = undefined
  const reveal = options?.reveal ?? true
  const prevActive = rightDockActiveTabID()
  const prevSplit = rightDockSplitTabID()
  batch(() => {
    if (reveal) {
      setRsiDockOpenState(false)
      setRightDockOpen(true)
    }
    setRightDockTabs((current) => {
      if (current.some((item) => item.id === tab.id)) return current
      return normalizeTabPartition([...current, tab])
    })
    setRightDockActiveTabID(tab.id)
    if (prevSplit === tab.id) {
      setRightDockSplitTabID(prevActive && prevActive !== tab.id ? prevActive : null)
    }
  })
}

export function selectRightDockTab(tabID: string): boolean {
  const exists = rightDockTabs().some((tab) => tab.id === tabID)
  if (!exists) return false
  const prevActive = rightDockActiveTabID()
  const prevSplit = rightDockSplitTabID()
  batch(() => {
    setRightDockActiveTabID(tabID)
    if (prevSplit === tabID) {
      setRightDockSplitTabID(prevActive && prevActive !== tabID ? prevActive : null)
    }
  })
  return true
}

export function selectAdjacentRightDockTab(delta: -1 | 1): string | null {
  const tabs = rightDockTabs()
  if (tabs.length === 0) return null
  const activeID = rightDockActiveTabID()
  const currentIndex = tabs.findIndex((tab) => tab.id === activeID)
  const nextIndex =
    currentIndex < 0 ? (delta > 0 ? 0 : tabs.length - 1) : (currentIndex + delta + tabs.length) % tabs.length
  const target = tabs[nextIndex]
  if (!target) return null
  selectRightDockTab(target.id)
  return target.id
}

export function selectRightDockTabByIndex(index: number): string | null {
  const tabs = rightDockTabs()
  const target = tabs[index]
  if (!target) return null
  batch(() => {
    setRsiDockOpenState(false)
    setRightDockOpen(true)
    selectRightDockTab(target.id)
  })
  return target.id
}

export function closedTabScope(directory: string) {
  return { authorityRevision: captureApiAuthority().revision, directory: projectDirectoryKey(directory) }
}

export function ownsClosedRightDockTab(record: Omit<RightDockClosedTabRecord, "closedAt">, directory: string): boolean {
  const scope = closedTabScope(directory)
  if (record.authorityRevision !== scope.authorityRevision || record.directory !== scope.directory) return false
  const { payload } = record
  if (payload.kind === "artifact") return rightDockArtifactOwnedBy(payload.entry, directory)
  if (payload.kind === "file") {
    const { target } = payload
    return projectDirectoryKey(target.directory) === scope.directory &&
      (!target.authority || isApiAuthorityCurrent(target.authority))
  }
  return true
}

export function recordClosedRightDockTab(record: Omit<RightDockClosedTabRecord, "closedAt">, directory: string): void {
  if (!ownsClosedRightDockTab(record, directory)) return
  const next: RightDockClosedTabRecord = { ...record, closedAt: Date.now() }
  setRightDockClosedHistory((current) => [next, ...current].slice(0, MAX_CLOSED_TAB_HISTORY))
}

export function popClosedRightDockTab(directory: string): RightDockClosedTabRecord | undefined {
  const [latest, ...rest] = rightDockClosedHistory().filter((record) => ownsClosedRightDockTab(record, directory))
  setRightDockClosedHistory(rest)
  return latest
}

function closedFileDescendantSuffix(path: string, base: string, directory: string): string | null {
  const root = directory.trim()
  const normalizedBase = normalizeProjectFilePath(base, root)
  if (!normalizedBase) return null
  const normalizedPath = normalizeProjectFilePath(path, root)
  const compareBase = isWindowsPath(root) ? normalizedBase.toLowerCase() : normalizedBase
  const comparePath = isWindowsPath(root) ? normalizedPath.toLowerCase() : normalizedPath
  if (comparePath === compareBase) return ""
  if (!comparePath.startsWith(compareBase + "/")) return null
  return normalizedPath.split("/").slice(normalizedBase.split("/").length).join("/")
}

function closedFileTargetBelongsToDirectory(record: RightDockClosedTabRecord, directory: string): boolean {
  if (record.payload.kind !== "file") return false
  const { target } = record.payload
  if (target.attachment || target.sourceAbsolutePath) return false
  const scope = closedTabScope(directory)
  return (
    record.authorityRevision === scope.authorityRevision &&
    record.directory === scope.directory &&
    projectDirectoryKey(target.directory) === scope.directory
  )
}

export function remapClosedRightDockFileHistory(directory: string, previousPath: string, nextPath: string): void {
  const root = directory.trim()
  if (!root) return
  const normalizedNext = normalizeProjectFilePath(nextPath, root)
  if (!normalizedNext) return
  setRightDockClosedHistory((current) =>
    current.map((record) => {
      if (!closedFileTargetBelongsToDirectory(record, root) || record.payload.kind !== "file") return record
      const suffix = closedFileDescendantSuffix(record.payload.target.path, previousPath, root)
      if (suffix === null) return record
      const updatedPath = suffix ? `${normalizedNext}/${suffix}` : normalizedNext
      const updatedTitle = suffix === "" ? (updatedPath.split("/").at(-1) || record.title) : record.title
      return {
        ...record,
        title: updatedTitle,
        payload: {
          kind: "file",
          target: {
            ...record.payload.target,
            path: updatedPath,
          },
        },
      }
    }),
  )
}

export function retireClosedRightDockFileHistory(directory: string, deletedPath: string): void {
  const root = directory.trim()
  if (!root) return
  setRightDockClosedHistory((current) =>
    current.filter((record) => {
      if (!closedFileTargetBelongsToDirectory(record, root) || record.payload.kind !== "file") return true
      return closedFileDescendantSuffix(record.payload.target.path, deletedPath, root) === null
    }),
  )
}

export function retireRightDockArtifacts(): void {
  batch(() => {
    clearClosedRightDockHistory()
    removeRightDockTabs(tab => tab.panel === "artifact")
    clearRightDockArtifacts()
  })
}

onAuthChange(retireRightDockArtifacts)

export function clearClosedRightDockHistory(): void {
  setRightDockClosedHistory([])
}

export function removeRightDockTabs(matches: (tab: RightDockTab) => boolean): RightDockTab[] {
  const current = rightDockTabs()
  const removed: RightDockTab[] = []
  const remaining: RightDockTab[] = []
  for (const tab of current) {
    if (matches(tab)) removed.push(tab)
    else remaining.push(tab)
  }
  if (removed.length === 0) return []

  const selectedID = rightDockActiveTabID()
  let nextSelectedID = selectedID
  if (!remaining.some((tab) => tab.id === selectedID)) {
    const remainingIDs = new Set(remaining.map((tab) => tab.id))
    const selectedIndex = current.findIndex((tab) => tab.id === selectedID)
    const previousTab =
      selectedIndex < 0
        ? undefined
        : current
            .slice(0, selectedIndex)
            .reverse()
            .find((tab) => remainingIDs.has(tab.id))
    const nextTab = current.slice(Math.max(0, selectedIndex + 1)).find((tab) => remainingIDs.has(tab.id))
    nextSelectedID = previousTab?.id ?? nextTab?.id ?? null
  }

  const currentSplitID = rightDockSplitTabID()
  const nextSplitID =
    currentSplitID && currentSplitID !== nextSelectedID && remaining.some((tab) => tab.id === currentSplitID)
      ? currentSplitID
      : null

  batch(() => {
    setRightDockTabs(remaining)
    setRightDockActiveTabID(nextSelectedID)
    setRightDockSplitTabID(nextSplitID)
  })
  return removed
}

export function toggleRightDockTabPinned(tabID: string): boolean {
  const current = rightDockTabs()
  const index = current.findIndex((tab) => tab.id === tabID)
  if (index < 0) return false
  const target = current[index]!
  const nextPinned = !target.pinned
  const updated: RightDockTab = nextPinned ? { ...target, pinned: true } : { ...target, pinned: undefined }
  const withoutTarget = current.filter((tab) => tab.id !== tabID)
  const pinned = withoutTarget.filter((tab) => tab.pinned)
  const regular = withoutTarget.filter((tab) => !tab.pinned)
  const nextTabs = [...pinned, updated, ...regular]
  setRightDockTabs(nextTabs)
  return nextPinned
}

export function reorderRightDockTab(
  sourceID: string,
  targetID: string,
  position: "before" | "after" = "before",
): boolean {
  if (sourceID === targetID) return false
  const current = rightDockTabs()
  const sourceIndex = current.findIndex((tab) => tab.id === sourceID)
  const targetIndex = current.findIndex((tab) => tab.id === targetID)
  if (sourceIndex < 0 || targetIndex < 0) return false

  const source = current[sourceIndex]!
  const target = current[targetIndex]!
  const sourcePinned = Boolean(source.pinned)
  const targetPinned = Boolean(target.pinned)

  // Partition invariant: pinned tabs reorder within the pinned section; regular
  // tabs reorder within the unpinned section. Cross-partition drops clamp to
  // the nearest boundary of the source tab's own partition.
  const withoutSource = current.filter((tab) => tab.id !== sourceID)
  const pinned = withoutSource.filter((tab) => tab.pinned)
  const regular = withoutSource.filter((tab) => !tab.pinned)
  const bucket = sourcePinned ? pinned : regular

  let insertIndex: number
  if (sourcePinned !== targetPinned) {
    insertIndex = sourcePinned ? bucket.length : 0
  } else {
    const bucketTargetIndex = bucket.findIndex((tab) => tab.id === targetID)
    if (bucketTargetIndex < 0) return false
    insertIndex = position === "after" ? bucketTargetIndex + 1 : bucketTargetIndex
  }
  bucket.splice(insertIndex, 0, source)
  const next = [...pinned, ...regular]
  if (next.every((tab, idx) => tab.id === current[idx]?.id)) return false
  setRightDockTabs(next)
  return true
}

export function rightDockOtherClosableTabIDs(keepTabID: string): string[] {
  return rightDockTabs()
    .filter((tab) => tab.id !== keepTabID && !tab.pinned)
    .map((tab) => tab.id)
}

export function rightDockRightClosableTabIDs(anchorTabID: string): string[] {
  const tabs = rightDockTabs()
  const index = tabs.findIndex((tab) => tab.id === anchorTabID)
  if (index < 0) return []
  return tabs
    .slice(index + 1)
    .filter((tab) => !tab.pinned)
    .map((tab) => tab.id)
}

export function rightDockAllClosableTabIDs(): string[] {
  return rightDockTabs()
    .filter((tab) => !tab.pinned)
    .map((tab) => tab.id)
}

export function shouldCloseRemainingDockTabs(input: {
  fileTabCount: number
  fileTabsClosed: boolean
}): boolean {
  return input.fileTabCount === 0 || input.fileTabsClosed
}

export function neutralBrowserTab(tab: RightDockTab) {
  return tab.panel === "browser" && !tab.taskPreview && Boolean(tab.pinned)
}

function shouldRetainRightDockTab(
  tab: RightDockTab,
  scope: "same-project" | "project-changed",
  retainProjectFiles = false,
): boolean {
  if (scope === "project-changed") {
    if (retainProjectFiles && (tab.panel === "file" || tab.panel === "explorer")) return true
    // Standalone web pages without taskPreview are host-neutral references.
    return neutralBrowserTab(tab)
  }
  // Same-project conversation switch: keep workspace tools, conversation-reactive
  // panels (Review / Deliverables / Screenshots / Requirements / Goals), standalone
  // browser tabs, and pinned tabs; only prune session-specific ephemeral tabs.
  if (tab.panel === "artifact" || tab.panel === "subagent" || tab.panel === "side-chat") return false
  if (tab.panel === "browser" && tab.taskPreview) return Boolean(tab.pinned)
  return (
    Boolean(tab.pinned) ||
    WORKSPACE_SCOPED_PANELS.has(tab.panel) ||
    CONVERSATION_REACTIVE_PANELS.has(tab.panel) ||
    tab.panel === "browser"
  )
}

export function suspendRightDockPersistence(directory: string, authorityRevision = captureApiAuthority().revision): void {
  const key = directory.trim() ? projectDirectoryKey(directory.trim()) : ""
  if (!key) return
  suspendedPersistenceScope = { directoryKey: key, authorityRevision }
}

export function reconcileRightDockForContextChange(options: {
  scope: "same-project" | "project-changed"
  retainProjectFiles?: boolean
  fromDirectory?: string
  toDirectory?: string
}): RightDockTab[] {
  if (options.scope === "project-changed") {
    const fromKey = options.fromDirectory?.trim() ? projectDirectoryKey(options.fromDirectory.trim()) : ""
    const toKey = options.toDirectory?.trim() ? projectDirectoryKey(options.toDirectory.trim()) : ""
    if (fromKey && fromKey !== toKey) {
      suspendRightDockPersistence(options.fromDirectory!, captureApiAuthority().revision)
    }
    clearClosedRightDockHistory()
  }
  const removed = removeRightDockTabs(
    (tab) => !shouldRetainRightDockTab(tab, options.scope, options.retainProjectFiles),
  )
  if (rightDockTabs().length === 0) {
    setRightDockVisible(false)
  }
  return removed
}

export function updateRightDockTab(tabID: string, patch: Partial<Pick<RightDockTab, "pinned" | "initialUrl" | "profileID" | "ptyID" | "title">>): boolean {
  let updated = false
  setRightDockTabs((current) => {
    const next = current.map((tab) => {
      if (tab.id !== tabID) return tab
      let changed = false
      for (const [key, value] of Object.entries(patch)) {
        if (!Object.is((tab as unknown as Record<string, unknown>)[key], value)) {
          changed = true
          break
        }
      }
      if (!changed) return tab
      updated = true
      return { ...tab, ...patch }
    })
    return updated ? normalizeTabPartition(next) : current
  })
  return updated
}

export function resetRightDockStoreForTest(): void {
  suspendedPersistenceScope = undefined
  batch(() => {
    setRightDockOpen(false)
    setRightDockExpandedSignal(false)
    setRightDockTabs([])
    setRightDockActiveTabID(null)
    setRightDockSplitTabID(null)
    setRightDockSplitRatioSignal(DEFAULT_SPLIT_RATIO)
    setRightDockAddMenuOpen(false)
    setRightDockOverflowMenuOpen(false)
    setRightDockClosedHistory([])
  })
}
