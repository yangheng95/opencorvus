import { replacedDirectories } from "../services/file-workbench"
import {
  batch, createComputed, createDeferred, createEffect, createMemo, createResource, createSignal, on, onCleanup,
  untrack, type Accessor,
} from "solid-js"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { dialogOpeningFocusTarget } from "./ui/Dialog"
import { type VirtualizerHandle, type CustomItemComponentProps } from "virtua/solid"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { createVisibilityInterval } from "../utils/visibility-interval"
import {
  EMPTY_PROJECT_GIT_STATUS, indexProjectGitStatus, loadProjectGitStatus, lookupExplorerGitStatus,
  type ProjectGitStatusIndex,
} from "../services/file-git-status"
import { boardStore } from "../store/board"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { workLedgerProject } from "../services/work-ledger"
import { showAppDialog } from "../services/app-dialog"
import {
  cancelFileExplorerFolderReveal, collectFileRefreshReceipts, completeFileExplorerFolderRequest, copyFileItem,
  fileEditorReserved, fileExplorerFolderRequest, fileWorkbenchRevision, FileEditorAdmissionError, createFileItem,
  deleteFileItem, loadFileDirectory, moveFileItem, openFileEditor, requestFileExplorerFolder, selectedFileTarget,
  uploadDroppedFiles, type FileCopyResult, type FileDeleteResult, type FileExplorerFolderRequest,
  type FileMoveResult, type FileNode, type FileListingNode, type FileRefreshReceipt, type FileRefreshState,
  type FileRefreshTarget,
} from "../services/file-workbench"
import {
  isWindowsPath, normalizeProjectFilePath, parentProjectPath, projectFileLocation, shortestDistinctPathSuffixLengths,
} from "../utils/server-path"
import { projectDirectoryKey, projectDisplayName } from "../utils/project-directory"
import { localeTag, t } from "../utils/i18n"
import { virtualListPageIndex } from "../utils/virtual-list-navigation"
import {
  type ExplorerDirectoryFailure, type ExplorerFeedback, type ExplorerSelection, type ExplorerDropStatus,
  type FileMutationOperation, type ExplorerOperationScope, type ExplorerRow, type ExplorerDirectoryReadState,
  GIT_STATUS_REFRESH_DEBOUNCE_MS, INITIAL_DIRECTORY_LOAD_DELAY_MS, type ExplorerRefreshTarget,
  DIRECTORY_REFRESH_CONCURRENCY, ACTIVE_DIRECTORY_REFRESH_INTERVAL_MS, type ExplorerSearchEntry,
  type ExplorerFailure, SEARCH_LIMIT, type ExplorerValidation, EXPLORER_SELECTION_MIME, type FileMutationKind,
  type ExplorerOutcome, type FileExplorerPanelProps,
} from "./FileExplorerPanel.contract"
import { createExplorerPaths } from "./FileExplorerPanel.paths"
import {
  searchExplorerEntries, scaledExplorerRowHeight, dragHasFiles, dataTransferFiles,
} from "./FileExplorerPanel.entries"
import { explorerDirectoryDisplayPath, fileErrorSummary } from "./FileExplorerPanel.feedback"

