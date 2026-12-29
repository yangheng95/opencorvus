import { batch, createSignal, type Accessor } from "solid-js"
import {
  fileExplorerFolderRequest, type FileExplorerFolderRequest, type FileListingNode,
} from "../services/file-workbench"
import { isWindowsPath } from "../utils/server-path"
import { localeTag, t } from "../utils/i18n"
import { type ExplorerSelection, type ExplorerDropStatus, type ExplorerRow } from "./FileExplorerPanel.contract"
import type { createExplorerListing } from "./FileExplorerPanel.listing"

export interface TreeActions {
  commandBusy: () => boolean
  openExplorerFile: (path: string, options?: { split?: boolean }) => void
  onSearchFocusReturn: (origin: HTMLElement, target: HTMLInputElement) => void
}

export function createTreeSignals() {
  const [selectedItems, setSelectedItems] = createSignal(new Map<string, ExplorerSelection>())
  const [selectionAnchorPath, setSelectionAnchorPath] = createSignal("")
  const [draggedItems, setDraggedItems] = createSignal<ExplorerSelection[]>([])
  const [dropTargetPath, setDropTargetPath] = createSignal<string | null>(null)
  const [dropTargetRowPath, setDropTargetRowPath] = createSignal<string | null>(null)
  const [dropStatus, setDropStatus] = createSignal<ExplorerDropStatus>("move")
  return {
    selectedItems, setSelectedItems, selectionAnchorPath, setSelectionAnchorPath, draggedItems,
    setDraggedItems, dropTargetPath, setDropTargetPath, dropTargetRowPath, setDropTargetRowPath, dropStatus,
    setDropStatus,
  }
}

