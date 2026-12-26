import {
  batch, createComputed, createEffect, createMemo, createSignal, on, onCleanup, untrack, type Accessor,
} from "solid-js"
import { type VirtualizerHandle } from "virtua/solid"
import { captureApiAuthority } from "../services/api"
import { lookupExplorerGitStatus } from "../services/file-git-status"
import { boardStore } from "../store/board"
import {
  cancelFileExplorerFolderReveal, completeFileExplorerFolderRequest, fileExplorerFolderRequest,
  selectedFileTarget, type FileExplorerFolderRequest, type FileListingNode,
} from "../services/file-workbench"
import { isWindowsPath, shortestDistinctPathSuffixLengths } from "../utils/server-path"
import { projectDirectoryKey } from "../utils/project-directory"
import { localeTag, t } from "../utils/i18n"
import { virtualListPageIndex } from "../utils/virtual-list-navigation"
import { isImeKeyboardEvent } from "../utils/keyboard"
import {
  type ExplorerDirectoryFailure, type ExplorerSelection, type ExplorerDropStatus,
  type ExplorerOperationScope, type ExplorerRow, type ExplorerSearchEntry, SEARCH_LIMIT,
  type FileExplorerPanelProps,
} from "./FileExplorerPanel.contract"
import { scaledExplorerRowHeight } from "./FileExplorerPanel.entries"
import type { createExplorerListing } from "./FileExplorerPanel.listing"

interface TreeActions {
  commandBusy: () => boolean
  openExplorerFile: (path: string, options?: { split?: boolean }) => void
  onSearchFocusReturn: (origin: HTMLElement, target: HTMLInputElement) => void
}

