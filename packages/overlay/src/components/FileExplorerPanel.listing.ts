import {
  batch, createDeferred, createEffect, createMemo, createResource, createSignal, on, onCleanup, untrack,
} from "solid-js"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { createVisibilityInterval } from "../utils/visibility-interval"
import {
  EMPTY_PROJECT_GIT_STATUS, indexProjectGitStatus, loadProjectGitStatus, type ProjectGitStatusIndex,
} from "../services/file-git-status"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { workLedgerProject } from "../services/work-ledger"
import {
  collectFileRefreshReceipts, fileExplorerFolderRequest, fileWorkbenchRevision, loadFileDirectory,
  replacedDirectories, type FileListingNode, type FileRefreshReceipt, type FileRefreshState, type FileRefreshTarget,
} from "../services/file-workbench"
import { parentProjectPath } from "../utils/server-path"
import { projectDirectoryKey, projectLedgerDisplayName } from "../utils/project-directory"
import { t } from "../utils/i18n"
import {
  type ExplorerDirectoryFailure, type ExplorerOperationScope, type ExplorerDirectoryReadState,
  GIT_STATUS_REFRESH_DEBOUNCE_MS, INITIAL_DIRECTORY_LOAD_DELAY_MS, type ExplorerRefreshTarget,
  DIRECTORY_REFRESH_CONCURRENCY, ACTIVE_DIRECTORY_REFRESH_INTERVAL_MS, type ExplorerSearchEntry,
  type ExplorerFailure, SEARCH_LIMIT, type FileExplorerPanelProps,
} from "./FileExplorerPanel.contract"
import { createExplorerPaths } from "./FileExplorerPanel.paths"
import { searchExplorerEntries } from "./FileExplorerPanel.entries"

interface ListingEvents {
  refreshBlocked: () => boolean
  returnFocusFromDirectoryFailure: (dismissing: (path: string) => boolean) => void
  reconcileDirectory: (parent: string, children: ReadonlyMap<string, FileListingNode>, replaced: Set<string>) => void
}

