import { Key } from "@solid-primitives/keyed"
import { createMemo, For, Match, Show, Switch, untrack } from "solid-js"
import { ARTIFACT_SPACE_CATEGORIES, type ArtifactSpaceCategory, type ArtifactSpaceItem } from "@opencorvus-ai/transport-protocol"
import {
  artifactSpaceCategoryIcon,
  artifactSpaceCategoryLabelKey,
  resolveArtifactSpaceEmptyState,
  type ArtifactSpaceProjectOption,
} from "../services/artifact-space"
import { captureApiAuthority } from "../services/api"
import { formatErrorDetails } from "../services/diagnostics"
import { localeTag, t } from "../utils/i18n"
import { isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import { formatLocalizedSessionTitle } from "../utils/session-title"
import { buildDisambiguatedTitleParts } from "../utils/task-display-title"
import { ArtifactSpaceCard } from "./ArtifactSpaceCard"
import { ArtifactSpaceInspector } from "./ArtifactSpaceInspector"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"
import { SelectControl } from "./ui/SelectControl"
import { createSpaceGallery, type ArtifactSpaceProps } from "./ArtifactSpace.gallery"

export type { ArtifactSpaceProps } from "./ArtifactSpace.gallery"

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
  const state = createSpaceGallery(props)
  const {
    searchInput, setSearchInput, setDirectory, category, setCategory, setOwnerKind, pinnedOnly, setPinnedOnly,
    includeArchived, setIncludeArchived, includeForkCopies, setIncludeForkCopies, sort, setSort, layout,
    setLayout, items, facets, nextCursor, loading, loadingMore, error, selectedID, selectedItemID, inspectorExpanded,
    setInspectorExpanded, pinBusy, downloadBusy, reload, loadMore, selectedItem, projectOptions,
    selectedProjectOption, ownerOptions, selectedOwnerOption, sortOptions, selectedSortOption,
    readState, hasActiveFilters, clearAllFilters, handleTogglePin, handleDownload, handleSelectItem, handleCloseInspector,
  } = state
  const empty = () => resolveArtifactSpaceEmptyState({
    hasActiveFilters: hasActiveFilters(), includeArchived: includeArchived(),
  })
  let searchInputRef: HTMLInputElement | undefined
  let includeArchivedRef: HTMLButtonElement | undefined
  let refreshButtonRef: HTMLButtonElement | undefined
  type OwnerFilterOption = ReturnType<typeof ownerOptions>[number]
  type SortFilterOption = ReturnType<typeof sortOptions>[number]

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
        if (
          target?.closest(
            '[role="dialog"], [role="menu"], [role="listbox"], input:not([type="radio"]):not([type="checkbox"]):not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, [contenteditable="true"]',
          )
        ) {
          return
        }
        event.preventDefault()
        if (inspectorExpanded()) {
          setInspectorExpanded(false)
          queueMicrotask(() => {
            const expandButton = document.querySelector<HTMLElement>('[data-ui="space-inspector-expand"]')
            if (expandButton?.isConnected) expandButton.focus({ preventScroll: true })
          })
          return
        }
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
            ref={refreshButtonRef}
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
          inputRef={(element) => { searchInputRef = element }}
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
            ref={(element) => { includeArchivedRef = element }}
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

      <nav ref={state.categoriesNav} class="artifact-space__categories" aria-label={t("space.filter.category")} data-ui="artifact-space-categories">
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
        <div ref={state.canvas} class="artifact-space__canvas" data-ui="artifact-space-canvas">
          <Show when={state.missingLinkEntryID()}>
            {(missingID) => (
              <div class="artifact-space__feedback" data-ui="artifact-space-missing-link">
                <Feedback
                  tone="warning"
                  title={t("workspace.location_open_failed_title")}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      data-ui="artifact-space-missing-link-dismiss"
                      onClick={(event) => {
                        const active = document.activeElement
                        if (active === event.currentTarget || active?.closest('[data-ui="artifact-space-missing-link"]')) {
                          document.getElementById("artifactSpaceTitle")?.focus({ preventScroll: true })
                        }
                        state.dismissMissingLink()
                      }}
                    >
                      {t("common.close")}
                    </Button>
                  }
                >
                  <code>{missingID()}</code>
                </Feedback>
              </div>
            )}
          </Show>

          <Show when={error()}>
            {(err) => (
              <div class="artifact-space__feedback">
                <Feedback
                  tone="error"
                  title={t("space.error.load_failed")}
                  details={formatErrorDetails(err())}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      onClick={(event) => {
                        const active = document.activeElement
                        if (active === event.currentTarget || active?.closest(".artifact-space__feedback")) {
                          refreshButtonRef?.focus({ preventScroll: true })
                        }
                        void reload(true)
                      }}
                    >
                      {t("common.retry")}
                    </Button>
                  }
                >
                  {t("space.error.load_failed_hint")}
                </Feedback>
              </div>
            )}
          </Show>

          <Switch>
            <Match when={readState() === "loading"}>
              <div class="artifact-space__empty" role="status">
                <Icon name="loading" size="large" />
                <strong>{t("space.loading")}</strong>
              </div>
            </Match>
            <Match when={readState() === "empty"}>
              <div class="artifact-space__empty" data-ui="artifact-space-empty">
                <span class="artifact-space__empty-icon" aria-hidden="true">
                  <Icon name="expert-squad-catalog" size="large" />
                </span>
                <strong>{t(empty().titleKey)}</strong>
                <p>{t(empty().descKey)}</p>
                <Show when={empty().action === "clear_filters"}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    onClick={() => {
                      if (searchInputRef?.isConnected) searchInputRef.focus({ preventScroll: true })
                      clearAllFilters()
                    }}
                  >
                    {t("files.clear_filters")}
                  </Button>
                </Show>
                <Show when={empty().action === "include_archived"}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    data-ui="space-empty-include-archived"
                    onClick={() => {
                      if (includeArchivedRef?.isConnected) includeArchivedRef.focus({ preventScroll: true })
                      setIncludeArchived(true)
                    }}
                  >
                    {t("space.empty.include_archived_action")}
                  </Button>
                </Show>
              </div>
            </Match>
            <Match when={readState() === "items"}>
              {(() => {
                const pinDisambiguators = createMemo(() => {
                  const parts = buildDisambiguatedTitleParts(
                    items().map((entry) => ({
                      id: entry.id,
                      title: `${entry.title.trim()}\0${formatLocalizedSessionTitle(entry.ownerTitle).trim()}`,
                    })),
                  )
                  const suffixes = new Map<string, string>()
                  for (const [id, entry] of parts) {
                    if (entry.suffix) suffixes.set(id, entry.suffix)
                  }
                  return suffixes
                })
                return (
                  <div
                    class={layout() === "grid" ? "artifact-space__grid" : "artifact-space__list"}
                    data-layout={layout()}
                  >
                    <Key each={items()} by="id">
                      {(item) => (
                        <ArtifactSpaceCard
                          item={item()}
                          layout={layout()}
                          sort={sort()}
                          selected={selectedID() === item().id}
                          pinBusy={pinBusy()}
                          downloadBusy={downloadBusy()}
                          pinDisambiguator={item().disambiguator ?? pinDisambiguators().get(item().id)}
                          onSelect={handleSelectItem}
                          onTogglePin={(entry) => void handleTogglePin(entry)}
                          onDownload={(entry) => void handleDownload(entry)}
                          onJumpToSource={(entry) => void props.onJumpToSource(entry)}
                        />
                      )}
                    </Key>
                  </div>
                )
              })()}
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
            </Match>
          </Switch>
        </div>

        <Show when={selectedItemID()} keyed>
          {(id) => {
            const initial = untrack(selectedItem)!
            const boundItem = createMemo<ArtifactSpaceItem>((prev) => {
              const current = selectedItem()
              return current && current.id === id ? current : prev
            }, initial)
            return (
              <ArtifactSpaceInspector
                item={boundItem()}
                sort={sort()}
                expanded={inspectorExpanded()}
                pinBusy={pinBusy()}
                downloadBusy={downloadBusy()}
                onToggleExpanded={() => setInspectorExpanded((value) => !value)}
                onClose={handleCloseInspector}
                onTogglePin={(entry) => void handleTogglePin(entry)}
                onDownload={(entry) => void handleDownload(entry)}
                onJumpToSource={(entry) => void props.onJumpToSource(entry)}
                onQuoteInChat={(entry) => void props.onQuoteInChat(entry)}
              />
            )
          }}
        </Show>
      </div>
    </section>
  )
}