export function createExplorerTreeSelection(
  props: FileExplorerPanelProps,
  listing: ReturnType<typeof createExplorerListing>,
  actions: TreeActions,
) {
  const {
    ownsExplorerOperation, active, currentOperationScope, parentPath, query, deferredQuery, searchResults,
    currentSearchResult, currentSearchFailure, directory, normalizeExplorerPath, childrenByPath,
    selectionFromNode, parentDirectoryPaths, setExpandedPaths, loadDirectory, rowScopeKey, searchResultKey,
    fileName, dirname, expandedPaths, loadingPaths, directoryErrors, changedOnly, gitStatusIndex,
    setDirectoryErrors, setQuery, joinExplorerPath, searchError, rootError, selectionFromRow,
    isPathOrDescendant, setChangedOnly, retireDirectoryReads, hasRequiredRead, observeScope,
  } = listing

  // Invalidate outstanding reads even if a later intent selects the same path.
  let expansionIntent = 0
  const [selectedItems, setSelectedItems] = createSignal(new Map<string, ExplorerSelection>())
  const [selectionAnchorPath, setSelectionAnchorPath] = createSignal("")
  const [draggedItems, setDraggedItems] = createSignal<ExplorerSelection[]>([])
  const [dropTargetPath, setDropTargetPath] = createSignal<string | null>(null)
  const [dropTargetRowPath, setDropTargetRowPath] = createSignal<string | null>(null)
  const [dropStatus, setDropStatus] = createSignal<ExplorerDropStatus>("move")
  const [focusedRowKey, setFocusedRowKey] = createSignal<string | null>(null)
  const rowElements = new Map<string, HTMLButtonElement>()
  let explorerElement: HTMLElement | undefined
  let listElement: HTMLDivElement | undefined
  let searchInput: HTMLInputElement | undefined
  let virtualizer: VirtualizerHandle | undefined
  let pendingFocus: { key: string; origin: Element; scope: ExplorerOperationScope; waitingForScroll: boolean } | undefined

  onCleanup(() => {
    ++expansionIntent
    pendingFocus = undefined
  })

  createEffect(() => {
    observeScope()
    active()
    ++expansionIntent
    setSelectedItems(new Map())
    setSelectionAnchorPath("")
    clearExplorerDrag()
  })

  function focusedExplorerControl(selector: string): HTMLElement | undefined {
    const control = explorerElement?.ownerDocument.activeElement?.closest<HTMLElement>(selector)
    return control && explorerElement?.contains(control) ? control : undefined
  }

  function returnFocusFromDirectoryFailure(dismissing: (path: string) => boolean): void {
    const path = focusedExplorerControl("[data-explorer-directory-error]")?.dataset.explorerDirectoryError
    if (path !== undefined && dismissing(path)) {
      searchInput?.focus({ preventScroll: true })
    }
  }

  function settleRowFocus(): void {
    const request = pendingFocus
    if (!request) return
    const element = rowElements.get(request.key)
    if (
      !ownsExplorerOperation(request.scope) || !active() || !rowByKey().has(request.key) ||
      !listElement?.clientWidth || !listElement.clientHeight || listElement.closest('[inert], [hidden], [aria-hidden="true"]') ||
      (document.activeElement !== request.origin && document.activeElement !== document.body)
    ) {
      pendingFocus = undefined
      return
    }
    if (!element?.isConnected || getComputedStyle(element).visibility !== "visible") return
    if (request.waitingForScroll) {
      const rowRect = element.getBoundingClientRect()
      const viewport = listElement.getBoundingClientRect()
      const inView = rowRect.height <= viewport.height
        ? rowRect.top >= viewport.top && rowRect.bottom <= viewport.bottom
        : rowRect.top <= viewport.top && rowRect.bottom >= viewport.bottom
      if (!rowRect.height || !inView) return
      request.waitingForScroll = false
    }
    element.focus({ preventScroll: true })
    if (document.activeElement === element) pendingFocus = undefined
  }

  function registerRowElement(row: Accessor<ExplorerRow>, element: HTMLButtonElement): void {
    const key = untrack(row).key
    rowElements.set(key, element)
    onCleanup(() => {
      if (rowElements.get(key) === element) rowElements.delete(key)
    })
    queueMicrotask(settleRowFocus)
  }

  function focusRow(row: ExplorerRow, origin: Element): void {
    const scope = currentOperationScope()
    if (!scope) return
    const index = rowKeys().indexOf(row.key)
    if (!virtualizer || index < 0) return
    const offset = virtualizer.getItemOffset(index)
    const waitingForScroll = offset < virtualizer.scrollOffset ||
      offset + virtualizer.getItemSize(index) > virtualizer.scrollOffset + virtualizer.viewportSize
    pendingFocus = { key: row.key, origin, scope, waitingForScroll }
    setFocusedRowKey(row.key)
    if (waitingForScroll) virtualizer.scrollToIndex(index, { align: "nearest" })
    queueMicrotask(settleRowFocus)
  }

  function handleRowKeyDown(event: KeyboardEvent & { currentTarget: HTMLButtonElement }, row: ExplorerRow): void {
    if (event.defaultPrevented || isImeKeyboardEvent(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const visible = rows()
    const index = visible.findIndex((entry) => entry.key === row.key)
    if (index < 0) return
    let next: ExplorerRow | undefined
    switch (event.key) {
      case "ArrowDown": next = visible[Math.min(index + 1, visible.length - 1)]; break
      case "ArrowUp": next = visible[Math.max(index - 1, 0)]; break
      case "Home": next = visible[0]; break
      case "End": next = visible.at(-1); break
      case "PageUp":
      case "PageDown": {
        if (!virtualizer) return
        const target = virtualListPageIndex(virtualizer, index, visible.length, event.key === "PageUp" ? -1 : 1)
        if (target !== index) next = visible[target]
        break
      }
      case "Escape":
        if (row.kind !== "search" || event.target !== event.currentTarget || !searchInput?.isConnected || searchInput.disabled) {
          return
        }
        searchInput.focus({ preventScroll: true })
        break
      case "ArrowRight":
        if (row.kind !== "node") return
        if (row.node.directoryTarget) {
          if (!row.expanded) toggleDirectory(row.node.path)
          else if (visible[index + 1]?.depth > row.depth) next = visible[index + 1]
        }
        break
      case "ArrowLeft":
        if (row.kind !== "node") return
        if (row.node.directoryTarget && row.expanded) toggleDirectory(row.node.path)
        else next = visible.find((entry) => entry.kind === "node" && entry.node.path === parentPath(row.node.path))
        break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    if (next) focusRow(next, event.currentTarget)
  }

  function handleSearchKeyDown(event: KeyboardEvent & { currentTarget: HTMLInputElement }): void {
    if (event.defaultPrevented || isImeKeyboardEvent(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const search = query().trim()
    if (!search || search !== deferredQuery() || searchResults.loading || !currentSearchResult() || currentSearchFailure()) return
    const visible = rows()
    const row = event.key === "ArrowDown" ? visible[0] : visible.at(-1)
    if (!row) return
    event.preventDefault()
    event.stopPropagation()
    focusRow(row, event.currentTarget)
  }

  createEffect(() => {
    const currentDirectory = directory()
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    if (!active() || !currentDirectory) return
    const scope = { directory: currentDirectory, authority, selectionEpoch }
    const intent = ++expansionIntent
    const selectedTarget = selectedFileTarget()
    if (!selectedTarget || selectedTarget.directory !== currentDirectory) return
    const selected = selectedTarget.path
    // Only a listed physical entry can become a destructive selection.
    const selectedPath = normalizeExplorerPath(selected)
    const parent = parentPath(selectedPath)
    const selection = untrack(selectedItems)
    const selectListed = () => {
      if (intent !== expansionIntent || !active() || !ownsExplorerOperation(scope) || selectedFileTarget()?.path !== selected || selectedItems() !== selection) return
      const node = childrenByPath().get(parent)?.find((item) => item.path === selectedPath)
      if (node) setSingleSelection(selectionFromNode(node))
    }
    const ancestors = parentDirectoryPaths(selected)
    setExpandedPaths((prev) => new Set([...prev, ...ancestors]))
    untrack(() => {
      for (const path of ancestors) {
        if (path !== parent) void loadDirectory(path, { scope })
      }
      void loadDirectory(parent, { scope, required: true }).then((result) => {
        if (result.status === "loaded") selectListed()
      })
    })
  })

  // Return focus before the new result window can retire the focused button.
  const displayedSearchEntries = createMemo(on(currentSearchResult, (current, previous) => {
    const entries = current?.entries.slice(0, SEARCH_LIMIT) ?? []
    if (!current || !previous || current.error || current.source !== previous.source) return entries
    const key = focusedRowKey()
    const origin = key ? rowElements.get(key) : undefined
    if (origin && origin.ownerDocument.activeElement === origin) {
      const scopeKey = rowScopeKey()
      const ownsFocusedResult = (entry: ExplorerSearchEntry) => searchResultKey(scopeKey, entry) === key
      if (previous.entries.slice(0, SEARCH_LIMIT).some(ownsFocusedResult) && !entries.some(ownsFocusedResult)) {
        searchInput?.focus({ preventScroll: true })
        if (searchInput && origin.ownerDocument.activeElement === searchInput) {
          actions.onSearchFocusReturn(origin, searchInput)
        }
      }
    }
    return entries
  }))
  const searchDirectoryHints = createMemo(() => {
    const pathsByName = new Map<string, string[]>()
    for (const { path } of displayedSearchEntries()) {
      const name = fileName(path)
      const peers = pathsByName.get(name) ?? []
      peers.push(path)
      pathsByName.set(name, peers)
    }
    const hints = new Map<string, string>()
    for (const peers of pathsByName.values()) {
      if (peers.length < 2) continue
      const parents = peers.map((path) => dirname(path).split("/").filter(Boolean))
      const lengths = shortestDistinctPathSuffixLengths(parents)
      for (const [index, path] of peers.entries()) {
        const parts = parents[index]!
        const length = lengths[index]!
        const suffix = parts.slice(-length).join("/")
        hints.set(path, length < parts.length ? `…/${suffix}` : suffix)
      }
    }
    return hints
  })
  const rows = createMemo<ExplorerRow[]>(() => {
    const scopeKey = rowScopeKey()
    const search = deferredQuery()
    if (search) {
      return displayedSearchEntries().map((entry) => ({
        kind: "search",
        key: searchResultKey(scopeKey, entry),
        entry,
        depth: 0,
      }))
    }

    const expanded = expandedPaths()
    const children = childrenByPath()
    const loading = loadingPaths()
    const errors = directoryErrors()
    const filterChanged = changedOnly()
    const gitIndex = gitStatusIndex()
    const dir = directory()
    const output: ExplorerRow[] = []
    const pushChildren = (path: string, depth: number) => {
      for (const node of children.get(path) ?? []) {
        if (filterChanged && !lookupExplorerGitStatus(gitIndex, node.path, node.directoryTarget, dir)) {
          continue
        }
        const nodeExpanded = node.directoryTarget && expanded.has(node.path)
        output.push({
          kind: "node",
          key: JSON.stringify([scopeKey, "node", node.type, node.path]),
          node,
          depth,
          expanded: nodeExpanded,
          loading: loading.has(node.path),
          error: errors.get(node.path) ?? null,
          empty: nodeExpanded && children.get(node.path)?.length === 0,
        })
        if (nodeExpanded) pushChildren(node.path, depth + 1)
      }
    }
    pushChildren("", 0)
    return output
  })

  const rowByKey = createMemo(() => new Map(rows().map((row) => [row.key, row])))
  const rowKeys = createMemo(() => rows().map((row) => row.key))
  const folderRevealVisible = () => active() && (props.folderRevealVisible?.() ?? true)

  function cancelFolderReveal(event: Event): void {
    if (event.target instanceof Element && event.target.closest("[data-explorer-directory-retry]")) return
    if (folderRevealVisible()) cancelFileExplorerFolderReveal()
  }

  function ownsFolderReveal(request: FileExplorerFolderRequest): boolean {
    return fileExplorerFolderRequest() === request && folderRevealVisible() && ownsExplorerOperation(request)
  }

  function reportFolderRevealFailure(
    request: FileExplorerFolderRequest,
    path: string,
    result: { status: "failed"; error: unknown } | { status: "loaded" },
    focusOrigin: Element = request.origin,
  ): void {
    if (!ownsFolderReveal(request)) return
    const failure: ExplorerDirectoryFailure = result.status === "failed"
      ? { error: result.error, reveal: { target: request.path } }
      : { error: undefined, reveal: { target: request.path, notListed: true } }
    setDirectoryErrors((current) => new Map(current).set(path, failure))
    queueMicrotask(() => {
      if (!ownsFolderReveal(request) || directoryErrors().get(path) !== failure ||
        focusOrigin.ownerDocument.activeElement !== focusOrigin) return
      const retry = explorerElement?.querySelector<HTMLButtonElement>(
        `[data-explorer-directory-error="${CSS.escape(path)}"] [data-explorer-directory-retry]`,
      )
      retry?.focus({ preventScroll: true })
    })
  }

  async function revealFolder(request: FileExplorerFolderRequest): Promise<void> {
    if (!ownsFolderReveal(request)) return
    pendingFocus = undefined
    const origin = request.origin
    const ownerDocument = origin.ownerDocument
    const retiringSearchOrigin = origin.matches("[data-search-result]") ||
      !!origin.closest(".file-explorer-context-menu")
    setQuery("")
    // Allow the source row or menu to unmount and the destination tab to render.
    await Promise.resolve()
    if (!ownsFolderReveal(request)) return
    let focusOrigin: Element = origin
    const focused = ownerDocument.activeElement
    const retiringOrigin = retiringSearchOrigin ||
      !!origin.closest('#rightDock [data-workbench-view][data-active="false"]')
    if (searchInput && retiringOrigin &&
      (focused === origin || (request.focusWasOnOrigin && (focused === ownerDocument.body || focused === searchInput)))) {
      searchInput.focus({ preventScroll: true })
      if (ownerDocument.activeElement === searchInput) focusOrigin = searchInput
    }
    const previous = directoryErrors()
    let remaining: Map<string, ExplorerDirectoryFailure> | undefined
    for (const [path, failure] of previous) {
      if (!failure.reveal || failure.reveal.target === request.path) continue
      remaining ??= new Map(previous)
      if (failure.reveal.notListed) remaining.delete(path)
      else remaining.set(path, { error: failure.error })
    }
    if (remaining) setDirectoryErrors(remaining)
    const ancestors = [""]
    let target: FileListingNode | undefined
    const windows = isWindowsPath(request.directory)
    for (const segment of request.path.split("/").filter(Boolean)) {
      const parent = ancestors.at(-1)!
      const result = await loadDirectory(parent, { required: true, scope: request })
      if (!ownsFolderReveal(request) || result.status === "retired") return
      if (result.status === "failed") return reportFolderRevealFailure(request, parent, result, focusOrigin)
      const expected = joinExplorerPath(parent, segment)
      target = childrenByPath().get(parent)?.find((node) => node.directoryTarget &&
        (windows ? node.path.toLowerCase() === expected.toLowerCase() : node.path === expected))
      if (!target) {
        const missing = await loadDirectory(request.path, { required: true, scope: request })
        if (missing.status !== "retired") reportFolderRevealFailure(request, request.path, missing, focusOrigin)
        return
      }
      ancestors.push(target.path)
    }
    const destination = ancestors.at(-1)!
    const result = await loadDirectory(destination, { required: true, scope: request })
    if (!ownsFolderReveal(request) || result.status === "retired") return
    if (result.status === "failed") return reportFolderRevealFailure(request, destination, result, focusOrigin)
    if (target && !directoryTarget(target.path)) return reportFolderRevealFailure(request, destination, result, focusOrigin)
    batch(() => {
      setExpandedPaths((paths) => new Set([...paths, ...ancestors]))
      if (target) setSingleSelection(selectionFromNode(target))
      else clearSelection()
    })
    if (ownerDocument.activeElement !== focusOrigin) return
    const row = target && rows().find((entry) => entry.kind === "node" && entry.node.path === target.path)
    if (row) focusRow(row, focusOrigin)
    else searchInput?.focus({ preventScroll: true })
  }

  createEffect(on([fileExplorerFolderRequest, folderRevealVisible], ([request, visible]) => {
    if (!request || !visible) return
    onCleanup(() => completeFileExplorerFolderRequest(request))
    void revealFolder(request)
      .catch((error) => reportFolderRevealFailure(request, request.path, { status: "failed", error }))
      .finally(() => completeFileExplorerFolderRequest(request))
  }))

  const focusedVirtualRows = createMemo(() => {
    const index = rowKeys().indexOf(focusedRowKey() ?? "")
    return index < 0 ? [] : [index]
  })
  createEffect(() => {
    const key = focusedRowKey()
    if (!key || rowByKey().has(key)) return
    pendingFocus = undefined
    setFocusedRowKey(null)
  })

  const explorerRowItemSize = () => scaledExplorerRowHeight()
  // Transfer focus before the render removes this feedback and its controls.
  createComputed(on(searchError, (failure, previous) => {
    if (!failure && previous && active() && focusedExplorerControl("[data-explorer-search-error]")) {
      searchInput?.focus({ preventScroll: true })
    }
  }))
  const visibleDirectoryFailurePaths = createMemo(() => {
    if (deferredQuery() || rootError()) return []
    const visibleDirectories = new Set(
      rows().flatMap((row) => (row.kind === "node" && row.expanded ? [row.node.path] : [])),
    )
    return [...directoryErrors()].flatMap(([path, failure]) =>
      path !== "" && (failure.reveal || visibleDirectories.has(path)) ? [path] : [])
  })
  const selectedItemList = createMemo(() => Array.from(selectedItems().values()))
  const selectedItemPathSet = createMemo(() => new Set(selectedItems().keys()))
  const acceptedSearchPaths = createMemo(() => {
    const search = query().trim()
    if (!search || search !== deferredQuery()) return undefined
    const result = currentSearchResult()
    if (!result || result.error) return undefined
    return new Set(rows().map((row) => selectionFromRow(row).path))
  })
  const searchSelection = createMemo(() => {
    const visible = acceptedSearchPaths()
    if (!visible) return undefined
    const selected = selectedItemList()
    const outside = selected.filter((item) => !visible.has(item.path)).length
    return outside > 0 ? { total: selected.length, outside } : undefined
  })
  createComputed(on(searchSelection, (selection, previous) => {
    if (!selection && previous && active() && focusedExplorerControl(".file-explorer-search-selection")) {
      searchInput?.focus({ preventScroll: true })
    }
  }))
  const currentFilePath = createMemo(() => {
    const target = selectedFileTarget()
    return target && target.directory === directory() ? normalizeExplorerPath(target.path) : ""
  })
  function setSingleSelection(item: ExplorerSelection): void {
    ++expansionIntent
    setSelectedItems(new Map([[item.path, item]]))
    setSelectionAnchorPath(item.path)
  }

  function clearSelection(): void {
    ++expansionIntent
    setSelectedItems(new Map())
    setSelectionAnchorPath("")
  }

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
    ++expansionIntent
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
    ++expansionIntent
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
    return selectedItemPathSet().has(item.path) ? selectedItemList() : [item]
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
    ++expansionIntent
    const visible = acceptedSearchPaths()
    if (!visible || searchResults.loading || actions.commandBusy()) return
    const selection = selectedItems()
    const kept = new Map([...selection].filter(([path]) => visible.has(path)))
    if (kept.size === selection.size) return
    batch(() => {
      setSelectedItems(kept)
      if (!kept.has(selectionAnchorPath())) setSelectionAnchorPath([...kept.keys()].at(-1) ?? "")
    })
    searchInput?.focus({ preventScroll: true })
  }

  function clearExplorerDrag(): void {
    setDraggedItems([])
    setDropTargetPath(null)
    setDropTargetRowPath(null)
    setDropStatus("move")
  }

  const toggleDirectory = (path: string) => {
    ++expansionIntent
    const normalizedPath = normalizeExplorerPath(path)
    setExpandedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(normalizedPath)) next.delete(normalizedPath)
      else next.add(normalizedPath)
      return next
    })
    void loadDirectory(normalizedPath)
  }

  function collapseAllFolders(): void {
    ++expansionIntent
    setExpandedPaths(new Set<string>([""]))
  }

  const activeProjectFilePath = createMemo(() => {
    const dir = directory()
    const target = selectedFileTarget()
    if (!dir || !target || target.attachment || target.sourceAbsolutePath) return ""
    if (projectDirectoryKey(target.directory) !== projectDirectoryKey(dir)) return ""
    return normalizeExplorerPath(target.path)
  })

  async function locateActiveFile(origin: HTMLButtonElement): Promise<void> {
    const targetPath = activeProjectFilePath()
    const scope = currentOperationScope()
    if (!targetPath || !scope) return
    setQuery("")
    if (changedOnly() && !lookupExplorerGitStatus(gitStatusIndex(), targetPath, false, scope.directory)) {
      setChangedOnly(false)
    }
    const intent = ++expansionIntent
    const owns = () => intent === expansionIntent && active() && ownsExplorerOperation(scope) &&
      activeProjectFilePath() === targetPath && !query()
    const ancestors = parentDirectoryPaths(targetPath)
    for (const dirPath of ancestors) {
      const result = await loadDirectory(dirPath, { required: true, scope })
      if (!owns() || result.status !== "loaded") return
    }
    const windows = isWindowsPath(scope.directory)
    const parent = parentPath(targetPath)
    const matchNode = childrenByPath()
      .get(parent)
      ?.find((node) => (windows ? node.path.toLowerCase() === targetPath.toLowerCase() : node.path === targetPath))
    batch(() => {
      setExpandedPaths((paths) => new Set([...paths, ...ancestors]))
      if (matchNode) setSingleSelection(selectionFromNode(matchNode))
    })
    if (!matchNode) return
    const row = rows().find((entry) => entry.kind === "node" && entry.node.path === matchNode.path)
    if (row) focusRow(row, origin)
  }

  function toggleChangedOnlyFilter(): void {
    const intent = ++expansionIntent
    const next = !changedOnly()
    setChangedOnly(next)
    if (next) {
      setQuery("")
      const scope = currentOperationScope()
      if (!scope) return
      const owns = () => intent === expansionIntent && active() && changedOnly() && !query() && ownsExplorerOperation(scope)
      const index = gitStatusIndex()
      const dirsToExpand = Array.from(index.directoryStatusByKey.keys()).slice(0, 40)
      if (dirsToExpand.length > 0) {
        void (async () => {
          const loadedDirs: string[] = [""]
          for (const dirKey of dirsToExpand) {
            const segments = dirKey.split("/").filter(Boolean)
            let parent = ""
            for (const seg of segments) {
              const res = await loadDirectory(parent, { required: true, scope })
              if (!owns() || res.status !== "loaded") return
              const expected = joinExplorerPath(parent, seg)
              const windows = isWindowsPath(scope.directory)
              const match = childrenByPath()
                .get(parent)
                ?.find((n) => n.directoryTarget && (windows ? n.path.toLowerCase() === expected.toLowerCase() : n.path === expected))
              if (!match) break
              parent = match.path
              loadedDirs.push(parent)
            }
            if (parent) {
              const result = await loadDirectory(parent, { required: true, scope })
              if (!owns() || result.status !== "loaded") return
            }
          }
          setExpandedPaths((prev) => new Set([...prev, ...loadedDirs]))
        })()
      }
    }
  }

  const hasExpandedSubfolders = createMemo(() => expandedPaths().size > 1)

  const refs = {
    get explorerElement() { return explorerElement },
    set explorerElement(value: typeof explorerElement) { explorerElement = value },
    get listElement() { return listElement },
    set listElement(value: typeof listElement) { listElement = value },
    get searchInput() { return searchInput },
    set searchInput(value: typeof searchInput) { searchInput = value },
    get virtualizer() { return virtualizer },
    set virtualizer(value: typeof virtualizer) { virtualizer = value },
    get pendingFocus() { return pendingFocus },
    set pendingFocus(value: typeof pendingFocus) { pendingFocus = value },
  }

  return {
    settleRowFocus, draggedItems, setDropTargetPath, dropTargetPath, dropTargetRowPath, setDropTargetRowPath,
    dropStatus, setFocusedRowKey, rowElements, registerRowElement, handleRowKeyDown, handleSearchKeyDown,
    searchDirectoryHints, rows, rowByKey, rowKeys, cancelFolderReveal, focusedVirtualRows,
    explorerRowItemSize, visibleDirectoryFailurePaths, selectedItemList, searchSelection, currentFilePath,
    setSingleSelection, isSelected, handleRowClick, prepareContextSelection, contextSelectionFor,
    selectionCountLabel, contextSelectionDetail, deselectOutsideSearchResults, clearExplorerDrag,
    toggleDirectory, collapseAllFolders, activeProjectFilePath, locateActiveFile, toggleChangedOnlyFilter,
    hasExpandedSubfolders, directoryTarget, setDraggedItems, setDropStatus, folderRevealVisible,
    setSelectedItems: (items: Map<string, ExplorerSelection>) => {
      ++expansionIntent
      setSelectedItems(items)
    },
    setSelectionAnchorPath, focusRow, clearSelection, returnFocusFromDirectoryFailure,
    reconcileDirectory, refs,
  }
}