export function createFileExplorerPanelController(props: FileExplorerPanelProps) {
  const [query, setQuery] = createSignal("")
  const deferredSearch = createDeferred(() => query().trim())
  const deferredQuery = createMemo(() => query().trim() && deferredSearch())
  const [expandedPaths, setExpandedPaths] = createSignal(new Set<string>([""]))
  const [changedOnly, setChangedOnly] = createSignal(false)
  const [childrenByPath, setChildrenByPath] = createSignal(new Map<string, FileListingNode[]>())
  const [gitStatusIndex, setGitStatusIndex] = createSignal<ProjectGitStatusIndex>(EMPTY_PROJECT_GIT_STATUS)
  const [loadingPaths, setLoadingPaths] = createSignal(new Set<string>())
  const [directoryErrors, setDirectoryErrors] = createSignal(new Map<string, ExplorerDirectoryFailure>())
  const [uploadOperation, setUploadOperation] = createSignal<{ token: number; directory: string } | null>(null)
  const [uploadFeedback, setUploadFeedback] = createSignal<ExplorerFeedback | null>(null)
  const [selectedItems, setSelectedItems] = createSignal(new Map<string, ExplorerSelection>())
  const [selectionAnchorPath, setSelectionAnchorPath] = createSignal("")
  const [draggedItems, setDraggedItems] = createSignal<ExplorerSelection[]>([])
  const [dropTargetPath, setDropTargetPath] = createSignal<string | null>(null)
  const [dropTargetRowPath, setDropTargetRowPath] = createSignal<string | null>(null)
  const [dropStatus, setDropStatus] = createSignal<ExplorerDropStatus>("move")
  const [mutationOperation, setMutationOperation] = createSignal<FileMutationOperation | null>(null)
  const [mutationFeedback, setMutationFeedback] = createSignal<ExplorerFeedback | null>(null)
  const [copyPath, setCopyPath] = createSignal<{ text: string; relative: boolean }>()
  const pathClipboard = createClipboardCopy({
    text: () => copyPath()?.text ?? "",
    label: () => t(copyPath()?.relative ? "explorer.copy_relative_path" : "explorer.copy_full_path"),
    diagnosticID: "explorer-path",
  })
  const pathCopyFeedback = () => pathClipboard.copied() || pathClipboard.failure()
  const active = createMemo(() => props.active?.() ?? true)
  const directory = createMemo(() => (props.directory ? props.directory().trim() : ""))
  const projectName = () => projectDisplayName({
    directory: directory(),
    customName: workLedgerProject(directory())?.title,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project"),
  })
  const [focusedRowKey, setFocusedRowKey] = createSignal<string | null>(null)
  const rowElements = new Map<string, HTMLButtonElement>()
  let explorerElement: HTMLElement | undefined
  let listElement: HTMLDivElement | undefined
  let searchInput: HTMLInputElement | undefined
  let virtualizer: VirtualizerHandle | undefined
  let pendingFocus: { key: string; origin: Element; scope: ExplorerOperationScope; waitingForScroll: boolean } | undefined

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

  function ExplorerVirtualItem(props: CustomItemComponentProps) {
    const setRef = (node: HTMLDivElement) => {
      if (typeof props.ref === "function") props.ref(node)
    }
    createEffect(() => {
      // Virtua hides newly mounted items until their real size is measured.
      // Its style publication, not mounting alone, makes that row focusable.
      props.style
      queueMicrotask(settleRowFocus)
    })
    return (
      <div ref={setRef} class="file-explorer-virtual-item" style={props.style}>
        {props.children}
      </div>
    )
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
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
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
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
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

  const {
    normalizeExplorerPath, validateTransferDestination, validateEntryName, joinExplorerPath, parentPath,
    parentDirectoryPaths, fileName, copyNameSuggestion, dirname, isPathOrDescendant, replacePathPrefix,
    selectionFromNode, selectionFromRow,
  } = createExplorerPaths(directory)

  const uploading = createMemo(() => uploadOperation()?.directory === directory())
  let disposed = false
  let gitStatusSequence = 0
  let gitStatusController: AbortController | undefined
  let gitStatusRefreshTimer: number | undefined
  function cancelGitStatusRefresh(): void {
    if (gitStatusRefreshTimer !== undefined) {
      window.clearTimeout(gitStatusRefreshTimer)
      gitStatusRefreshTimer = undefined
    }
    gitStatusController?.abort()
    gitStatusController = undefined
  }
  onCleanup(() => {
    disposed = true
    cancelGitStatusRefresh()
  })
  let uploadOperationSequence = 0
  let mutationOperationSequence = 0
  let uploadInputRef: HTMLInputElement | undefined
  let uploadInputTargetDir = ""
  let uploadInputScope: ExplorerOperationScope | null = null
  const directoryLoadTokens = new Map<string, AbortController>()
  const requiredDirectoryLoadTokens = new Map<string, AbortController>()

  function cancelDirectoryRead(reads: Map<string, AbortController>, path: string) {
    reads.get(path)?.abort()
    reads.delete(path)
  }
  function cancelDirectoryReads() {
    for (const reads of [directoryLoadTokens, requiredDirectoryLoadTokens]) {
      for (const controller of reads.values()) controller.abort()
      reads.clear()
    }
  }
  onCleanup(cancelDirectoryReads)

  createEffect(() => {
    directory()
    captureApiAuthority()
    boardStore.selectEpoch
    setQuery("")
    setChangedOnly(false)
    setExpandedPaths(new Set<string>([""]))
    setMutationOperation(null)
    setMutationFeedback(null)
    setCopyPath(undefined)
    mutationOperationSequence += 1
  })

  function currentOperationScope(): ExplorerOperationScope | null {
    const projectDirectory = directory().trim()
    return projectDirectory
      ? { directory: projectDirectory, authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch }
      : null
  }

  function ownsExplorerOperation(scope: ExplorerOperationScope): boolean {
    return (
      !disposed &&
      scope.selectionEpoch === boardStore.selectEpoch &&
      !!scope.authority &&
      isApiAuthorityCurrent(scope.authority) &&
      directory().trim() === scope.directory.trim()
    )
  }

  function loadDirectory(
    path: string,
    opts: { force?: boolean; required: true; scope?: ExplorerOperationScope },
  ): Promise<ExplorerDirectoryReadState>
  function loadDirectory(
    path: string,
    opts?: { force?: boolean; required?: boolean; scope?: ExplorerOperationScope },
  ): Promise<ExplorerDirectoryReadState | undefined>
  async function loadDirectory(
    path: string,
    opts?: { force?: boolean; required?: boolean; scope?: ExplorerOperationScope },
  ): Promise<ExplorerDirectoryReadState | undefined> {
    const scope = opts?.scope ?? currentOperationScope()
    if (!scope || !ownsExplorerOperation(scope)) return { status: "retired", reason: "scope" }
    const normalizedPath = normalizeExplorerPath(path)
    if (!opts?.required && !opts?.force && (childrenByPath().has(normalizedPath) || loadingPaths().has(normalizedPath)))
      return
    if (!opts?.required && requiredDirectoryLoadTokens.has(normalizedPath)) return
    const token = new AbortController()
    const tokenMap = opts?.required ? requiredDirectoryLoadTokens : directoryLoadTokens
    if (opts?.required) cancelDirectoryRead(directoryLoadTokens, normalizedPath)
    cancelDirectoryRead(tokenMap, normalizedPath)
    tokenMap.set(normalizedPath, token)
    const ownsLoad = () => tokenMap.get(normalizedPath) === token
    setLoadingPaths((prev) => new Set(prev).add(normalizedPath))
    try {
      const nodes = await loadFileDirectory(normalizedPath, scope, token.signal)
      if (!ownsExplorerOperation(scope)) return { status: "retired", reason: "scope" }
      if (!ownsLoad()) return { status: "retired", reason: "superseded" }
      const normalizedNodes = nodes.map((node) => ({ ...node, path: normalizeExplorerPath(node.path) }))
      const children = new Map(normalizedNodes.map((node) => [node.path, node]))
      const previous = childrenByPath().get(normalizedPath)
      const replaced = replacedDirectories(previous, children)
      const reload = [...replaced].filter(path => expandedPaths().has(path) && children.get(path)?.directoryTarget)
      const membershipChanged = previous !== undefined && (previous.length !== children.size || previous.some((node) => {
        const current = children.get(node.path)
        return current?.entryIdentity !== node.entryIdentity || current.entryKind !== node.entryKind ||
          current.directoryTarget !== node.directoryTarget
      }))
      batch(() => {
        if (directoryErrors().has(normalizedPath)) {
          returnFocusFromDirectoryFailure((path) => path === normalizedPath)
          setDirectoryErrors((prev) => {
            const next = new Map(prev)
            next.delete(normalizedPath)
            return next
          })
        }
        setChildrenByPath((prev) => new Map(prev).set(normalizedPath, normalizedNodes))
        reconcileDirectoryBranches(normalizedPath, children, replaced)
        reconcileDirectorySelection(normalizedPath, children, replaced)
        if (reload.length) setExpandedPaths(prev => new Set([...prev, ...reload]))
      })
      for (const path of reload) void loadDirectory(path, { scope })
      return { status: "loaded", membershipChanged }
    } catch (error) {
      if (!ownsExplorerOperation(scope)) return { status: "retired", reason: "scope", observedFailure: { error } }
      if (!ownsLoad()) return { status: "retired", reason: "superseded", observedFailure: { error } }
      if (!opts?.required) console.error("[file-explorer] list failed", normalizedPath, error)
      if (!normalizedPath) returnFocusFromDirectoryFailure((path) => path !== "")
      setDirectoryErrors((prev) => {
        const next = new Map(prev)
        const target = prev.get(normalizedPath)?.reveal?.target
        next.set(normalizedPath, target === undefined ? { error } : { error, reveal: { target } })
        return next
      })
      return { status: "failed", error }
    } finally {
      if (ownsLoad() && ownsExplorerOperation(scope)) {
        tokenMap.delete(normalizedPath)
        setLoadingPaths((prev) => {
          const next = new Set(prev)
          next.delete(normalizedPath)
          return next
        })
      }
    }
  }

  async function loadGitStatus(scope: ExplorerOperationScope): Promise<void> {
    if (!active() || !ownsExplorerOperation(scope)) return
    cancelGitStatusRefresh()
    const token = ++gitStatusSequence
    const controller = new AbortController()
    gitStatusController = controller
    try {
      const entries = await loadProjectGitStatus(scope.directory, {
        authority: scope.authority,
        signal: controller.signal,
      })
      if (token !== gitStatusSequence || controller.signal.aborted || !ownsExplorerOperation(scope)) return
      setGitStatusIndex(indexProjectGitStatus(entries, scope.directory))
    } catch (error) {
      if (
        token !== gitStatusSequence ||
        controller.signal.aborted ||
        error instanceof ApiAuthorityChangedError ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return
      }
      console.debug("[file-explorer] git status failed", error)
    } finally {
      if (gitStatusController === controller) gitStatusController = undefined
    }
  }

  function scheduleGitStatusRefresh(scope: ExplorerOperationScope): void {
    if (!active() || !ownsExplorerOperation(scope)) return
    if (gitStatusRefreshTimer !== undefined) window.clearTimeout(gitStatusRefreshTimer)
    gitStatusRefreshTimer = window.setTimeout(() => {
      gitStatusRefreshTimer = undefined
      void loadGitStatus(scope)
    }, GIT_STATUS_REFRESH_DEBOUNCE_MS)
  }

  createEffect(() => {
    const currentDirectory = directory()
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const enabled = active()
    cancelGitStatusRefresh()
    gitStatusSequence += 1
    setGitStatusIndex(EMPTY_PROJECT_GIT_STATUS)
    setChildrenByPath(new Map())
    setLoadingPaths(new Set<string>())
    setDirectoryErrors(new Map())
    setSelectedItems(new Map())
    setSelectionAnchorPath("")
    clearExplorerDrag()
    uploadInputTargetDir = ""
    uploadInputScope = null
    onCleanup(() => uploadRequest?.abort())
    setUploadOperation(null)
    setUploadFeedback(null)
    cancelDirectoryReads()
    if (!enabled || !currentDirectory) return
    const scope = { directory: currentDirectory, authority, selectionEpoch }
    const timer = window.setTimeout(() => {
      void loadDirectory("", { scope })
      void loadGitStatus(scope)
    }, INITIAL_DIRECTORY_LOAD_DELAY_MS)
    onCleanup(() => window.clearTimeout(timer))
  })

  createEffect(on(fileWorkbenchRevision, () => {
    const scope = currentOperationScope()
    if (active() && scope?.authority) scheduleGitStatusRefresh(scope)
  }, { defer: true }))

  async function refreshActiveDirectoryListings(
    scope: ExplorerOperationScope,
    target?: ExplorerRefreshTarget,
    poll = false,
  ): Promise<void> {
    if (!ownsExplorerOperation(scope)) return
    const changedParents = typeof target === "object" ? target : undefined
    const acceptedSearch = searchResults.loading ? undefined : currentSearchResult()
    const expanded = new Set(["", ...expandedPaths()])
    const expired = changedParents && new Set([...changedParents].filter((path) =>
      !expanded.has(path) && !requiredDirectoryLoadTokens.has(path) &&
      (childrenByPath().has(path) || directoryLoadTokens.has(path)),
    ))
    if (expired?.size) {
      for (const path of expired) cancelDirectoryRead(directoryLoadTokens, path)
      batch(() => {
        setChildrenByPath((current) => new Map([...current].filter(([path]) => !expired.has(path))))
        setLoadingPaths((current) => new Set([...current].filter((path) => !expired.has(path))))
      })
    }
    const visiblePaths = [...expanded].filter((path) =>
      (poll || !changedParents || changedParents.has(path)) &&
      (!poll || changedParents?.has(path) || parentDirectoryPaths(path).every((parent) => expanded.has(parent))) &&
      (path === "" || childrenByPath().has(path) || directoryErrors().has(path) ||
        (target !== undefined && directoryLoadTokens.has(path))),
    )
    const hasUnobservedParent = changedParents && [...changedParents].some((path) =>
      !visiblePaths.includes(path) || !childrenByPath().has(path),
    )
    const results: (ExplorerDirectoryReadState | undefined)[] = []
    const queue = visiblePaths.values()
    const worker = async () => {
      for (const path of queue) {
        if (!active() || !ownsExplorerOperation(scope)) return
        if (!target && (document.hidden || (path && !expandedPaths().has(path)))) continue
        results.push(await loadDirectory(path, { force: true, scope }))
      }
    }
    void loadGitStatus(scope)
    await Promise.all(Array.from({ length: Math.min(DIRECTORY_REFRESH_CONCURRENCY, visiblePaths.length) }, worker))
    const membershipChanged = results.some((result) => result?.status === "loaded" && result.membershipChanged)
    const needsSearch = target === "project" || membershipChanged || hasUnobservedParent ||
      (changedParents && results.some((result) => result?.status !== "loaded"))
    if (!needsSearch || !acceptedSearch || acceptedSearch.error || searchResults.loading ||
      currentSearchResult() !== acceptedSearch || commandBusy() || uploading()) return
    await refreshActiveSearchResults(scope, acceptedSearch.source)
  }

  createEffect(() => {
    const scope = currentOperationScope()
    if (!active() || !scope?.authority) return
    const directoryKey = projectDirectoryKey(scope.directory)
    const [pendingRefresh, setPendingRefresh] = createSignal<ExplorerRefreshTarget>()
    const [refreshing, setRefreshing] = createSignal(false)
    const [pollDue, setPollDue] = createSignal(false)
    onCleanup(subscribeWorkLedgerChanges((event) => {
      if (!ownsExplorerOperation(scope)) return
      const projectChanged = event.type === "work-ledger.changed" && event.sourceType === "vcs.branch.updated" &&
        event.directory && projectDirectoryKey(event.directory) === directoryKey
      if (event.type === "work-ledger.connected" || projectChanged) {
        scheduleGitStatusRefresh(scope)
        setPendingRefresh("project")
        return
      }
      if (event.type !== "work-ledger.file-changed" || projectDirectoryKey(event.directory) !== directoryKey) return
      scheduleGitStatusRefresh(scope)
      const affectsMembership = event.sourceType === "file.edited" ? !event.resourceID : event.membershipChanged
      if (!affectsMembership) return
      const parent = parentProjectPath(event.path, scope.directory)
      setPendingRefresh((target) => target === "project" || target?.has(parent) ? target : new Set(target).add(parent))
    }))
    createEffect(() => {
      const target = pendingRefresh()
      const poll = pollDue()
      if ((!target && !poll) || refreshing() || commandBusy() || uploading() || searchResults.loading) return
      batch(() => {
        setRefreshing(true)
        setPendingRefresh(undefined)
        setPollDue(false)
      })
      untrack(() => void refreshActiveDirectoryListings(scope, target, poll).finally(() => setRefreshing(false)))
    })
    const poll = () => setPollDue(true)
    const interval = createVisibilityInterval(poll, ACTIVE_DIRECTORY_REFRESH_INTERVAL_MS, { onVisible: poll })
    interval.start()
    onCleanup(() => interval.dispose())
  })

  createEffect(() => {
    const currentDirectory = directory()
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    if (!active() || !currentDirectory) return
    const scope = { directory: currentDirectory, authority, selectionEpoch }
    const selectedTarget = selectedFileTarget()
    if (!selectedTarget || selectedTarget.directory !== currentDirectory) return
    const selected = selectedTarget.path
    // Only a listed physical entry can become a destructive selection.
    const selectedPath = normalizeExplorerPath(selected)
    const parent = parentPath(selectedPath)
    const selection = untrack(selectedItems)
    const selectListed = () => {
      if (!ownsExplorerOperation(scope) || selectedFileTarget()?.path !== selected || selectedItems() !== selection) return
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

  const searchSource = createMemo(() => {
    const currentDirectory = directory()
    if (!active() || !currentDirectory) return undefined
    return {
      query: deferredQuery(),
      directory: currentDirectory,
      authority: captureApiAuthority(),
      selectionEpoch: boardStore.selectEpoch,
    }
  })
  let searchRead: AbortController | undefined
  let uploadRequest: AbortController | undefined
  createEffect(() => {
    if (!searchSource()) searchRead?.abort()
  })
  onCleanup(() => searchRead?.abort())
  const [searchResults, { refetch: refetchSearch }] = createResource(searchSource, async (source) => {
    searchRead?.abort()
    if (!source.query)
      return { source, query: source.query, entries: [] as ExplorerSearchEntry[], error: null as ExplorerFailure | null }
    try {
      const controller = searchRead = new AbortController()
      const entries = await searchExplorerEntries(source.query, source, controller.signal)
      return { source, query: source.query, entries, error: null as ExplorerFailure | null }
    } catch (error) {
      return {
        source,
        query: source.query,
        entries: [] as ExplorerSearchEntry[],
        error: { error },
      }
    }
  })
  const currentSearchResult = createMemo(() => {
    const search = deferredQuery()
    if (!search) return undefined
    const result = searchResults()
    const latest = searchResults.latest
    const owned = (value: typeof result) =>
      value?.query === search && value.source === searchSource() && ownsExplorerOperation(value.source)
    return owned(result) ? result : owned(latest) ? latest : undefined
  })
  const currentSearchFailure = createMemo(() => currentSearchResult()?.error ?? null)
  const searchHasMore = () => (currentSearchResult()?.entries.length ?? 0) > SEARCH_LIMIT
  const rowScopeKey = createMemo(() => JSON.stringify([
    captureApiAuthority()?.revision ?? null,
    directory(),
    boardStore.selectEpoch,
  ]))

  function searchResultKey(scopeKey: string, entry: ExplorerSearchEntry): string {
    return JSON.stringify([scopeKey, "search", entry.type, entry.path])
  }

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
          mutationOperation()?.onSearchFocusReturn?.(origin, searchInput)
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
  const rootLoading = createMemo(
    () =>
      active() &&
      !!directory() &&
      !deferredQuery() &&
      !childrenByPath().has("") &&
      !directoryErrors().has(""),
  )
  const searchLoading = createMemo(() => Boolean(deferredQuery()) && searchResults.loading && !currentSearchResult())
  const rootError = createMemo(() => (!deferredQuery() ? (directoryErrors().get("") ?? null) : null))
  const searchError = createMemo(() => (deferredQuery() ? currentSearchFailure() : null))
  function directoryReadPending(path: string): boolean {
    const reveal = directoryErrors().get(path)?.reveal
    return loadingPaths().has(path) || (!!reveal && fileExplorerFolderRequest()?.path === reveal.target)
  }
  const readRetryPending = () => searchError() ? searchResults.loading : directoryReadPending("")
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
  const commandBusy = createMemo(() => fileEditorReserved() || mutationOperation()?.directory === directory())
  const refreshingExplorer = createMemo(() => {
    const operation = mutationOperation()
    return operation?.kind === "refresh" && operation.directory === directory()
  })
  const projectCommandsDisabled = () => !directory() || commandBusy()

  function uniquePaths(paths: string[]): string[] {
    return [...new Set(paths.map(normalizeExplorerPath))]
  }

  function setMutationValidation(reason: ExplorerValidation): void {
    setMutationFeedback({ kind: "validation", reason })
  }

  function setSingleSelection(item: ExplorerSelection): void {
    setSelectedItems(new Map([[item.path, item]]))
    setSelectionAnchorPath(item.path)
  }

  function clearSelection(): void {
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
      if (revealPath === undefined || !requiredDirectoryLoadTokens.has(path)) return false
      const requested = windows ? revealPath.toLowerCase() : revealPath
      const current = windows ? path.toLowerCase() : path
      return requested === current || isPathOrDescendant(requested, current)
    }
    // An explicit reference can still be retried when the tree has no branch for it.
    const retiredFailure = (path: string) => retired(path) && (replaced.has(directChildPath(parent, path) ?? "") || !directoryErrors().get(path)?.reveal)
    returnFocusFromDirectoryFailure(retiredFailure)
    setExpandedPaths((prev) => new Set([...prev].filter((path) => !retired(path))))
    setChildrenByPath((prev) => new Map([...prev].filter(([path]) => !retired(path))))
    setDirectoryErrors((prev) => new Map([...prev].filter(([path]) => !retiredFailure(path))))
    setLoadingPaths((prev) => new Set([...prev].filter((path) => !retired(path) || isRequiredRevealRead(path))))
    for (const path of directoryLoadTokens.keys()) if (retired(path)) cancelDirectoryRead(directoryLoadTokens, path)
    for (const path of requiredDirectoryLoadTokens.keys()) {
      if (retired(path) && !isRequiredRevealRead(path)) cancelDirectoryRead(requiredDirectoryLoadTokens, path)
    }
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
      openExplorerFile(item.path, { split: true })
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
    const visible = acceptedSearchPaths()
    if (!visible || searchResults.loading || commandBusy()) return
    const selection = selectedItems()
    const kept = new Map([...selection].filter(([path]) => visible.has(path)))
    if (kept.size === selection.size) return
    batch(() => {
      setSelectedItems(kept)
      if (!kept.has(selectionAnchorPath())) setSelectionAnchorPath([...kept.keys()].at(-1) ?? "")
    })
    searchInput?.focus({ preventScroll: true })
  }

  function topLevelActionSelections(items: ExplorerSelection[]): ExplorerSelection[] {
    const unique = Array.from(new Map(items.map((item) => [item.path, item])).values())
    return unique.filter(
      (item) =>
        !unique.some((candidate) => candidate.path !== item.path && isPathOrDescendant(item.path, candidate.path)),
    )
  }

  function describeBatchTransfer(action: "copy" | "move", targets: ExplorerSelection[], selectedCount: number) {
    const [first] = targets
    const count = new Intl.NumberFormat(localeTag()).format(targets.length)
    const summary = targets.length === 1 && first
      ? t(`explorer.${action}_message`, { path: filePathLabel(first.path) })
      : t(`explorer.${action}_many_message`, { count })
    return {
      message: targets.length < selectedCount ? `${summary}\n${t("explorer.transfer_includes_children")}` : summary,
      details: targets.length > 1 ? targets.map((item) => filePathLabel(item.path)).join("\n") : undefined,
    }
  }

  function contextTargetDirectory(item: ExplorerSelection | null): string {
    if (item?.source === "listing" && directoryTarget(item.path)) return item.path
    if (item?.source === "search" && item.type === "directory") return item.path
    if (item) return parentPath(item.path)
    return ""
  }

  function clearExplorerDrag(): void {
    setDraggedItems([])
    setDropTargetPath(null)
    setDropTargetRowPath(null)
    setDropStatus("move")
  }

  function canPlaceSelectionsInDirectory(targets: ExplorerSelection[], targetDir: string): boolean {
    return !targets.some(
      (item) => item.type === "directory" && (targetDir === item.path || isPathOrDescendant(targetDir, item.path)),
    )
  }

  function dragTargetStatus(event: DragEvent, targetDir: string): ExplorerDropStatus | null {
    if (dragHasFiles(event)) return "upload"
    const items = draggedItems()
    if (items.length === 0 && !Array.from(event.dataTransfer?.types ?? []).includes(EXPLORER_SELECTION_MIME))
      return null
    return canPlaceSelectionsInDirectory(items, targetDir) ? "move" : "invalid"
  }

  function beginExplorerRowDrag(event: DragEvent, item: ExplorerSelection): void {
    if (commandBusy()) {
      event.preventDefault()
      return
    }
    const targets = topLevelActionSelections(contextSelectionFor(item))
    if (!isSelected(item)) setSingleSelection(item)
    const dragTargets = targets.length > 0 ? targets : [item]
    setDraggedItems(dragTargets)
    event.dataTransfer?.setData(EXPLORER_SELECTION_MIME, JSON.stringify(dragTargets.map((entry) => entry.path)))
    event.dataTransfer?.setData("text/plain", dragTargets.map((entry) => entry.path).join("\n"))
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move"
  }

  function updateExplorerDropTarget(event: DragEvent, targetDirInput: string, rowPath?: string): void {
    const targetDir = normalizeExplorerPath(targetDirInput)
    const status = dragTargetStatus(event, targetDir)
    if (!status) return
    event.preventDefault()
    if (event.dataTransfer)
      event.dataTransfer.dropEffect = status === "upload" ? "copy" : status === "move" ? "move" : "none"
    setDropTargetPath(targetDir)
    setDropTargetRowPath(rowPath ? normalizeExplorerPath(rowPath) : null)
    setDropStatus(status)
  }

  async function moveSelectionsToDirectory(
    targets: ExplorerSelection[],
    targetDir: string,
    scope: ExplorerOperationScope,
    focus?: ReturnType<typeof capturePathMutationFocus>,
  ): Promise<void> {
    if (targets.length === 0) {
      setMutationValidation("selection")
      return
    }
    if (!canPlaceSelectionsInDirectory(targets, targetDir)) {
      setMutationValidation("move-target")
      return
    }
    await runMutation("move", scope, async (ownsOperation, outcome) => {
      const moved: FileMoveResult[] = []
      outcome.completed = moved
      outcome.target = targetDir
      for (const item of targets) {
        if (!ownsOperation()) return
        const nextPath = joinExplorerPath(targetDir, item.name)
        if (nextPath === item.path) {
          outcome.alreadyAtDestination = (outcome.alreadyAtDestination ?? 0) + 1
          continue
        }
        try {
          moved.push(await moveFileItem(item, nextPath, scope))
        } catch (error) {
          recordOperationFailure(outcome, { phase: "member", path: item.path, error })
          break
        }
      }
      const lastCompleted = moved.at(-1)
      if (lastCompleted) {
        outcome.refresh = await applyMoveResults(moved, scope, ownsOperation)
        focus?.restore(lastCompleted.path, outcome.refresh, ownsOperation)
      }
    }, focus?.onSearchFocusReturn)
  }

  async function handleExplorerDrop(event: DragEvent, targetDirInput: string): Promise<void> {
    const scope = currentOperationScope()
    if (!scope || !ownsExplorerOperation(scope)) return
    const targetDir = normalizeExplorerPath(targetDirInput)
    const status = dragTargetStatus(event, targetDir)
    if (!status) return
    event.preventDefault()
    event.stopPropagation()
    try {
      if (status === "upload") {
        await uploadFiles(targetDir, dataTransferFiles(event.dataTransfer), scope)
        return
      }
      if (status === "invalid") {
        setMutationValidation("move-target")
        return
      }
      await moveSelectionsToDirectory(draggedItems(), targetDir, scope)
    } finally {
      if (ownsExplorerOperation(scope)) clearExplorerDrag()
    }
  }

  function openExplorerFile(path: string, options?: { split?: boolean }): void {
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    if (!ownsExplorerOperation(scope)) return
    void openFileEditor(path, scope, undefined, options).catch((error) => {
      if (ownsExplorerOperation(scope)) setMutationFeedback({ kind: "failure", operation: "open", error })
    })
  }

  function copyItemPath(item: ExplorerSelection, relative: boolean) {
    const scope = currentOperationScope()
    if (!scope || !ownsExplorerOperation(scope) || pathClipboard.pending()) return
    const location = projectFileLocation({ directory: scope.directory, path: item.path })
    const text = relative ? normalizeExplorerPath(item.path) :
      isWindowsPath(scope.directory) ? location.replaceAll("/", "\\") : location
    const request = { text, relative }
    setCopyPath(request)
    queueMicrotask(() => {
      if (copyPath() === request && ownsExplorerOperation(scope)) void pathClipboard.copy()
    })
  }

  async function runMutation(
    kind: Exclude<FileMutationKind, "">,
    scope: ExplorerOperationScope,
    fn: (isCurrent: () => boolean, outcome: ExplorerOutcome) => Promise<void>,
    onSearchFocusReturn?: FileMutationOperation["onSearchFocusReturn"],
  ): Promise<void> {
    if (commandBusy() || !ownsExplorerOperation(scope)) return
    const token = ++mutationOperationSequence
    setMutationOperation({ token, kind, directory: scope.directory.trim(), onSearchFocusReturn })
    setMutationFeedback(null)
    const ownsMutationOperation = () => mutationOperation()?.token === token && ownsExplorerOperation(scope)
    const outcome: ExplorerOutcome = { kind: "outcome", operation: kind, completed: [], failures: [], refresh: [] }
    try {
      await fn(ownsMutationOperation, outcome)
    } catch (error) {
      recordOperationFailure(outcome, { phase: "operation", error })
    } finally {
      if (ownsMutationOperation()) {
        if (
          outcome.completed.length > 0 || outcome.alreadyAtDestination || outcome.failures.length > 0 || outcome.refresh.length > 0
        ) {
          setMutationFeedback(outcome)
        }
        setMutationOperation(null)
      }
    }
  }

  function recordOperationFailure(outcome: ExplorerOutcome, failure: ExplorerOutcome["failures"][number]): void {
    outcome.failures.push(failure)
  }

  function clearDirectoryCaches(paths: string[], subtreeRoots: string[] = []): void {
    const normalizedPaths = uniquePaths(paths)
    const normalizedSubtreeRoots = uniquePaths(subtreeRoots).filter(Boolean)
    const keepEntry = (key: string) => {
      const normalizedKey = normalizeExplorerPath(key)
      if (normalizedPaths.includes(normalizedKey)) return false
      return !normalizedSubtreeRoots.some((root) => isPathOrDescendant(normalizedKey, root))
    }
    setChildrenByPath((prev) => {
      const next = new Map(prev)
      for (const key of prev.keys()) {
        if (!keepEntry(key)) next.delete(key)
      }
      return next
    })
    setDirectoryErrors((prev) => {
      const next = new Map(prev)
      for (const key of prev.keys()) {
        if (!keepEntry(key)) next.delete(key)
      }
      return next
    })
  }

  async function refreshFileViews(paths: string[], scope: ExplorerOperationScope): Promise<FileRefreshReceipt[]> {
    const reads: { target: FileRefreshTarget; result: Promise<FileRefreshState> }[] = uniquePaths(paths).map(
      (path) => ({
        target: { kind: "directory", path },
        result: loadDirectory(path, { required: true, scope }),
      }),
    )
    const source = searchSource()
    if (source?.query)
      reads.push({
        target: { kind: "search", query: source.query },
        result: refreshActiveSearchResults(scope, source),
      })
    return collectFileRefreshReceipts(reads)
  }

  async function refreshActiveSearchResults(
    scope: ExplorerOperationScope,
    source: NonNullable<ReturnType<typeof searchSource>>,
  ): Promise<FileRefreshState> {
    if (!ownsExplorerOperation(scope) || !ownsExplorerOperation(source)) return { status: "retired", reason: "scope" }
    if (source !== searchSource()) return { status: "retired", reason: "superseded" }
    try {
      const pending = refetchSearch()
      if (pending === undefined) return { status: "retired", reason: "not-started" }
      const result = await pending
      if (!ownsExplorerOperation(scope) || !ownsExplorerOperation(source)) return { status: "retired", reason: "scope" }
      if (source !== searchSource() || result?.source !== source)
        return { status: "retired", reason: "superseded", ...(result?.error ? { observedFailure: result.error } : {}) }
      if (result !== searchResults() || searchResults.loading)
        return { status: "retired", reason: "superseded", ...(result.error ? { observedFailure: result.error } : {}) }
      return result.error ? { status: "failed", error: result.error.error } : { status: "loaded" }
    } catch (error) {
      if (!ownsExplorerOperation(scope) || !ownsExplorerOperation(source)) return { status: "retired", reason: "scope" }
      if (source !== searchSource()) return { status: "retired", reason: "superseded", observedFailure: { error } }
      return { status: "failed", error }
    }
  }

  async function refreshVisibleDirectories(): Promise<void> {
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    await runMutation("refresh", scope, async (_ownsOperation, outcome) => {
      const [refresh] = await Promise.all([
        refreshFileViews(["", ...expandedPaths()], scope),
        loadGitStatus(scope),
      ])
      outcome.refresh = refresh
    })
  }

  function retryRootDirectory(): void {
    setMutationFeedback(null)
    const scope = currentOperationScope()
    if (scope) void refreshActiveDirectoryListings(scope)
  }

  function retryReadFromFeedback(button: HTMLButtonElement, retry: () => unknown): void {
    if (document.activeElement === button) searchInput?.focus({ preventScroll: true })
    void retry()
  }

  function retryDirectoryFailure(path: string, button: HTMLButtonElement): void {
    if (directoryReadPending(path)) return
    const reveal = directoryErrors().get(path)?.reveal
    if (!reveal) {
      retryReadFromFeedback(button, path ? () => loadDirectory(path, { force: true }) : retryRootDirectory)
      return
    }
    const scope = currentOperationScope()
    const authority = scope?.authority
    if (!scope || !authority || !ownsExplorerOperation(scope) || !folderRevealVisible()) return
    const origin = document.activeElement === button ? searchInput ?? button : button
    retryReadFromFeedback(button, () => requestFileExplorerFolder({
      ...scope,
      authority,
      path: reveal.target,
      origin,
    }))
  }

  function updateExpandedPathsAfterMove(previousPath: string, nextPath: string): void {
    const normalizedPrevious = normalizeExplorerPath(previousPath)
    const normalizedNext = normalizeExplorerPath(nextPath)
    setExpandedPaths((prev) => {
      const next = new Set<string>()
      for (const path of prev) {
        if (path === normalizedPrevious || isPathOrDescendant(path, normalizedPrevious)) {
          next.add(replacePathPrefix(path, normalizedPrevious, normalizedNext))
        } else {
          next.add(path)
        }
      }
      for (const parent of parentDirectoryPaths(normalizedNext)) next.add(parent)
      return next
    })
  }

  async function applyMoveResults(
    results: FileMoveResult[],
    scope: ExplorerOperationScope,
    ownsOperation: () => boolean,
  ): Promise<FileRefreshReceipt[]> {
    if (!ownsOperation()) return []
    const refreshTargets: string[] = []
    const cacheTargets: string[] = []
    const subtreeTargets: string[] = []
    const nextSelection = new Map<string, ExplorerSelection>()
    for (const result of results) {
      const normalizedPrevious = normalizeExplorerPath(result.previousPath)
      const normalizedNext = normalizeExplorerPath(result.path)
      const previousParent = parentPath(normalizedPrevious)
      const nextParent = parentPath(normalizedNext)
      updateExpandedPathsAfterMove(normalizedPrevious, normalizedNext)
      refreshTargets.push(previousParent, nextParent)
      cacheTargets.push(previousParent, nextParent, normalizedPrevious, normalizedNext)
      subtreeTargets.push(normalizedPrevious)
      const selection = selectionFromNode(result.node)
      nextSelection.set(selection.path, selection)
    }
    clearDirectoryCaches(cacheTargets, subtreeTargets)
    setSelectedItems(nextSelection)
    setSelectionAnchorPath(results.at(-1)?.path ?? "")
    refreshTargets.push(...expandedPaths())
    return refreshFileViews(refreshTargets, scope)
  }

  async function applyCopyResults(
    results: FileCopyResult[],
    scope: ExplorerOperationScope,
    ownsOperation: () => boolean,
  ): Promise<FileRefreshReceipt[]> {
    if (!ownsOperation()) return []
    const refreshTargets: string[] = []
    const cacheTargets: string[] = []
    const nextSelection = new Map<string, ExplorerSelection>()
    const expandedParents = new Set<string>()
    for (const result of results) {
      const normalizedSource = normalizeExplorerPath(result.sourcePath)
      const normalizedNext = normalizeExplorerPath(result.path)
      const sourceParent = parentPath(normalizedSource)
      const nextParent = parentPath(normalizedNext)
      refreshTargets.push(sourceParent)
      cacheTargets.push(sourceParent, nextParent, normalizedNext)
      for (const parent of parentDirectoryPaths(normalizedNext)) expandedParents.add(parent)
      const selection = selectionFromNode(result.node)
      nextSelection.set(selection.path, selection)
    }
    setExpandedPaths((prev) => new Set([...prev, ...expandedParents]))
    clearDirectoryCaches(cacheTargets)
    setSelectedItems(nextSelection)
    setSelectionAnchorPath(results.at(-1)?.path ?? "")
    return refreshFileViews([...refreshTargets, ...expandedParents], scope)
  }

  async function createEntry(type: "file" | "directory", targetDirInput?: string): Promise<void> {
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const targetDir = normalizeExplorerPath(targetDirInput ?? contextTargetDirectory(selectedItemList()[0] ?? null))
    const focus = type === "directory" ? capturePathMutationFocus(scope) : undefined
    const operation = type === "file" ? "create-file" : "create-directory"
    await runMutation(operation, scope, async (ownsOperation, outcome) => {
      let node: FileNode | undefined
      const result = await showAppDialog({
        kind: `file-${type}-create`,
        title: type === "file" ? t("explorer.new_file") : t("explorer.new_folder"),
        message: t("explorer.create_in", { target: explorerDirectoryDisplayPath(targetDir) }),
        input: true,
        inputLabel: type === "file" ? t("explorer.file_name") : t("explorer.folder_name"),
        inputPlaceholder: type === "file" ? t("explorer.file_name_placeholder") : t("explorer.folder_name_placeholder"),
        inputRequired: true,
        inputRequiredMessage: t("explorer.entry_name_only"),
        validateInput: (value) => validateEntryName(value, scope),
        okLabel: type === "file" ? t("explorer.create_file") : t("explorer.create_folder"),
        cancel: true,
        returnFocusTarget: focus?.returnFocusTarget,
        confirmErrorSummary: (error) => fileErrorSummary(error, operation),
        onConfirm: async (value) => {
          if (!ownsOperation()) return
          node = await createFileItem({
            path: joinExplorerPath(targetDir, value ?? ""),
            type,
            content: type === "file" ? "" : undefined,
          }, scope)
          outcome.completed.push(node)
        },
      })
      if (!result.confirmed || !node || !ownsOperation()) return
      const parent = parentPath(node.path)
      setExpandedPaths((prev) => new Set([...prev, parent]))
      clearDirectoryCaches([parent])
      setSingleSelection(selectionFromNode(node))
      outcome.refresh = await refreshFileViews([parent], scope)
      if (!ownsOperation()) return
      focus?.restore(node.path, outcome.refresh, ownsOperation)
      if (type === "file") {
        try {
          const opened = await openFileEditor(node.path, scope)
          outcome.postOpen = { path: node.path, status: opened ? "opened" : "stopped" }
        } catch (error) {
          outcome.postOpen = { path: node.path, status: "failed", error }
        }
      }
    }, focus?.onSearchFocusReturn)
  }

  function capturePathMutationFocus(scope: ExplorerOperationScope) {
    const openingElement = document.activeElement
    const opener = openingElement instanceof HTMLElement ? dialogOpeningFocusTarget(openingElement) : null
    const openingQuery = query().trim()
    let focusTarget = () => opener
    const returnFocusTarget = () =>
      ownsExplorerOperation(scope) && active() && query().trim() === openingQuery ? focusTarget() : null
    return {
      returnFocusTarget,
      onSearchFocusReturn(origin: HTMLElement, target: HTMLInputElement): void {
        if (
          origin !== opener || target !== searchInput || document.activeElement !== target ||
          !returnFocusTarget() || deferredQuery() !== openingQuery
        ) return
        focusTarget = () => target
      },
      restore(path: string, reads: FileRefreshReceipt[], ownsOperation: () => boolean): void {
        if (!ownsOperation() || !active() || query().trim() !== openingQuery || deferredQuery() !== openingQuery) return
        const nextPath = normalizeExplorerPath(path)
        const refreshed = reads.some(
          (read) =>
            read.state.status === "loaded" &&
            (openingQuery
              ? read.target.kind === "search" && read.target.query === openingQuery
              : read.target.kind === "directory" && read.target.path === parentPath(nextPath)),
        )
        if (
          !refreshed ||
          !listElement?.clientWidth ||
          !listElement.clientHeight ||
          listElement.closest('[inert], [hidden], [aria-hidden="true"]')
        )
          return
        const focused = document.activeElement
        if (
          !(focused instanceof HTMLElement) ||
          (focused !== document.body && dialogOpeningFocusTarget(focused) !== focusTarget())
        )
          return
        const row = rows().find((entry) => selectionFromRow(entry).path === nextPath)
        if (row) {
          focusTarget = () => rowElements.get(row.key) ?? null
          focusRow(row, focused)
        } else if (openingQuery && searchInput?.isConnected && !searchInput.disabled) {
          focusTarget = () => searchInput ?? null
          searchInput.focus({ preventScroll: true })
        }
      },
    }
  }

  async function transferItem(operation: "rename" | "move", item: ExplorerSelection | null): Promise<void> {
    if (!item) {
      setMutationValidation("selection")
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    const renaming = operation === "rename"
    await runMutation(operation, scope, async (ownsOperation, outcome) => {
      let receipt: FileMoveResult | undefined
      const result = await showAppDialog({
        kind: `file-${operation}`,
        title: t(`explorer.${operation}`),
        message: t(`explorer.${operation}_message`, { path: filePathLabel(item.path) }),
        input: true,
        inputLabel: t(renaming ? "explorer.new_name" : "explorer.destination_path"),
        inputValue: renaming ? item.name : item.path,
        inputRequired: true,
        inputRequiredMessage: t(renaming ? "explorer.entry_name_only" : "explorer.name_required"),
        validateInput: (value) => {
          if (renaming) return validateEntryName(value, scope)
          const error = validateTransferDestination(value, scope)
          if (error) return error
          if (!normalizeProjectFilePath(value, scope.directory)) return t("explorer.name_required")
        },
        okLabel: t(`explorer.${operation}`),
        cancel: true,
        returnFocusTarget: focus.returnFocusTarget,
        confirmErrorSummary: (error) => fileErrorSummary(error, operation),
        onConfirm: async (value) => {
          if (!ownsOperation()) return
          const input = value ?? ""
          const nextPath = renaming ? joinExplorerPath(parentPath(item.path), input) : input
          const destination = normalizeProjectFilePath(nextPath, scope.directory)
          if (destination === item.path) {
            if (!renaming) {
              outcome.target = parentPath(item.path)
              outcome.alreadyAtDestination = 1
            }
            return
          }
          try {
            receipt = await moveFileItem(item, renaming ? nextPath : destination, scope)
          } catch (error) {
            if (!ownsOperation()) return
            if (!(error instanceof FileEditorAdmissionError) || error.reason !== "cancelled") throw error
            recordOperationFailure(outcome, { phase: "member", path: item.path, error })
            return
          }
          outcome.completed.push(receipt)
        },
      })
      if (!result.confirmed || !receipt || !ownsOperation()) return
      outcome.refresh = await applyMoveResults([receipt], scope, ownsOperation)
      focus.restore(receipt.path, outcome.refresh, ownsOperation)
    }, focus.onSearchFocusReturn)
  }

  async function moveItems(items: ExplorerSelection[]): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    if (items.length === 1) {
      await transferItem("move", items[0] ?? null)
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    const targets = topLevelActionSelections(items)
    const result = await showAppDialog({
      kind: "file-move-many",
      title: t("explorer.move"),
      ...describeBatchTransfer("move", targets, items.length),
      input: true,
      inputLabel: t("explorer.destination_directory"),
      inputPlaceholder: "src",
      inputRequired: true,
      inputRequiredMessage: t("explorer.name_required"),
      validateInput: (value) => validateTransferDestination(value, scope),
      okLabel: t("explorer.move"),
      cancel: true,
      returnFocusTarget: focus.returnFocusTarget,
    })
    if (!result.confirmed) return
    if (!ownsExplorerOperation(scope)) return
    const targetDirInput = String(result.value || "")
    if (!targetDirInput.trim()) {
      setMutationValidation("name")
      return
    }
    const targetDir = normalizeExplorerPath(targetDirInput)
    await moveSelectionsToDirectory(targets, targetDir, scope, focus)
  }

  async function copySelectionsToDirectory(
    targets: ExplorerSelection[],
    targetDir: string,
    scope: ExplorerOperationScope,
    focus: ReturnType<typeof capturePathMutationFocus>,
  ): Promise<void> {
    if (!canPlaceSelectionsInDirectory(targets, targetDir)) {
      setMutationValidation("copy-target")
      return
    }
    await runMutation("copy", scope, async (ownsOperation, outcome) => {
      const copied: FileCopyResult[] = []
      outcome.completed = copied
      outcome.target = targetDir
      for (const item of targets) {
        if (!ownsOperation()) return
        const nextPath = joinExplorerPath(targetDir, item.name)
        try {
          copied.push(await copyFileItem(item.path, nextPath, scope))
        } catch (error) {
          recordOperationFailure(outcome, { phase: "member", path: item.path, error })
          break
        }
      }
      const lastCompleted = copied.at(-1)
      if (lastCompleted) {
        outcome.refresh = await applyCopyResults(copied, scope, ownsOperation)
        focus.restore(lastCompleted.path, outcome.refresh, ownsOperation)
      }
    }, focus.onSearchFocusReturn)
  }

  async function copyItem(item: ExplorerSelection | null): Promise<void> {
    if (!item) {
      setMutationValidation("selection")
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    await runMutation("copy", scope, async (ownsOperation, outcome) => {
      let receipt: FileCopyResult | undefined
      const result = await showAppDialog({
        kind: "file-copy",
        title: t("explorer.copy"),
        message: t("explorer.copy_message", { path: filePathLabel(item.path) }),
        input: true,
        inputLabel: t("explorer.destination_path"),
        inputValue: joinExplorerPath(parentPath(item.path), copyNameSuggestion(item.path)),
        inputRequired: true,
        inputRequiredMessage: t("explorer.name_required"),
        validateInput: (value) => {
          const error = validateTransferDestination(value, scope)
          if (error) return error
          const destination = normalizeProjectFilePath(value, scope.directory)
          if (!destination) return t("explorer.name_required")
          if (item.type === "directory" && isPathOrDescendant(destination, item.path)) return t("explorer.copy_invalid")
        },
        okLabel: t("explorer.copy"),
        cancel: true,
        returnFocusTarget: focus.returnFocusTarget,
        confirmErrorSummary: (error) => fileErrorSummary(error, "copy"),
        onConfirm: async (value) => {
          if (!ownsOperation()) return
          const destination = normalizeProjectFilePath(value ?? "", scope.directory)
          receipt = await copyFileItem(item.path, destination, scope)
          outcome.completed.push(receipt)
        },
      })
      if (!result.confirmed || !receipt || !ownsOperation()) return
      outcome.refresh = await applyCopyResults([receipt], scope, ownsOperation)
      focus.restore(receipt.path, outcome.refresh, ownsOperation)
    }, focus.onSearchFocusReturn)
  }

  async function copyItems(items: ExplorerSelection[]): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    if (items.length === 1) {
      await copyItem(items[0] ?? null)
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    const targets = topLevelActionSelections(items)
    const result = await showAppDialog({
      kind: "file-copy-many",
      title: t("explorer.copy"),
      ...describeBatchTransfer("copy", targets, items.length),
      input: true,
      inputLabel: t("explorer.destination_directory"),
      inputPlaceholder: "src",
      inputRequired: true,
      inputRequiredMessage: t("explorer.name_required"),
      validateInput: (value) => validateTransferDestination(value, scope),
      okLabel: t("explorer.copy"),
      cancel: true,
      returnFocusTarget: focus.returnFocusTarget,
    })
    if (!result.confirmed) return
    if (!ownsExplorerOperation(scope)) return
    const targetDirInput = String(result.value || "")
    if (!targetDirInput.trim()) {
      setMutationValidation("name")
      return
    }
    const targetDir = normalizeExplorerPath(targetDirInput)
    await copySelectionsToDirectory(targets, targetDir, scope, focus)
  }

  async function deleteItems(items: ExplorerSelection[], capturedScope?: ExplorerOperationScope): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    const scope = capturedScope ?? currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const targets = topLevelActionSelections(items)
    await runMutation("delete", scope, async (ownsOperation, outcome) => {
      const deleted: FileDeleteResult[] = []
      outcome.completed = deleted
      for (const item of targets) {
        if (!ownsOperation()) return
        try {
          deleted.push(await deleteFileItem(item, scope))
        } catch (error) {
          recordOperationFailure(outcome, { phase: "member", path: item.path, error })
          break
        }
      }
      if (deleted.length > 0)
        outcome.refresh = await applyDeleteResults(
          deleted.map((result) => normalizeExplorerPath(result.path)),
          scope,
          ownsOperation,
        )
    })
  }

  async function applyDeleteResults(
    deletedPaths: string[],
    scope: ExplorerOperationScope,
    ownsOperation: () => boolean,
  ): Promise<FileRefreshReceipt[]> {
    if (!ownsOperation()) return []
    const parents = deletedPaths.map(parentPath)
    setExpandedPaths((prev) => {
      const next = new Set<string>()
      for (const path of prev) {
        if (!deletedPaths.some((deletedPath) => isPathOrDescendant(path, deletedPath))) next.add(path)
      }
      next.add("")
      return next
    })
    clearSelection()
    clearDirectoryCaches([...parents, ...deletedPaths], deletedPaths)
    return refreshFileViews(parents, scope)
  }

  async function confirmDeleteItems(items: ExplorerSelection[]): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const result = await showAppDialog({
      kind: "file-delete",
      title: t("explorer.delete"),
      message:
        items.length === 1
          ? t("explorer.delete_message", { path: filePathLabel(items[0]?.path ?? "") })
          : t("explorer.delete_many_message", { count: items.length }),
      okLabel: t("explorer.confirm_delete"),
      okTone: "danger",
      cancel: true,
    })
    if (!result.confirmed) return
    if (!ownsExplorerOperation(scope)) return
    await deleteItems(items, scope)
  }

  const toggleDirectory = (path: string) => {
    const normalizedPath = normalizeExplorerPath(path)
    setExpandedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(normalizedPath)) next.delete(normalizedPath)
      else next.add(normalizedPath)
      return next
    })
    void loadDirectory(normalizedPath)
  }

  function openUploadPicker(targetDirInput: string): void {
    const scope = currentOperationScope()
    if (!scope) {
      setUploadFeedback({ kind: "validation", reason: "directory" })
      return
    }
    if (!uploadInputRef) throw new Error("file upload input is not mounted")
    uploadInputTargetDir = normalizeExplorerPath(targetDirInput)
    uploadInputScope = scope
    uploadInputRef.value = ""
    uploadInputRef.click()
  }

  async function uploadFiles(
    targetDirInput: string,
    files: File[],
    capturedScope?: ExplorerOperationScope,
  ): Promise<void> {
    const scope = capturedScope ?? currentOperationScope()
    if (!scope) {
      setUploadFeedback({ kind: "validation", reason: "directory" })
      return
    }
    if (!ownsExplorerOperation(scope) || fileEditorReserved()) return
    const targetDir = normalizeExplorerPath(targetDirInput)
    if (files.length === 0) return
    uploadRequest?.abort()
    const controller = uploadRequest = new AbortController()
    const uploadToken = ++uploadOperationSequence
    const ownsUploadOperation = () => uploadOperation()?.token === uploadToken && ownsExplorerOperation(scope)
    setUploadOperation({ token: uploadToken, directory: scope.directory.trim() })
    setUploadFeedback(null)
    const outcome: ExplorerOutcome = {
      kind: "outcome",
      operation: "upload",
      completed: [],
      target: targetDir,
      failures: [],
      refresh: [],
    }
    try {
      const uploaded = await uploadDroppedFiles(targetDir, files, scope, controller.signal, () => {
        if (!ownsUploadOperation()) throw new DOMException("Upload scope retired", "AbortError")
      })
      outcome.completed = uploaded
      if (!ownsUploadOperation()) return
      setExpandedPaths((prev) => new Set([...prev, targetDir]))
      outcome.refresh = await refreshFileViews([targetDir], scope)
    } catch (error) {
      recordOperationFailure(outcome, { phase: "operation", error })
    } finally {
      if (uploadRequest === controller) uploadRequest = undefined
      if (ownsUploadOperation()) {
        setUploadFeedback(outcome)
        setUploadOperation(null)
      }
    }
  }

  async function handleUploadInputChange(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    const targetDir = uploadInputTargetDir
    const scope = uploadInputScope
    uploadInputTargetDir = ""
    uploadInputScope = null
    input.value = ""
    if (scope) await uploadFiles(targetDir, files, scope)
  }

  function collapseAllFolders(): void {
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
    const ancestors = parentDirectoryPaths(targetPath)
    for (const dirPath of ancestors) {
      const result = await loadDirectory(dirPath, { required: true, scope })
      if (!ownsExplorerOperation(scope) || result.status !== "loaded") return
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
    const next = !changedOnly()
    setChangedOnly(next)
    if (next) {
      setQuery("")
      const scope = currentOperationScope()
      if (!scope) return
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
              if (!ownsExplorerOperation(scope) || res.status !== "loaded") return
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
              await loadDirectory(parent, { required: true, scope })
              if (!ownsExplorerOperation(scope)) return
            }
          }
          setExpandedPaths((prev) => new Set([...prev, ...loadedDirs]))
        })()
      }
    }
  }

  const hasExpandedSubfolders = createMemo(() => expandedPaths().size > 1)

  return {
    navigation: {
      query, setQuery, deferredQuery, changedOnly, gitStatusIndex, directoryErrors, uploadFeedback, draggedItems,
      setDropTargetPath, dropTargetPath, dropTargetRowPath, setDropTargetRowPath, dropStatus, mutationFeedback,
      pathClipboard, pathCopyFeedback, directory, projectName, setFocusedRowKey, rowElements, settleRowFocus,
      ExplorerVirtualItem, registerRowElement, handleRowKeyDown, handleSearchKeyDown, parentPath, dirname,
      selectionFromNode, selectionFromRow, uploading,
    },
    listing: {
      currentOperationScope, ownsExplorerOperation, searchResults, refetchSearch, searchHasMore,
      searchDirectoryHints, rows, rowByKey, rowKeys, cancelFolderReveal, focusedVirtualRows, explorerRowItemSize,
      rootLoading, searchLoading, rootError, searchError, directoryReadPending, readRetryPending,
      visibleDirectoryFailurePaths, selectedItemList, searchSelection, currentFilePath, commandBusy,
      refreshingExplorer, projectCommandsDisabled, setSingleSelection, isSelected, handleRowClick,
      prepareContextSelection, contextSelectionFor, selectionCountLabel, contextSelectionDetail,
      deselectOutsideSearchResults,
    },
    operations: {
      contextTargetDirectory, clearExplorerDrag, beginExplorerRowDrag, updateExplorerDropTarget, handleExplorerDrop,
      openExplorerFile, copyItemPath, refreshVisibleDirectories, retryReadFromFeedback, retryDirectoryFailure,
      createEntry, transferItem, moveItems, copyItems, confirmDeleteItems, toggleDirectory, openUploadPicker,
      handleUploadInputChange, collapseAllFolders, activeProjectFilePath, locateActiveFile, toggleChangedOnlyFilter,
      hasExpandedSubfolders,
    },
    refs: {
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
      get uploadInputRef() { return uploadInputRef },
      set uploadInputRef(value: typeof uploadInputRef) { uploadInputRef = value },
    }
  }
}

export type FileExplorerPanelController = ReturnType<typeof createFileExplorerPanelController>
