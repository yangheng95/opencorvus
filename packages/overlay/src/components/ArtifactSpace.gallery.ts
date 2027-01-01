import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import {
  type ArtifactSpaceCategory, type ArtifactSpaceCursor, type ArtifactSpaceFacets, type ArtifactSpaceItem,
  type ArtifactSpaceOwnerKind, type ArtifactSpaceSort,
} from "@opencorvus-ai/transport-protocol"
import {
  artifactSpaceOwnerKindLabelKey, artifactSpaceRefresh, artifactSpaceReadState, hasRestrictiveSpaceFilters,
  buildArtifactSpaceProjectOptions, createArtifactSpaceRefresh, downloadArtifactSpaceItem,
  EMPTY_ARTIFACT_SPACE_FACETS, getArtifactSpaceEntry, listArtifactSpace, matchesArtifactSpaceRemoval,
  readArtifactSpaceWindow, mergeArtifactSpaceItems, pendingArtifactSpaceIntent, sameSpaceDirectory,
  setArtifactSpacePin, setPendingArtifactSpaceIntent, type ArtifactSpaceProjectOption,
} from "../services/artifact-space"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { replaceWorkspaceLocation } from "../services/workspace-location"
import { activeDirectory } from "../services/workspace"
import type { RightDockChatContext } from "../services/right-dock-chat-bridge"
import { t } from "../utils/i18n"

export interface ArtifactSpaceProps {
  active: () => boolean
  projectDirectories: readonly string[]
  onJumpToSource: (item: ArtifactSpaceItem) => void | Promise<void>
  onQuoteInChat: (item: ArtifactSpaceItem, context: RightDockChatContext) => void | Promise<void>
}

export type SpaceGalleryTransition = "suspend" | "resume" | "reset"

/**
 * Distinguish temporary surface inactivity (such as visiting Settings and
 * returning to Space) from a real query or deep-link navigation change so the
 * selected inspector and URL `entryID` survive Settings round trips.
 */
export function classifySpaceGalleryTransition(
  previous: { initialized: boolean; active: boolean; queryKey: string; intent: unknown } | null,
  next: { active: boolean; queryKey: string; intent: unknown },
): SpaceGalleryTransition {
  if (!previous?.initialized) return next.active ? "reset" : "suspend"
  if (previous.queryKey !== next.queryKey || previous.intent !== next.intent) return "reset"
  if (!next.active) return "suspend"
  if (!previous.active) return "resume"
  return "reset"
}

export function reconcileGallerySelectionAfterReload(input: {
  selectedID: string | null
  selectionOrigin: "gallery" | "direct"
  previousIndex: number
  nextItems: readonly { id: string }[]
}): { action: "keep" } | { action: "select"; itemIndex: number } | { action: "close_empty" } {
  if (!input.selectedID || input.selectionOrigin !== "gallery") return { action: "keep" }
  if (input.nextItems.some((item) => item.id === input.selectedID)) return { action: "keep" }
  if (input.nextItems.length > 0) {
    return {
      action: "select",
      itemIndex: Math.min(Math.max(0, input.previousIndex), input.nextItems.length - 1),
    }
  }
  return { action: "close_empty" }
}

