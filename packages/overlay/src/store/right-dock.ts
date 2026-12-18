import { batch, createSignal } from "solid-js"
import type { FileEditorTarget } from "../services/file-workbench"
import type { RightDockArtifactEntry } from "../services/right-dock-artifact"

export type RightDockPanel =
  | "explorer"
  | "search"
  | "terminal"
  | "diff"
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
  profileID?: string
  initialRelativeDirectory?: string
}

export type RightDockReopenPayload =
  | { kind: "panel"; panel: RightDockPanel }
  | { kind: "browser"; url?: string; taskPreview?: true }
  | { kind: "terminal"; profileID?: string; initialRelativeDirectory?: string }
  | { kind: "file"; target: FileEditorTarget }
  | { kind: "artifact"; entry: RightDockArtifactEntry }

export interface RightDockClosedTabRecord {
  id: string
  panel: RightDockPanel
  title?: string
  payload: RightDockReopenPayload
  closedAt: number
}

const MAX_CLOSED_TAB_HISTORY = 20

const WORKSPACE_SCOPED_PANELS = new Set<RightDockPanel>(["explorer", "search", "terminal", "file"])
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
const [rightDockAddMenuOpen, setRightDockAddMenuOpen] = createSignal(false)
const [rightDockOverflowMenuOpen, setRightDockOverflowMenuOpen] = createSignal(false)
const [rightDockClosedHistory, setRightDockClosedHistory] = createSignal<RightDockClosedTabRecord[]>([])

export {
  rightDockOpen,
  rightDockExpanded,
  rightDockTabs,
  rightDockActiveTabID,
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

export function isRightDockPanelOpen(panel: RightDockPanel): boolean {
  return rightDockTabs().some((tab) => tab.panel === panel)
}

export function setRightDockVisible(open: boolean): void {
  batch(() => {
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
    if (expanded) setRightDockOpen(true)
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

export function openRightDockTab(tab: RightDockTab, options?: { reveal?: boolean; activate?: boolean }): void {
  const reveal = options?.reveal ?? true
  const activate = options?.activate ?? true
  batch(() => {
    if (reveal) setRightDockOpen(true)
    setRightDockTabs((current) => {
      if (current.some((item) => item.id === tab.id)) return current
      return normalizeTabPartition([...current, tab])
    })
    if (activate) setRightDockActiveTabID(tab.id)
  })
}

export function setRightDockTabPinned(tabID: string, pinned: boolean): boolean {
  const current = rightDockTabs()
  const index = current.findIndex((tab) => tab.id === tabID)
  if (index < 0) return false
  const target = current[index]!
  if (Boolean(target.pinned) === pinned) return pinned
  return toggleRightDockTabPinned(tabID)
}

export function restoreRightDockLayout(input: {
  open: boolean
  expanded: boolean
  tabs: readonly RightDockTab[]
  activeTabID: string | null
}): void {
  const normalized = normalizeTabPartition(input.tabs)
  const validActive =
    input.activeTabID && normalized.some((tab) => tab.id === input.activeTabID)
      ? input.activeTabID
      : (normalized[0]?.id ?? null)
  batch(() => {
    setRightDockTabs(normalized)
    setRightDockActiveTabID(validActive)
    setRightDockOpen(input.open)
    setRightDockExpandedSignal(input.open && input.expanded)
    setRightDockAddMenuOpen(false)
    setRightDockOverflowMenuOpen(false)
  })
}

export function selectRightDockTab(tabID: string): boolean {
  const exists = rightDockTabs().some((tab) => tab.id === tabID)
  if (!exists) return false
  setRightDockActiveTabID(tabID)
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
  setRightDockActiveTabID(target.id)
  return target.id
}

export function selectRightDockTabByIndex(index: number): string | null {
  const tabs = rightDockTabs()
  const target = tabs[index]
  if (!target) return null
  batch(() => {
    setRightDockOpen(true)
    setRightDockActiveTabID(target.id)
  })
  return target.id
}

export function recordClosedRightDockTab(record: Omit<RightDockClosedTabRecord, "closedAt">): void {
  const next: RightDockClosedTabRecord = { ...record, closedAt: Date.now() }
  setRightDockClosedHistory((current) => [next, ...current].slice(0, MAX_CLOSED_TAB_HISTORY))
}

export function popClosedRightDockTab(): RightDockClosedTabRecord | undefined {
  const current = rightDockClosedHistory()
  if (current.length === 0) return undefined
  const [latest, ...rest] = current
  setRightDockClosedHistory(rest)
  return latest
}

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

  batch(() => {
    setRightDockTabs(remaining)
    setRightDockActiveTabID(nextSelectedID)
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
  const nextTabs = nextPinned ? [...pinned, updated, ...regular] : [...pinned, updated, ...regular]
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

export function shouldRetainRightDockTab(
  tab: RightDockTab,
  scope: "same-project" | "project-changed",
  retainProjectFiles = false,
): boolean {
  if (scope === "project-changed") {
    if (retainProjectFiles && (tab.panel === "file" || tab.panel === "explorer")) return true
    // Standalone web pages without taskPreview are host-neutral references.
    return tab.panel === "browser" && !tab.taskPreview && Boolean(tab.pinned)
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

export function reconcileRightDockForContextChange(options: {
  scope: "same-project" | "project-changed"
  retainProjectFiles?: boolean
}): RightDockTab[] {
  const removed = removeRightDockTabs(
    (tab) => !shouldRetainRightDockTab(tab, options.scope, options.retainProjectFiles),
  )
  if (rightDockTabs().length === 0) {
    setRightDockVisible(false)
  }
  return removed
}

export function resetRightDockStoreForTest(): void {
  batch(() => {
    setRightDockOpen(false)
    setRightDockExpandedSignal(false)
    setRightDockTabs([])
    setRightDockActiveTabID(null)
    setRightDockAddMenuOpen(false)
    setRightDockOverflowMenuOpen(false)
    setRightDockClosedHistory([])
  })
}