export function createSelectionActions(
  listing: ReturnType<typeof createExplorerListing>,
  signals: ReturnType<typeof createTreeSignals>,
  actions: TreeActions,
  callbacks: {
    invalidateExpansion: () => void
    focusSearch: () => void
    rows: Accessor<ExplorerRow[]>
    ownsFolderReveal: (request: FileExplorerFolderRequest) => boolean
    returnFocusFromDirectoryFailure: (dismissing: (path: string) => boolean) => void
    clearExplorerDrag: () => void
    setSingleSelection: (item: ExplorerSelection) => void
    selectedItemPathSet: Accessor<Set<string>>
    selectedItemList: Accessor<ExplorerSelection[]>
    searchSelection: Accessor<{ outside: number } | undefined>
    acceptedSearchPaths: Accessor<Set<string> | undefined>
  },
) {
  const {
    childrenByPath, parentPath, directory, isPathOrDescendant, joinExplorerPath, hasRequiredRead, directoryErrors,
    setExpandedPaths, setDirectoryErrors, retireDirectoryReads, selectionFromRow, searchResults,
  } = listing
  const { selectedItems, setSelectedItems, selectionAnchorPath, setSelectionAnchorPath, draggedItems, dropTargetPath } = signals
  const {
    invalidateExpansion, focusSearch, rows, ownsFolderReveal, returnFocusFromDirectoryFailure, clearExplorerDrag,
    setSingleSelection, selectedItemPathSet, selectedItemList, searchSelection, acceptedSearchPaths,
  } = callbacks

  function directoryTarget(path: string): boolean {
    return (
      childrenByPath()
        .get(parentPath(path))
        ?.find((node) => node.path === path)?.directoryTarget === true
    )
  }

  function directChildPath(parent: string, path: string): string | undefined {
    if (path === parent || !isPathOrDescendant(path, parent)) return
    const name = path.slice(parent ? parent.length + 1 : 0).split("/")[0]
    if (!name || name === "..") return
    return joinExplorerPath(parent, name)
  }

  function reconcileDirectory(parent: string, children: ReadonlyMap<string, FileListingNode>, replaced: Set<string>) {
    reconcileDirectoryBranches(parent, children, replaced)
    reconcileDirectorySelection(parent, children, replaced)
  }

  function reconcileDirectoryBranches(parent: string, children: ReadonlyMap<string, FileListingNode>, replaced: Set<string>): void {
    const retired = (path: string) => {
      const child = directChildPath(parent, path)
      return child !== undefined && (replaced.has(child) || children.get(child)?.directoryTarget !== true)
    }
    const reveal = fileExplorerFolderRequest()
    const revealPath = reveal && ownsFolderReveal(reveal) ? reveal.path : undefined
    const windows = isWindowsPath(directory())
    const isRequiredRevealRead = (path: string) => {
      if (replaced.has(directChildPath(parent, path) ?? "")) return false
      if (revealPath === undefined || !hasRequiredRead(path)) return false
      const requested = windows ? revealPath.toLowerCase() : revealPath
      const current = windows ? path.toLowerCase() : path
      return requested === current || isPathOrDescendant(requested, current)
    }
    // An explicit reference can still be retried when the tree has no branch for it.
    const retiredFailure = (path: string) => retired(path) && (replaced.has(directChildPath(parent, path) ?? "") || !directoryErrors().get(path)?.reveal)
    returnFocusFromDirectoryFailure(retiredFailure)
    setExpandedPaths((prev) => new Set([...prev].filter((path) => !retired(path))))
    setDirectoryErrors((prev) => new Map([...prev].filter(([path]) => !retiredFailure(path))))
    retireDirectoryReads(retired, isRequiredRevealRead)
  }

  function reconcileDirectorySelection(parent: string, children: ReadonlyMap<string, FileListingNode>, replaced: Set<string>): void {
    const covered = (path: string) => directChildPath(parent, path) !== undefined
    const listedChild = (path: string) => {
      const root = directChildPath(parent, path)
      return root && !replaced.has(root) ? children.get(root) : undefined
    }
    const currentItem = (item: ExplorerSelection): ExplorerSelection | undefined => {
      if (!covered(item.path)) return item
      const child = listedChild(item.path)
      if (!child || (child.path !== item.path && !child.directoryTarget)) return undefined
      if (child.path !== item.path) return item
      if (child.entryKind !== item.entryKind || child.entryIdentity !== item.entryIdentity) return undefined
      return child.name === item.name ? item : { ...item, name: child.name }
    }
    const anchor = selectionAnchorPath()
    const anchorItem = selectedItems().get(anchor)
    setSelectedItems((previous) => {
      const next = new Map<string, ExplorerSelection>()
      let changed = false
      for (const [path, item] of previous) {
        const current = currentItem(item)
        if (current) next.set(path, current)
        if (current !== item) changed = true
      }
      return changed ? next : previous
    })
    if (anchor && covered(anchor)) {
      const child = listedChild(anchor)
      if (!child || (child.path !== anchor && !child.directoryTarget) || (anchorItem && !currentItem(anchorItem)))
        setSelectionAnchorPath("")
    }
    const dropDirectory = dropTargetPath()
    const dropChild = dropDirectory && covered(dropDirectory) ? listedChild(dropDirectory) : undefined
    if (
      draggedItems().some((item) => !currentItem(item)) ||
      (dropDirectory && covered(dropDirectory) && (!dropChild || !dropChild.directoryTarget))
    )
      clearExplorerDrag()
  }

  function isSelected(item: ExplorerSelection): boolean {
    return selectedItemPathSet().has(item.path)
  }

  function visibleSelections(): ExplorerSelection[] {
    return rows().map(selectionFromRow)
  }

  function selectRangeTo(item: ExplorerSelection): void {
    invalidateExpansion()
    const visible = visibleSelections()
    const targetIndex = visible.findIndex((entry) => entry.path === item.path)
    const anchor = selectionAnchorPath() || item.path
    const anchorIndex = visible.findIndex((entry) => entry.path === anchor)
    if (targetIndex < 0 || anchorIndex < 0) {
      setSingleSelection(item)
      return
    }
    const start = Math.min(anchorIndex, targetIndex)
    const end = Math.max(anchorIndex, targetIndex)
    setSelectedItems(new Map(visible.slice(start, end + 1).map((entry) => [entry.path, entry])))
  }

  function toggleSelection(item: ExplorerSelection): void {
    invalidateExpansion()
    setSelectedItems((prev) => {
      const next = new Map(prev)
      if (next.has(item.path)) next.delete(item.path)
      else next.set(item.path, item)
      return next
    })
    setSelectionAnchorPath(item.path)
  }

  function handleRowClick(event: MouseEvent, item: ExplorerSelection, activate: () => void): void {
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && item.type === "file") {
      event.preventDefault()
      setSingleSelection(item)
      actions.openExplorerFile(item.path, { split: true })
      return
    }
    if (event.shiftKey) {
      event.preventDefault()
      selectRangeTo(item)
      return
    }
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      toggleSelection(item)
      return
    }
    setSingleSelection(item)
    activate()
  }

  function prepareContextSelection(item: ExplorerSelection): void {
    if (selectedItemPathSet().has(item.path)) return
    setSingleSelection(item)
  }

  function contextSelectionFor(item: ExplorerSelection): ExplorerSelection[] {
    if (!selectedItemPathSet().has(item.path)) return [item]
    const visible = acceptedSearchPaths()
    if (!visible) return selectedItemList()
    const visibleSelected = selectedItemList().filter((entry) => visible.has(entry.path))
    return visibleSelected.length > 0 ? visibleSelected : [item]
  }

  function selectionCountLabel(total: number, outside: number): string {
    const numbers = new Intl.NumberFormat(localeTag())
    const count = numbers.format(total)
    return outside > 0
      ? t("explorer.selected_outside_results", { count, outside: numbers.format(outside) })
      : t("explorer.selected_count", { count })
  }

  function contextSelectionDetail(items: ExplorerSelection[]): string | undefined {
    return items.length > 1 ? selectionCountLabel(items.length, searchSelection()?.outside ?? 0) : undefined
  }

  function deselectOutsideSearchResults(): void {
    invalidateExpansion()
    const visible = acceptedSearchPaths()
    if (!visible || searchResults.loading || actions.commandBusy()) return
    const selection = selectedItems()
    const kept = new Map([...selection].filter(([path]) => visible.has(path)))
    if (kept.size === selection.size) return
    batch(() => {
      setSelectedItems(kept)
      if (!kept.has(selectionAnchorPath())) setSelectionAnchorPath([...kept.keys()].at(-1) ?? "")
    })
    focusSearch()
  }

  return {
    directoryTarget, reconcileDirectory, isSelected, handleRowClick, prepareContextSelection,
    contextSelectionFor, selectionCountLabel, contextSelectionDetail, deselectOutsideSearchResults,
  }
}