export function createSpaceGallery(props: ArtifactSpaceProps & { authority: ReturnType<typeof captureApiAuthority> }) {
  const authority = props.authority
  let canvas: HTMLDivElement | undefined
  let categoriesNav: HTMLElement | undefined
  let opener: HTMLElement | undefined
  let queryOwner = new AbortController()
  type EntryIntent = { id: string; origin: Element | null }
  let consumedIntent: EntryIntent | undefined
  const [incoming, setIncoming] = createSignal<EntryIntent>()
  let focusOrigin: Element | null = null
  function ownsFocus(origin: Element | null, retiring?: Element | null) {
    const active = document.activeElement
    return !active || active === document.body || active === document.documentElement ||
      active === origin || retiring?.contains(active)
  }
  const inspector = () => canvas?.parentElement?.querySelector('[data-ui="artifact-space-inspector"]')
  const owns = (owner: AbortController) => !disposed && props.active() && owner === queryOwner &&
    !owner.signal.aborted && isApiAuthorityCurrent(authority)
  const [searchInput, setSearchInput] = createSignal("")
  const [debouncedSearch, setDebouncedSearch] = createSignal("")
  const [directory, setDirectory] = createSignal("")
  const [category, setCategory] = createSignal<ArtifactSpaceCategory | "all">("all")
  const [ownerKind, setOwnerKind] = createSignal<ArtifactSpaceOwnerKind | "all">("all")
  const [pinnedOnly, setPinnedOnly] = createSignal(false)
  const [includeArchived, setIncludeArchived] = createSignal(false)
  const [includeForkCopies, setIncludeForkCopies] = createSignal(false)
  const [sort, setSort] = createSignal<ArtifactSpaceSort>("newest")
  const [layout, setLayout] = createSignal<"grid" | "list">("grid")

  const [items, setItems] = createSignal<ArtifactSpaceItem[]>([])
  const [facets, setFacets] = createSignal<ArtifactSpaceFacets>(EMPTY_ARTIFACT_SPACE_FACETS)
  const [nextCursor, setNextCursor] = createSignal<ArtifactSpaceCursor | null>(null)
  const [loading, setLoading] = createSignal(true)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [error, setError] = createSignal<unknown>(null)
  const [missingLinkEntryID, setMissingLinkEntryID] = createSignal<string | null>(null)

  const [selectedID, setSelectedID] = createSignal<string | null>(null)
  const [directSelectedItem, setDirectSelectedItem] = createSignal<ArtifactSpaceItem | null>(null)
  let selectionOrigin: "gallery" | "direct" = "direct"
  const [inspectorExpanded, setInspectorExpanded] = createSignal(false)
  const [pinBusy, setPinBusy] = createSignal(false)
  const [downloadBusy, setDownloadBusy] = createSignal(false)
  const [resumeGeneration, setResumeGeneration] = createSignal(0)
  let lastTransition: { initialized: boolean; active: boolean; queryKey: string; intent: EntryIntent | undefined } | null = null

  let searchTimer: number | undefined
  let activeFetchController: AbortController | undefined
  let activeMoreController: AbortController | undefined
  let pendingCanvasFocus: { entryID: string; index: number } | null = null
  let incomingEntryID: string | null = null
  let fetchSequence = 0
  let disposed = false
  const background = createArtifactSpaceRefresh(
    () => Boolean(activeFetchController || activeMoreController),
    () => { if (owns(queryOwner)) void reload(true) },
  )

  onCleanup(() => {
    disposed = true
    queryOwner.abort()
    if (searchTimer !== undefined) window.clearTimeout(searchTimer)
    background.reset()
    activeFetchController?.abort()
    activeMoreController?.abort()
  })

  createEffect(() => {
    const value = searchInput()
    if (searchTimer !== undefined) window.clearTimeout(searchTimer)
    searchTimer = window.setTimeout(() => {
      if (!disposed) setDebouncedSearch(value.trim())
    }, 180)
  })

  const resetFilterSignals = (includeDirectory: boolean) => {
    setSearchInput("")
    setDebouncedSearch("")
    if (includeDirectory) setDirectory("")
    setCategory("all")
    setOwnerKind("all")
    setPinnedOnly(false)
    setIncludeArchived(false)
    setIncludeForkCopies(false)
  }

  // Apply deep-link / incoming navigation intent (e.g. URL `?surface=space` or Right Dock "View all in Space").
  createEffect(() => {
    const intent = pendingArtifactSpaceIntent()
    if (!intent || !props.active()) return
    batch(() => {
      setPendingArtifactSpaceIntent(null)
      if (intent.resetFilters) {
        resetFilterSignals(false)
        if (!intent.entryID) {
          setSelectedID(null)
          setDirectSelectedItem(null)
          setInspectorExpanded(false)
        }
      }
      if (intent.directory !== undefined) setDirectory(intent.directory)
      if (intent.category !== undefined) setCategory(intent.category)
      if (intent.ownerKind !== undefined) setOwnerKind(intent.ownerKind)
      if (intent.pinnedOnly !== undefined) setPinnedOnly(intent.pinnedOnly)
      if (intent.includeArchived !== undefined) setIncludeArchived(intent.includeArchived)
      if (intent.includeForkCopies !== undefined) setIncludeForkCopies(intent.includeForkCopies)
      if (intent.sort !== undefined) setSort(intent.sort)
      if (intent.layout !== undefined) setLayout(intent.layout)
      if (intent.search !== undefined) {
        setSearchInput(intent.search)
        setDebouncedSearch(intent.search.trim())
      }
      setIncoming(intent.entryID ? { id: intent.entryID, origin: document.activeElement } : undefined)
    })
  })

  // Keep URL synchronized while Space is the active primary surface.
  createEffect(() => {
    if (!props.active()) return
    const currentCategory = category()
    const currentOwnerKind = ownerKind()
    const currentDir = directory().trim()
    const currentEntry = selectedID()
    const currentSearch = searchInput().trim()
    const currentSort = sort()
    const currentLayout = layout()
    replaceWorkspaceLocation({
      kind: "space",
      ...(currentDir ? { directory: currentDir } : {}),
      ...(currentCategory !== "all" ? { category: currentCategory } : {}),
      ...(currentOwnerKind !== "all" ? { ownerKind: currentOwnerKind } : {}),
      ...(pinnedOnly() ? { pinnedOnly: true } : {}),
      ...(includeArchived() ? { includeArchived: true } : {}),
      ...(includeForkCopies() ? { includeForkCopies: true } : {}),
      ...(currentSort !== "newest" ? { sort: currentSort } : {}),
      ...(currentLayout !== "grid" ? { layout: currentLayout } : {}),
      ...(currentEntry ? { entryID: currentEntry } : {}),
      ...(currentSearch ? { search: currentSearch } : {}),
    })
  })

  const filters = createMemo(() => {
    const currentCategory = category()
    const currentOwnerKind = ownerKind()
    return {
      directory: directory().trim() || undefined,
      category: currentCategory === "all" ? undefined : currentCategory,
      ownerKind: currentOwnerKind === "all" ? undefined : currentOwnerKind,
      pinnedOnly: pinnedOnly() || undefined,
      includeArchived: includeArchived() || undefined,
      includeForkCopies: includeForkCopies() || undefined,
      includeScreenshots: currentCategory === "screenshot" ? true : undefined,
      search: debouncedSearch() || undefined,
    }
  })
  const queryParams = createMemo(() => ({ ...filters(), sort: sort(), limit: 40 }))

  async function reload(preserveItems = false): Promise<void> {
    if (!props.active()) return
    activeFetchController?.abort()
    activeMoreController?.abort()
    const controller = new AbortController()
    activeFetchController = controller
    const owner = queryOwner
    const seq = ++fetchSequence
    const current = () => owns(owner) && seq === fetchSequence && !controller.signal.aborted
    setLoadingMore(false)
    if (!preserveItems) setLoading(true)
    setError(null)
    const baseParams = queryParams()
    const goal = preserveItems ? Math.max(baseParams.limit, items().length) : baseParams.limit
    let recoveredFocusPlan: { entryID: string; index: number } | { emptyAction: true } | null = null
    try {
      const page = await readArtifactSpaceWindow(baseParams, goal, { authority, signal: controller.signal })
      if (!current()) return
      const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const activeEntryEl = activeEl && canvas?.contains(activeEl) ? activeEl.closest<HTMLElement>("[data-entry-id]") : null
      const activeEntryID = activeEntryEl?.getAttribute("data-entry-id") ?? null
      const activeInEmpty = Boolean(activeEl && canvas?.contains(activeEl) && activeEl.closest('[data-ui="artifact-space-empty"]'))
      recoveredFocusPlan =
        pendingCanvasFocus ??
        (activeEntryID
          ? { entryID: activeEntryID, index: Math.max(0, items().findIndex((row) => row.id === activeEntryID)) }
          : activeInEmpty
            ? { emptyAction: true }
            : null)
      const top = canvas?.scrollTop
      batch(() => {
        setItems(page.items)
        setFacets(page.facets)
        setNextCursor(page.nextCursor)
      })
      if (preserveItems && canvas && top !== undefined) canvas.scrollTop = top
    } catch (cause) {
      if (current()) setError(cause || new Error(String(cause)))
    } finally {
      if (activeFetchController === controller) {
        activeFetchController = undefined
        if (current()) {
          setLoading(false)
          if (recoveredFocusPlan) {
            const plan = recoveredFocusPlan
            window.requestAnimationFrame(() => {
              if (!owns(owner)) return
              const active = document.activeElement
              if (active && active !== document.body && active !== document.documentElement && active.isConnected) {
                pendingCanvasFocus = null
                if (canvas?.contains(active)) {
                  active.scrollIntoView({ block: "nearest", inline: "nearest" })
                }
                return
              }
              if (activeFetchController) return
              pendingCanvasFocus = null
              const surviving = items()
              const sameEntry =
                "entryID" in plan
                  ? triggerFor(plan.entryID) ??
                    canvas?.querySelector<HTMLElement>(
                      `[data-entry-id="${CSS.escape(plan.entryID)}"] button:not([disabled])`,
                    )
                  : undefined
              const adjacentEntry =
                "entryID" in plan && surviving.length > 0
                  ? triggerFor(surviving[Math.min(plan.index, surviving.length - 1)]!.id)
                  : undefined
              const emptyAction = canvas?.querySelector<HTMLElement>('[data-ui="artifact-space-empty"] button:not([disabled])')
              const fallbackTarget = sameEntry ?? adjacentEntry ?? emptyAction ?? document.getElementById("artifactSpaceTitle")
              if (fallbackTarget?.isConnected) {
                fallbackTarget.focus({ preventScroll: true })
                if (canvas?.contains(fallbackTarget)) {
                  fallbackTarget.scrollIntoView({ block: "nearest", inline: "nearest" })
                }
              }
            })
          }
        }
        background.settle()
      }
    }
  }

  async function loadMore(): Promise<void> {
    const cursor = nextCursor()
    if (!cursor || activeFetchController || loading() || loadingMore()) return
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const hadLoadMoreFocus = Boolean(activeEl?.closest(".artifact-space__load-more"))
    const existingIDs = new Set(items().map((item) => item.id))
    activeMoreController?.abort()
    const controller = new AbortController()
    activeMoreController = controller
    const owner = queryOwner
    const seq = fetchSequence
    setLoadingMore(true)
    try {
      const page = await listArtifactSpace({ ...queryParams(), cursor }, { authority, signal: controller.signal })
      if (!owns(owner) || seq !== fetchSequence) return
      const firstAdded = page.items.find((row) => !existingIDs.has(row.id))
      batch(() => {
        setItems((prev) => mergeArtifactSpaceItems(prev, page.items))
        setFacets(page.facets)
        setNextCursor(page.nextCursor)
      })
      if (hadLoadMoreFocus && !page.nextCursor) {
        window.requestAnimationFrame(() => {
          if (!owns(owner) || seq !== fetchSequence) return
          const active = document.activeElement
          if (active && active !== document.body && active !== document.documentElement && active.isConnected) return
          const target =
            (firstAdded && triggerFor(firstAdded.id)) ||
            (page.items.at(-1) && triggerFor(page.items.at(-1)!.id)) ||
            document.getElementById("artifactSpaceTitle")
          target?.focus({ preventScroll: true })
        })
      }
    } catch (cause) {
      if (!owns(owner) || seq !== fetchSequence) return
      if (cause instanceof DOMException && cause.name === "AbortError") return
      reportError({
        id: "artifact-space-load-more",
        title: t("space.error.load_failed"),
        message: t("space.error.load_failed_hint"),
        details: formatErrorDetails(cause),
      })
    } finally {
      if (activeMoreController === controller) {
        activeMoreController = undefined
        if (owns(owner)) setLoadingMore(false)
        background.settle()
      }
    }
  }

  // Each query owns all list, detail and mutation work, including a same-ID deep link.
  // Temporary inactivity (e.g. opening Settings and returning) suspends pending
  // reads without discarding the selected inspector or URL entryID.
  createEffect(on([props.active, queryParams, incoming], ([active, params, intent]) => {
    const queryKey = JSON.stringify(params)
    const transition = classifySpaceGalleryTransition(lastTransition, { active, queryKey, intent })
    queryOwner.abort()
    queryOwner = new AbortController()
    activeFetchController?.abort()
    activeMoreController?.abort()
    background.reset()
    setPinBusy(false)
    setDownloadBusy(false)
    setLoadingMore(false)

    if (transition === "suspend") {
      lastTransition = {
        initialized: lastTransition?.initialized ?? false,
        active: false,
        queryKey,
        intent,
      }
      return
    }

    if (transition === "resume") {
      lastTransition = { initialized: true, active: true, queryKey, intent }
      if (isApiAuthorityCurrent(authority)) {
        setResumeGeneration((value) => value + 1)
        void reload(true)
      }
      return
    }

    setLoading(true)
    setError(null)
    setMissingLinkEntryID(null)
    setItems([])
    setNextCursor(null)
    setFacets(EMPTY_ARTIFACT_SPACE_FACETS)
    setDirectSelectedItem(null)
    setInspectorExpanded(false)
    opener = undefined
    pendingCanvasFocus = null
    const entry = intent && intent !== consumedIntent ? intent.id : null
    consumedIntent = intent
    incomingEntryID = entry
    focusOrigin = entry ? intent.origin : null
    if (focusOrigin instanceof HTMLElement && focusOrigin !== document.body &&
      focusOrigin !== document.documentElement && !inspector()?.contains(focusOrigin)) opener = focusOrigin
    setSelectedID(entry)
    lastTransition = { initialized: active, active, queryKey, intent }
    if (active && isApiAuthorityCurrent(authority)) void reload()
  }))

  // A refreshed window can move the selection past the cursor. Keep the last
  // detail visible while the exact reader verifies its identity and existence.
  createEffect(on([selectedID, items, resumeGeneration], ([id, rows]) => {
    if (!id || !props.active()) return
    const found = rows.find(row => row.id === id)
    if (found) {
      if (incomingEntryID === id) incomingEntryID = null
      setDirectSelectedItem(found)
      return
    }
    const owner = queryOwner
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const current = () => owns(owner) && !controller.signal.aborted && selectedID() === id
    void getArtifactSpaceEntry(id, { authority, signal: controller.signal }).then(entry => {
      if (!current()) return
      if (incomingEntryID === id) incomingEntryID = null
      setDirectSelectedItem(entry)
    }).catch(cause => {
      if (!current()) return
      if (cause instanceof ApiError && cause.status === 404) {
        if (incomingEntryID === id) {
          incomingEntryID = null
          setMissingLinkEntryID(id)
          dismissInspector(focusOrigin)
        } else dismissInspector(opener)
      }
      else setError(cause)
    })
  }))

  createEffect(on(artifactSpaceRefresh, refresh => {
    if (!refresh || !props.active()) return
    const { removal } = refresh
    if (removal) {
      const current = selectedItem()
      if (current && matchesArtifactSpaceRemoval(current, removal)) dismissInspector(opener)
      else if (removal.directory && directory() && !sameSpaceDirectory(directory(), removal.directory) &&
        !sameSpaceDirectory(current?.directory, removal.directory)) return
    }
    background.invalidate()
  }, { defer: true }))

  createEffect(() => {
    if (!props.active()) return
    category()
    facets()
    queueMicrotask(() => {
      if (disposed || !props.active()) return
      categoriesNav?.querySelector<HTMLElement>('.artifact-space-chip[data-active="true"]')?.scrollIntoView({
        block: "nearest",
        inline: "nearest",
      })
    })
  })

  const selectedItem = createMemo<ArtifactSpaceItem | null>(() => {
    const id = selectedID()
    if (!id) return null
    return items().find((item) => item.id === id) ?? (directSelectedItem()?.id === id ? directSelectedItem() : null)
  })

  type OwnerFilterOption = { value: ArtifactSpaceOwnerKind | "all"; label: string }
  type SortFilterOption = { value: ArtifactSpaceSort; label: string }

  const projectOptions = createMemo<ArtifactSpaceProjectOption[]>(() =>
    buildArtifactSpaceProjectOptions({
      facetProjects: facets().projects,
      projectDirectories: props.projectDirectories,
      activeDirectory: activeDirectory(),
    }),
  )
  const selectedProjectOption = createMemo<ArtifactSpaceProjectOption>(
    () => projectOptions().find((option) => sameSpaceDirectory(option.value, directory())) ?? projectOptions()[0]!,
  )
  const ownerOptions = createMemo<OwnerFilterOption[]>(() => [
    { value: "all", label: t("space.filter.all_sources") },
    ...(["chat", "work", "mission", "task"] as const).map((kind) => ({
      value: kind,
      label: t(artifactSpaceOwnerKindLabelKey(kind)),
    })),
  ])
  const selectedOwnerOption = createMemo<OwnerFilterOption>(
    () => ownerOptions().find((option) => option.value === ownerKind()) ?? ownerOptions()[0]!,
  )
  const sortOptions = createMemo<SortFilterOption[]>(() => [
    { value: "newest", label: t("space.sort.newest") },
    { value: "updated", label: t("space.sort.updated") },
    { value: "name", label: t("space.sort.name") },
  ])
  const selectedSortOption = createMemo<SortFilterOption>(
    () => sortOptions().find((option) => option.value === sort()) ?? sortOptions()[0]!,
  )

  const hasActiveFilters = () => hasRestrictiveSpaceFilters(filters())
  const readState = () => artifactSpaceReadState(items().length, loading(), error())

  const clearAllFilters = () => {
    resetFilterSignals(true)
  }

  async function handleTogglePin(item: ArtifactSpaceItem): Promise<void> {
    const owner = queryOwner
    if (!owns(owner) || pinBusy()) return
    const previousIndex = Math.max(0, items().findIndex((row) => row.id === item.id))
    const activeBefore = document.activeElement
    if (activeBefore && canvas?.contains(activeBefore)) {
      pendingCanvasFocus = { entryID: item.id, index: previousIndex }
    }
    setPinBusy(true)
    const nextPinned = !item.pinned
    try {
      const result = await setArtifactSpacePin({
        entryID: item.id,
        directory: item.directory,
        pinned: nextPinned,
      }, { authority, signal: owner.signal })
      if (!owns(owner)) return
      if (result.entryID !== item.id) throw new TypeError("Artifact Space pin identity mismatch")
      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id ? { ...row, pinned: result.pinned, pinnedAt: result.pinnedAt } : row,
        ),
      )
      if (directSelectedItem()?.id === item.id) {
        setDirectSelectedItem((prev) => (prev ? { ...prev, pinned: result.pinned, pinnedAt: result.pinnedAt } : null))
      }
      await reload(true)
      if (!owns(owner)) return
      if (selectedID() === item.id && !(activeBefore && canvas?.contains(activeBefore))) {
        window.requestAnimationFrame(() => {
          if (!owns(owner) || selectedID() !== item.id || !canvas?.isConnected) return
          const card = canvas.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(item.id)}"], [aria-selected="true"]`)
          card?.scrollIntoView({ block: "nearest" })
        })
      }
      const reconciled = reconcileGallerySelectionAfterReload({
        selectedID: selectedID(),
        selectionOrigin,
        previousIndex,
        nextItems: items(),
      })
      if (reconciled.action === "select") {
        const replacement = items()[reconciled.itemIndex]
        if (replacement) {
          selectionOrigin = "gallery"
          setSelectedID(replacement.id)
          setDirectSelectedItem(replacement)
        }
      } else if (reconciled.action === "close_empty") {
        const hadInspectorFocus = Boolean(inspector()?.contains(document.activeElement))
        selectionOrigin = "direct"
        setSelectedID(null)
        setDirectSelectedItem(null)
        setInspectorExpanded(false)
        if (hadInspectorFocus) {
          window.requestAnimationFrame(() => {
            if (!owns(owner) || selectedID()) return
            const target =
              canvas?.querySelector<HTMLElement>('[data-ui="artifact-space-empty"] button:not([disabled])') ??
              document.getElementById("artifactSpaceTitle")
            target?.focus({ preventScroll: true })
          })
        }
      }
    } catch (cause) {
      pendingCanvasFocus = null
      if (!owns(owner)) return
      reportError({
        id: "artifact-space-pin",
        title: t("common.error"),
        message: t(nextPinned ? "space.action.pin" : "space.action.unpin"),
        details: formatErrorDetails(cause),
      })
    } finally {
      if (owns(owner)) setPinBusy(false)
    }
  }

  async function handleDownload(item: ArtifactSpaceItem): Promise<void> {
    const owner = queryOwner
    if (!owns(owner) || downloadBusy()) return
    setDownloadBusy(true)
    try {
      const downloaded = await downloadArtifactSpaceItem(item, { authority, signal: owner.signal })
      if (!downloaded) throw new Error("Artifact Space download returned false")
    } catch (cause) {
      if (!owns(owner)) return
      reportError({
        id: "artifact-space-download",
        title: t("common.error"),
        message: t("file.download_failed"),
        details: formatErrorDetails(cause),
      })
    } finally {
      if (owns(owner)) setDownloadBusy(false)
    }
  }

  const handleSelectItem = (item: ArtifactSpaceItem) => {
    setMissingLinkEntryID(null)
    incomingEntryID = null
    selectionOrigin = "gallery"
    opener = triggerFor(item.id)
    focusOrigin = document.activeElement
    setSelectedID(item.id)
    setDirectSelectedItem(item)
  }

  function triggerFor(id: string) {
    return canvas?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(id)}"] :is(.artifact-space-card__trigger, .artifact-space-row__main)`)
  }

  function handleCloseInspector() {
    dismissInspector(opener)
  }

  function dismissInspector(originatingControl: Element | null) {
    const retiring = inspector()
    const id = selectedID()
    const owner = queryOwner
    const origin = opener
    opener = undefined
    focusOrigin = null
    incomingEntryID = null
    setSelectedID(null)
    setDirectSelectedItem(null)
    setInspectorExpanded(false)
    queueMicrotask(() => {
      if (!owns(owner) || selectedID() || !ownsFocus(originatingControl, retiring)) return
      const target = (id && triggerFor(id)) || (origin?.isConnected ? origin : undefined) || document.getElementById("artifactSpaceTitle")
      if (!target) return
      target.focus({ preventScroll: true })
      requestAnimationFrame(() => {
        if (!owns(owner) || selectedID()) return
        const currentTarget = (id && triggerFor(id)) || (target.isConnected ? target : undefined)
        if (!currentTarget) return
        if (document.activeElement !== currentTarget) return
        currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })
      })
    })
  }

  const selectedItemID = createMemo(() => selectedItem()?.id ?? null)

  createEffect(on(selectedItemID, (id, previousID) => {
    if (!id || id === previousID) return
    const owner = queryOwner
    const origin = focusOrigin
    queueMicrotask(() => {
      if (owns(owner) && selectedID() === id && ownsFocus(origin))
        canvas?.parentElement?.querySelector<HTMLElement>('[data-ui="space-inspector-close"]')?.focus({ preventScroll: true })
    })
    requestAnimationFrame(() => {
      if (!owns(owner) || selectedID() !== id) return
      triggerFor(id)?.scrollIntoView({ block: "nearest", inline: "nearest" })
    })
  }))

  return {
    searchInput, setSearchInput, setDirectory, category, setCategory, setOwnerKind, pinnedOnly, setPinnedOnly,
    includeArchived, setIncludeArchived, includeForkCopies, setIncludeForkCopies, sort, setSort, layout,
    setLayout, items, facets, nextCursor, loading, loadingMore, error, missingLinkEntryID,
    dismissMissingLink: () => setMissingLinkEntryID(null),
    selectedID, selectedItemID, inspectorExpanded,
    setInspectorExpanded, pinBusy, downloadBusy, reload, loadMore, selectedItem, projectOptions,
    selectedProjectOption, ownerOptions, selectedOwnerOption, sortOptions, selectedSortOption,
    readState, hasActiveFilters, clearAllFilters, handleTogglePin, handleDownload, handleSelectItem, handleCloseInspector,
    get canvas() { return canvas },
    set canvas(value: typeof canvas) { canvas = value },
    get categoriesNav() { return categoriesNav },
    set categoriesNav(value: typeof categoriesNav) { categoriesNav = value },
  }
}
