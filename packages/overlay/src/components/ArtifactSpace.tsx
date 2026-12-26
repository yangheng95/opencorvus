import { Key } from "@solid-primitives/keyed"
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import {
  ARTIFACT_SPACE_CATEGORIES,
  type ArtifactSpaceCategory,
  type ArtifactSpaceCursor,
  type ArtifactSpaceFacets,
  type ArtifactSpaceItem,
  type ArtifactSpaceOwnerKind,
  type ArtifactSpaceSort,
} from "@opencorvus-ai/transport-protocol"
import {
  artifactSpaceCategoryIcon,
  artifactSpaceCategoryLabelKey,
  artifactSpaceOwnerKindLabelKey,
  artifactSpaceRefreshToken,
  artifactSpaceRemovalHint,
  buildArtifactSpaceProjectOptions,
  createArtifactSpaceRefresh,
  downloadArtifactSpaceItem,
  EMPTY_ARTIFACT_SPACE_FACETS,
  getArtifactSpaceEntry,
  listArtifactSpace,
  matchesArtifactSpaceRemoval,
  readArtifactSpaceWindow,
  mergeArtifactSpaceItems,
  pendingArtifactSpaceIntent,
  sameSpaceDirectory,
  setArtifactSpacePin,
  setPendingArtifactSpaceIntent,
  type ArtifactSpaceProjectOption,
} from "../services/artifact-space"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { replaceWorkspaceLocation } from "../services/workspace-location"
import { activeDirectory } from "../services/workspace"
import { localeTag, t } from "../utils/i18n"
import { isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import { ArtifactSpaceCard } from "./ArtifactSpaceCard"
import { ArtifactSpaceInspector } from "./ArtifactSpaceInspector"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"
import { SelectControl } from "./ui/SelectControl"

export interface ArtifactSpaceProps {
  active: () => boolean
  projectDirectories: readonly string[]
  onJumpToSource: (item: ArtifactSpaceItem) => void | Promise<void>
  onQuoteInChat: (item: ArtifactSpaceItem) => void | Promise<void>
}

const DELIVERABLE_CATEGORIES: readonly ArtifactSpaceCategory[] = ARTIFACT_SPACE_CATEGORIES.filter(
  (category) => category !== "screenshot",
)

export function ArtifactSpace(props: ArtifactSpaceProps) {
  return (
    <Show when={captureApiAuthority()} keyed>
      {(authority) => <SpaceGallery {...props} authority={authority} />}
    </Show>
  )
}

function SpaceGallery(props: ArtifactSpaceProps & { authority: ReturnType<typeof captureApiAuthority> }) {
  const authority = props.authority
  let canvas: HTMLDivElement | undefined
  let categoriesNav: HTMLElement | undefined
  let opener: HTMLElement | undefined
  let queryOwner = new AbortController()
  let consumedIntent: { id: string } | undefined
  let deepLinkSelectedID: string | null = null
  let consumedRemovalSeq = 0
  const [incoming, setIncoming] = createSignal<{ id: string }>()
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
  const [loading, setLoading] = createSignal(false)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [error, setError] = createSignal<unknown>(null)

  const [selectedID, setSelectedID] = createSignal<string | null>(null)
  const [directSelectedItem, setDirectSelectedItem] = createSignal<ArtifactSpaceItem | null>(null)
  const [inspectorExpanded, setInspectorExpanded] = createSignal(false)
  const [pinBusyID, setPinBusyID] = createSignal<string | null>(null)
  const [downloadBusyID, setDownloadBusyID] = createSignal<string | null>(null)

  let searchTimer: number | undefined
  let activeFetchController: AbortController | undefined
  let activeMoreController: AbortController | undefined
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

  // Apply deep-link / incoming navigation intent (e.g. URL `?surface=space` or Right Dock "View all in Space").
  createEffect(() => {
    const intent = pendingArtifactSpaceIntent()
    if (!intent || !props.active()) return
    setPendingArtifactSpaceIntent(null)
    if (intent.resetFilters) {
      setSearchInput("")
      setDebouncedSearch("")
      setPinnedOnly(false)
      setIncludeArchived(false)
      setIncludeForkCopies(false)
      setCategory("all")
      setOwnerKind("all")
      if (!intent.entryID) {
        setSelectedID(null)
        setDirectSelectedItem(null)
        setInspectorExpanded(false)
      }
    }
    if (intent.directory !== undefined) setDirectory(intent.directory)
    if (intent.category !== undefined) setCategory(intent.category)
    if (intent.entryID) setIncoming({ id: intent.entryID })
  })

  // Keep URL synchronized while Space is the active primary surface.
  createEffect(() => {
    if (!props.active()) return
    const currentCategory = category()
    const currentDir = directory().trim()
    const currentEntry = selectedID()
    replaceWorkspaceLocation({
      kind: "space",
      ...(currentDir ? { directory: currentDir } : {}),
      ...(currentCategory !== "all" ? { category: currentCategory } : {}),
      ...(currentEntry ? { entryID: currentEntry } : {}),
    })
  })

  const queryParams = createMemo(() => {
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
      sort: sort(),
      limit: 40,
    }
  })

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
    try {
      const page = await readArtifactSpaceWindow(baseParams, goal, { authority, signal: controller.signal })
      if (!current()) return
      const top = canvas?.scrollTop
      batch(() => {
        setItems(page.items)
        setFacets(page.facets)
        setNextCursor(page.nextCursor)
      })
      if (preserveItems) {
        const activeID = selectedID()
        if (activeID && activeID !== deepLinkSelectedID && !page.items.some((row) => row.id === activeID)) {
          handleCloseInspector()
        }
      }
      if (preserveItems && canvas && top !== undefined) canvas.scrollTop = top
    } catch (cause) {
      if (current()) setError(cause)
    } finally {
      if (activeFetchController === controller) {
        activeFetchController = undefined
        if (current()) setLoading(false)
        background.settle()
      }
    }
  }

  async function loadMore(): Promise<void> {
    const cursor = nextCursor()
    if (!cursor || activeFetchController || loading() || loadingMore()) return
    activeMoreController?.abort()
    const controller = new AbortController()
    activeMoreController = controller
    const owner = queryOwner
    const seq = fetchSequence
    setLoadingMore(true)
    try {
      const page = await listArtifactSpace({ ...queryParams(), cursor }, { authority, signal: controller.signal })
      if (!owns(owner) || seq !== fetchSequence) return
      setItems((prev) => mergeArtifactSpaceItems(prev, page.items))
      setFacets(page.facets)
      setNextCursor(page.nextCursor)
    } catch (cause) {
      if (!owns(owner) || seq !== fetchSequence) return
      if (cause instanceof DOMException && cause.name === "AbortError") return
      reportError({
        id: "artifact-space-load-more",
        title: t("space.error.load_failed"),
        message: cause instanceof Error ? cause.message : String(cause),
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
  createEffect(on([props.active, queryParams, incoming], ([active, , intent]) => {
    queryOwner.abort()
    queryOwner = new AbortController()
    activeFetchController?.abort()
    activeMoreController?.abort()
    background.reset()
    setPinBusyID(null)
    setDownloadBusyID(null)
    setLoadingMore(false)
    setLoading(false)
    setError(null)
    setItems([])
    setNextCursor(null)
    setFacets(EMPTY_ARTIFACT_SPACE_FACETS)
    setDirectSelectedItem(null)
    setInspectorExpanded(false)
    opener = undefined
    const entry = intent && intent !== consumedIntent ? intent.id : null
    consumedIntent = intent
    deepLinkSelectedID = entry
    setSelectedID(entry)
    if (active && isApiAuthorityCurrent(authority)) void reload()
  }))

  createEffect(on([selectedID, items], ([id, rows]) => {
    if (!id || !props.active()) return
    const found = rows.find(row => row.id === id)
    if (found) {
      setDirectSelectedItem(found)
      return
    }
    const owner = queryOwner
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const current = () => owns(owner) && !controller.signal.aborted && selectedID() === id
    void getArtifactSpaceEntry(id, { authority, signal: controller.signal }).then(entry => {
      if (!current()) return
      if (entry.id !== id) throw new TypeError("Artifact Space detail identity mismatch")
      setDirectSelectedItem(entry)
    }).catch(cause => {
      if (!current()) return
      if (cause instanceof ApiError && cause.status === 404) handleCloseInspector()
      else setError(cause)
    })
  }))

  createEffect(on(artifactSpaceRefreshToken, () => {
    if (!props.active()) return
    const removal = artifactSpaceRemovalHint()
    if (removal && removal.seq > consumedRemovalSeq) {
      consumedRemovalSeq = removal.seq
      const current = selectedItem()
      if (current && matchesArtifactSpaceRemoval(current, removal.hint)) {
        handleCloseInspector()
      }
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

  const hasActiveFilters = () =>
    Boolean(debouncedSearch()) ||
    Boolean(directory().trim()) ||
    category() !== "all" ||
    ownerKind() !== "all" ||
    pinnedOnly() ||
    includeArchived() ||
    includeForkCopies()

  const clearAllFilters = () => {
    setSearchInput("")
    setDebouncedSearch("")
    setDirectory("")
    setCategory("all")
    setOwnerKind("all")
    setPinnedOnly(false)
    setIncludeArchived(false)
    setIncludeForkCopies(false)
  }

  async function handleTogglePin(item: ArtifactSpaceItem): Promise<void> {
    const owner = queryOwner
    if (!owns(owner) || pinBusyID()) return
    setPinBusyID(item.id)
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
      void reload(true)
    } catch (cause) {
      if (!owns(owner)) return
      reportError({
        id: "artifact-space-pin",
        title: t("common.error"),
        message: cause instanceof Error ? cause.message : String(cause),
        details: formatErrorDetails(cause),
      })
    } finally {
      if (owns(owner)) setPinBusyID(null)
    }
  }

  async function handleDownload(item: ArtifactSpaceItem): Promise<void> {
    const owner = queryOwner
    if (!owns(owner) || downloadBusyID()) return
    setDownloadBusyID(item.id)
    try {
      await downloadArtifactSpaceItem(item, { authority, signal: owner.signal })
    } catch (cause) {
      if (!owns(owner)) return
      reportError({
        id: "artifact-space-download",
        title: t("common.error"),
        message: cause instanceof Error ? cause.message : String(cause),
        details: formatErrorDetails(cause),
      })
    } finally {
      if (owns(owner)) setDownloadBusyID(null)
    }
  }

  const handleSelectItem = (item: ArtifactSpaceItem) => {
    deepLinkSelectedID = null
    opener = triggerFor(item.id)
    setSelectedID(item.id)
    setDirectSelectedItem(item)
  }

  function triggerFor(id: string) {
    return canvas?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(id)}"] :is(.artifact-space-card__trigger, .artifact-space-row__main)`)
  }

  function handleCloseInspector() {
    const id = selectedID()
    const owner = queryOwner
    const origin = opener
    opener = undefined
    deepLinkSelectedID = null
    queueMicrotask(() => {
      if (!owns(owner) || selectedID()) return
      const target = origin?.isConnected ? origin : (id && triggerFor(id)) || document.getElementById("artifactSpaceTitle")
      target?.focus({ preventScroll: true })
    })
    setSelectedID(null)
    setDirectSelectedItem(null)
    setInspectorExpanded(false)
  }

  createEffect(on(() => selectedItem()?.id, id => {
    if (!id) return
    const owner = queryOwner
    queueMicrotask(() => {
      if (owns(owner) && selectedID() === id)
        canvas?.parentElement?.querySelector<HTMLElement>('[data-ui="space-inspector-close"]')?.focus({ preventScroll: true })
    })
  }))

  return (
    <section
      class="artifact-space"
      data-ui="artifact-space"
      data-inspector-open={String(Boolean(selectedItem()))}
      data-inspector-expanded={String(Boolean(selectedItem() && inspectorExpanded()))}
      aria-labelledby="artifactSpaceTitle"
      onKeyDown={(event) => {
        if (event.defaultPrevented || !selectedItem() || isImeKeyboardEvent(event) || !isPlainEscapeKey(event)) return
        const target = event.target instanceof Element ? event.target : null
        if (target?.closest('[role="dialog"], [role="menu"], [role="listbox"], input, textarea, [contenteditable="true"]')) {
          return
        }
        event.preventDefault()
        handleCloseInspector()
      }}
    >
      <header class="artifact-space__header">
        <div class="artifact-space__heading">
          <span class="artifact-space__heading-icon" aria-hidden="true">
            <Icon name="expert-squad-catalog" size="large" />
          </span>
          <div>
            <h1 id="artifactSpaceTitle" tabIndex={-1}>
              {t("space.title")}
            </h1>
            <p>{t("space.subtitle")}</p>
          </div>
        </div>
        <div class="artifact-space__header-actions">
          <SegmentedControl<"grid" | "list">
            size="sm"
            value={layout()}
            ariaLabel={t("space.layout.label")}
            options={[
              { value: "grid", label: t("space.layout.grid") },
              { value: "list", label: t("space.layout.list") },
            ]}
            onChange={setLayout}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-ui="space-refresh"
            aria-busy={loading() || undefined}
            title={t("common.refresh")}
            aria-label={t("common.refresh")}
            onClick={() => void reload(true)}
          >
            <Icon name={loading() ? "loading" : "refresh"} size="medium" />
          </Button>
        </div>
      </header>

      <div class="artifact-space__toolbar" data-ui="artifact-space-toolbar">
        <SearchField
          size="sm"
          clearable
          class="artifact-space__search"
          inputDataUI="space-search-input"
          clearDataUI="space-search-clear"
          value={searchInput()}
          placeholder={t("space.search_placeholder")}
          clearLabel={t("common.clear")}
          onValueChange={setSearchInput}
        />
        <div class="artifact-space__project-filter">
          <SelectControl<ArtifactSpaceProjectOption>
            value={selectedProjectOption()}
            options={projectOptions()}
            optionValue="value"
            optionTextValue="label"
            renderValue={(selected) => selected?.label ?? t("space.filter.all_projects")}
            renderOptionLabel={(option) => option.label}
            triggerDataUI="space-project-filter"
            ariaLabel={t("space.filter.project")}
            disallowEmptySelection
            sameWidth={false}
            onChange={(next) => setDirectory(next?.value ?? "")}
          />
        </div>
        <div class="artifact-space__owner-filter">
          <SelectControl<OwnerFilterOption>
            value={selectedOwnerOption()}
            options={ownerOptions()}
            optionValue="value"
            optionTextValue="label"
            renderValue={(selected) => selected?.label ?? t("space.filter.all_sources")}
            renderOptionLabel={(option) => option.label}
            triggerDataUI="space-source-filter"
            ariaLabel={t("space.filter.source")}
            disallowEmptySelection
            sameWidth={false}
            onChange={(next) => {
              if (next) setOwnerKind(next.value)
            }}
          />
        </div>
        <div class="artifact-space__sort">
          <SelectControl<SortFilterOption>
            value={selectedSortOption()}
            options={sortOptions()}
            optionValue="value"
            optionTextValue="label"
            renderValue={(selected) => selected?.label ?? t("space.sort.newest")}
            renderOptionLabel={(option) => option.label}
            triggerDataUI="space-sort-filter"
            ariaLabel={t("space.sort.label")}
            disallowEmptySelection
            onChange={(next) => {
              if (next) setSort(next.value)
            }}
          />
        </div>
        <div class="artifact-space__toggles">
          <Button
            type="button"
            variant={pinnedOnly() ? "solid" : "outline"}
            size="sm"
            tone="neutral"
            data-ui="space-filter-pinned"
            aria-pressed={pinnedOnly()}
            onClick={() => setPinnedOnly((value) => !value)}
          >
            <Icon name="pin" size="compact" />
            <span>
              {t("space.filter.pinned")}
              <Show when={facets().pinned > 0}>
                {` (${facets().pinned.toLocaleString(localeTag())})`}
              </Show>
            </span>
          </Button>
          <Button
            type="button"
            variant={includeArchived() ? "solid" : "ghost"}
            size="sm"
            tone="neutral"
            data-ui="space-filter-archived"
            aria-pressed={includeArchived()}
            onClick={() => setIncludeArchived((value) => !value)}
          >
            <Icon name="archive" size="compact" />
            <span>{t("space.filter.include_archived")}</span>
          </Button>
          <Button
            type="button"
            variant={includeForkCopies() ? "solid" : "ghost"}
            size="sm"
            tone="neutral"
            data-ui="space-filter-forks"
            aria-pressed={includeForkCopies()}
            onClick={() => setIncludeForkCopies((value) => !value)}
          >
            <Icon name="git-fork" size="compact" />
            <span>{t("space.filter.include_forks")}</span>
          </Button>
        </div>
      </div>

      <nav ref={categoriesNav} class="artifact-space__categories" aria-label={t("space.filter.category")} data-ui="artifact-space-categories">
        <button
          type="button"
          class="artifact-space-chip"
          data-active={category() === "all" ? "true" : undefined}
          aria-pressed={category() === "all"}
          onClick={() => setCategory("all")}
        >
          <span>{t("space.category.all")}</span>
          <small>{facets().total.toLocaleString(localeTag())}</small>
        </button>
        <For each={DELIVERABLE_CATEGORIES}>
          {(cat) => {
            const count = () => facets().byCategory[cat] ?? 0
            return (
              <Show when={count() > 0 || category() === cat}>
                <button
                  type="button"
                  class="artifact-space-chip"
                  data-category={cat}
                  data-active={category() === cat ? "true" : undefined}
                  aria-pressed={category() === cat}
                  onClick={() => setCategory(cat)}
                >
                  <Icon name={artifactSpaceCategoryIcon(cat)} size="compact" />
                  <span>{t(artifactSpaceCategoryLabelKey(cat))}</span>
                  <small>{count().toLocaleString(localeTag())}</small>
                </button>
              </Show>
            )
          }}
        </For>
        <Show when={facets().screenshots > 0 || category() === "screenshot"}>
          <span class="artifact-space__categories-sep" aria-hidden="true" />
          <button
            type="button"
            class="artifact-space-chip"
            data-category="screenshot"
            data-active={category() === "screenshot" ? "true" : undefined}
            aria-pressed={category() === "screenshot"}
            onClick={() => setCategory("screenshot")}
          >
            <Icon name="screenshots" size="compact" />
            <span>{t("space.category.screenshot")}</span>
            <small>{facets().screenshots.toLocaleString(localeTag())}</small>
          </button>
        </Show>
      </nav>

      <div class="artifact-space__workspace">
        <div ref={canvas} class="artifact-space__canvas" data-ui="artifact-space-canvas">
          <Show when={error()}>
            {(err) => (
              <div class="artifact-space__feedback">
                <Feedback
                  tone="error"
                  title={t("space.error.load_failed")}
                  details={formatErrorDetails(err())}
                  actions={
                    <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => void reload(true)}>
                      {t("common.retry")}
                    </Button>
                  }
                >
                  {t("space.error.load_failed_hint")}
                </Feedback>
              </div>
            )}
          </Show>

          <Show
            when={!loading() || items().length > 0}
            fallback={
              <div class="artifact-space__empty" role="status">
                <Icon name="loading" size="large" />
                <strong>{t("space.loading")}</strong>
              </div>
            }
          >
            <Show
              when={items().length > 0}
              fallback={
                <div class="artifact-space__empty" data-ui="artifact-space-empty">
                  <span class="artifact-space__empty-icon" aria-hidden="true">
                    <Icon name="expert-squad-catalog" size="large" />
                  </span>
                  <strong>{t(hasActiveFilters() ? "space.empty.filtered_title" : "space.empty.title")}</strong>
                  <p>{t(hasActiveFilters() ? "space.empty.filtered_desc" : "space.empty.desc")}</p>
                  <Show when={hasActiveFilters()}>
                    <Button type="button" variant="outline" size="sm" tone="neutral" onClick={clearAllFilters}>
                      {t("files.clear_filters")}
                    </Button>
                  </Show>
                </div>
              }
            >
              <div
                class={layout() === "grid" ? "artifact-space__grid" : "artifact-space__list"}
                data-layout={layout()}
              >
                <Key each={items()} by="id">
                  {(item) => (
                    <ArtifactSpaceCard
                      item={item()}
                      layout={layout()}
                      selected={selectedID() === item().id}
                      pinBusy={pinBusyID() === item().id}
                      downloadBusy={downloadBusyID() === item().id}
                      onSelect={handleSelectItem}
                      onTogglePin={(entry) => void handleTogglePin(entry)}
                      onDownload={(entry) => void handleDownload(entry)}
                      onJumpToSource={(entry) => void props.onJumpToSource(entry)}
                    />
                  )}
                </Key>
              </div>
              <Show when={nextCursor()}>
                <div class="artifact-space__load-more">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    aria-disabled={loadingMore() || undefined}
                    aria-busy={loadingMore() || undefined}
                    onClick={() => void loadMore()}
                  >
                    {t(loadingMore() ? "space.loading_more" : "space.load_more")}
                  </Button>
                </div>
              </Show>
            </Show>
          </Show>
        </div>

        <Show when={selectedItem()}>
          {(item) => (
            <ArtifactSpaceInspector
              item={item()}
              expanded={inspectorExpanded()}
              pinBusy={pinBusyID() === item().id}
              downloadBusy={downloadBusyID() === item().id}
              onToggleExpanded={() => setInspectorExpanded((value) => !value)}
              onClose={handleCloseInspector}
              onTogglePin={(entry) => void handleTogglePin(entry)}
              onDownload={(entry) => void handleDownload(entry)}
              onJumpToSource={(entry) => void props.onJumpToSource(entry)}
              onQuoteInChat={(entry) => void props.onQuoteInChat(entry)}
            />
          )}
        </Show>
      </div>
    </section>
  )
}