export function createExplorerListing(props: FileExplorerPanelProps, events: ListingEvents) {
  const [query, setQuery] = createSignal("")
  const deferredSearch = createDeferred(() => query().trim())
  const deferredQuery = createMemo(() => query().trim() && deferredSearch())
  const [expandedPaths, setExpandedPaths] = createSignal(new Set<string>([""]))
  const [changedOnly, setChangedOnly] = createSignal(false)
  const [childrenByPath, setChildrenByPath] = createSignal(new Map<string, FileListingNode[]>())
  const [gitStatusIndex, setGitStatusIndex] = createSignal<ProjectGitStatusIndex>(EMPTY_PROJECT_GIT_STATUS)
  const [loadingPaths, setLoadingPaths] = createSignal(new Set<string>())
  const [directoryErrors, setDirectoryErrors] = createSignal(new Map<string, ExplorerDirectoryFailure>())
  const active = createMemo(() => props.active?.() ?? true)
  const directory = createMemo(() => (props.directory ? props.directory().trim() : ""))
  const projectName = () => projectLedgerDisplayName({
    directory: directory(),
    customName: workLedgerProject(directory())?.title,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project_row"),
  })

  const {
    normalizeExplorerPath, validateTransferDestination, validateEntryName, joinExplorerPath, parentPath,
    parentDirectoryPaths, fileName, copyNameSuggestion, dirname, isPathOrDescendant, replacePathPrefix,
    selectionFromNode, selectionFromRow,
  } = createExplorerPaths(directory)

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

  function retireDirectoryReads(retired: (path: string) => boolean, keepRequired: (path: string) => boolean) {
    setChildrenByPath((prev) => new Map([...prev].filter(([path]) => !retired(path))))
    setLoadingPaths((prev) => new Set([...prev].filter((path) => !retired(path) || keepRequired(path))))
    for (const path of directoryLoadTokens.keys()) if (retired(path)) cancelDirectoryRead(directoryLoadTokens, path)
    for (const path of requiredDirectoryLoadTokens.keys()) {
      if (retired(path) && !keepRequired(path)) cancelDirectoryRead(requiredDirectoryLoadTokens, path)
    }
  }

  const hasRequiredRead = (path: string) => requiredDirectoryLoadTokens.has(path)

  // Scope changes retire mutations. Activation changes also retire uploads and selection.
  function observeScope() {
    directory()
    captureApiAuthority()
    boardStore.selectEpoch
  }

  createEffect(() => {
    observeScope()
    setQuery("")
    setChangedOnly(false)
    setExpandedPaths(new Set<string>([""]))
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
          events.returnFocusFromDirectoryFailure((path) => path === normalizedPath)
          setDirectoryErrors((prev) => {
            const next = new Map(prev)
            next.delete(normalizedPath)
            return next
          })
        }
        setChildrenByPath((prev) => new Map(prev).set(normalizedPath, normalizedNodes))
        events.reconcileDirectory(normalizedPath, children, replaced)
        if (reload.length) setExpandedPaths(prev => new Set([...prev, ...reload]))
      })
      for (const path of reload) void loadDirectory(path, { scope })
      return { status: "loaded", membershipChanged }
    } catch (error) {
      if (!ownsExplorerOperation(scope)) return { status: "retired", reason: "scope", observedFailure: { error } }
      if (!ownsLoad()) return { status: "retired", reason: "superseded", observedFailure: { error } }
      if (!opts?.required) {
        if (appStore.connectionStatus !== "online" || error instanceof TypeError) {
          console.debug("[file-explorer] list deferred during outage", normalizedPath, error)
        } else {
          console.error("[file-explorer] list failed", normalizedPath, error)
        }
      }
      if (!normalizedPath) events.returnFocusFromDirectoryFailure((path) => path !== "")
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
    cancelDirectoryReads()
    if (!enabled || !currentDirectory) return
    const scope = { directory: currentDirectory, authority, selectionEpoch }
    const timer = window.setTimeout(() => {
      void loadDirectory("", { scope })
      void loadGitStatus(scope)
    }, INITIAL_DIRECTORY_LOAD_DELAY_MS)
    onCleanup(() => window.clearTimeout(timer))

    // The active file or a folder reveal may already own the root read. Follow
    // accepted listings so those reads and retries can unlock expanded siblings.
    createEffect(() => {
      const listed = childrenByPath()
      if (!listed.has("") || !ownsExplorerOperation(scope) || events.refreshBlocked()) return
      const expanded = expandedPaths()
      for (const path of expanded) {
        const loading = loadingPaths()
        if (loading.size >= DIRECTORY_REFRESH_CONCURRENCY) break
        if (listed.has(path) || loading.has(path) || directoryErrors().has(path)) continue
        if (!parentDirectoryPaths(path).every((parent) => expanded.has(parent) && listed.has(parent))) continue
        // reconcileDirectory prunes missing and replaced branches on each parent read.
        if (directoryPresentInParent(path)) untrack(() => void loadDirectory(path, { scope }))
      }
    })
  })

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
    const { depths, byDepth } = groupPathsByDepth(visiblePaths)
    void loadGitStatus(scope)
    for (const depth of depths) {
      const levelPaths = (byDepth.get(depth) ?? []).filter((dirPath) => {
        if (!dirPath) return true
        if (!expandedPaths().has(dirPath)) return false
        return directoryPresentInParent(dirPath)
      })
      if (levelPaths.length === 0) continue
      const queue = levelPaths.values()
      const worker = async () => {
        for (const path of queue) {
          if (!active() || !ownsExplorerOperation(scope)) return
          if (!target && (document.hidden || (path && !expandedPaths().has(path)))) continue
          results.push(await loadDirectory(path, { force: true, scope }))
        }
      }
      await Promise.all(Array.from({ length: Math.min(DIRECTORY_REFRESH_CONCURRENCY, levelPaths.length) }, worker))
    }
    const membershipChanged = results.some((result) => result?.status === "loaded" && result.membershipChanged)
    const needsSearch = target === "project" || membershipChanged || hasUnobservedParent ||
      (changedParents && results.some((result) => result?.status !== "loaded"))
    if (!needsSearch || !acceptedSearch || acceptedSearch.error || searchResults.loading ||
      currentSearchResult() !== acceptedSearch || events.refreshBlocked()) return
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
      // Atomic writes (writeAtomic) replace the physical file entry and update entryIdentity even on in-place edits.
      const affectsListing = event.sourceType === "file.edited" || event.membershipChanged
      if (!affectsListing) return
      const parent = parentProjectPath(event.path, scope.directory)
      setPendingRefresh((target) => target === "project" || target?.has(parent) ? target : new Set(target).add(parent))
    }))
    createEffect(on(fileWorkbenchRevision, () => {
      scheduleGitStatusRefresh(scope)
      setPendingRefresh("project")
    }, { defer: true }))
    createEffect(on(() => appStore.connectionStatus, (status, previous) => {
      if (status === "online" && previous && previous !== "online") {
        scheduleGitStatusRefresh(scope)
        setPendingRefresh("project")
      }
    }, { defer: true }))
    createEffect(() => {
      const target = pendingRefresh()
      const poll = pollDue()
      if ((!target && !poll) || refreshing() || events.refreshBlocked() || searchResults.loading) return
      if (poll && !target && appStore.connectionStatus !== "online") {
        setPollDue(false)
        return
      }
      batch(() => {
        setRefreshing(true)
        setPendingRefresh(undefined)
        setPollDue(false)
      })
      untrack(() => void refreshActiveDirectoryListings(scope, target, poll).finally(() => setRefreshing(false)))
    })
    const poll = () => {
      if (appStore.connectionStatus !== "online") return
      setPollDue(true)
    }
    const interval = createVisibilityInterval(poll, ACTIVE_DIRECTORY_REFRESH_INTERVAL_MS, { onVisible: poll })
    interval.start()
    onCleanup(() => interval.dispose())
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

  function uniquePaths(paths: string[]): string[] {
    return [...new Set(paths.map(normalizeExplorerPath))]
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

  function groupPathsByDepth(paths: readonly string[]): { depths: number[]; byDepth: Map<number, string[]> } {
    const byDepth = new Map<number, string[]>()
    for (const dirPath of paths) {
      const depth = dirPath === "" ? 0 : dirPath.split("/").length
      const bucket = byDepth.get(depth) ?? []
      bucket.push(dirPath)
      byDepth.set(depth, bucket)
    }
    return { depths: [...byDepth.keys()].sort((a, b) => a - b), byDepth }
  }

  function directoryPresentInParent(dirPath: string): boolean {
    if (!dirPath) return true
    const slash = dirPath.lastIndexOf("/")
    const parent = slash > 0 ? dirPath.slice(0, slash) : ""
    const siblings = childrenByPath().get(parent)
    if (!siblings) return true
    return siblings.some((entry) => entry.directoryTarget && entry.path === dirPath)
  }

  async function refreshFileViews(paths: string[], scope: ExplorerOperationScope): Promise<FileRefreshReceipt[]> {
    const normalized = uniquePaths(paths)
    const refreshedPaths = new Set<string>()
    const skippedPaths = new Set<string>()
    const reads: { target: FileRefreshTarget; result: Promise<FileRefreshState> }[] = []
    const { depths, byDepth } = groupPathsByDepth(normalized)
    for (const depth of depths) {
      const levelPaths = (byDepth.get(depth) ?? []).filter((dirPath) => {
        if (!dirPath) return true
        const slash = dirPath.lastIndexOf("/")
        const parent = slash > 0 ? dirPath.slice(0, slash) : ""
        if (skippedPaths.has(parent) || (refreshedPaths.has(parent) && !directoryPresentInParent(dirPath))) {
          skippedPaths.add(dirPath)
          return false
        }
        return true
      })
      if (levelPaths.length === 0) continue
      const levelReads = levelPaths.map((path) => {
        const result = loadDirectory(path, { required: true, scope })
        return { target: { kind: "directory" as const, path }, result }
      })
      reads.push(...levelReads)
      await Promise.all(levelReads.map((item) => item.result))
      for (const path of levelPaths) refreshedPaths.add(path)
    }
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

  return {
    ownsExplorerOperation, active, currentOperationScope, parentPath, query, deferredQuery, searchResults,
    currentSearchResult, currentSearchFailure, directory, normalizeExplorerPath, childrenByPath,
    selectionFromNode, parentDirectoryPaths, setExpandedPaths, loadDirectory, rowScopeKey, searchResultKey,
    fileName, dirname, expandedPaths, loadingPaths, directoryErrors, changedOnly, gitStatusIndex,
    setDirectoryErrors, setQuery, joinExplorerPath, searchError, rootError, selectionFromRow,
    isPathOrDescendant, setChangedOnly, projectName, refetchSearch, searchHasMore, rootLoading,
    searchLoading, directoryReadPending, readRetryPending, refreshFileViews, loadGitStatus,
    refreshActiveDirectoryListings, replacePathPrefix, clearDirectoryCaches, validateEntryName,
    validateTransferDestination, copyNameSuggestion, retireDirectoryReads, hasRequiredRead, observeScope,
  }
}
