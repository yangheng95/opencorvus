import { ListboxRoot } from "./ui/Listbox"
import { createMemo, createSignal, For, Show } from "solid-js"
import { Virtualizer } from "virtua/solid"
import { formatNumber, localeTag, t, tc } from "../utils/i18n"
import { isImeKeyboardEvent } from "../utils/keyboard"
import { ChangeLineStats } from "./DiffView"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { SegmentedControl } from "./ui/SegmentedControl"
import { SearchField } from "./ui/SearchField"
import { Feedback } from "./ui/Feedback"
import { Checkbox } from "./ui/Checkbox"
import { DiffPreviewPanel } from "./DiffPreviewPanel"
import { Popover } from "./ui/Popover"
import { reviewFocusFailure } from "../services/review-focus"
import { bulkIndexPaths } from "../utils/git-review"
import type { ReviewSortMode } from "../utils/review-viewed"
import {
  type ChangeStatusFilter,
  type ChangeRowModel,
  type ChangeRowCollectionNode,
  shortCommit,
  ChangeRow,
} from "./FileChangesView.rows"
import {
  ESTIMATED_CHANGE_ROW_HEIGHT,
  VIRTUAL_CHANGE_ROW_BUFFER_PIXELS,
  ChangesVirtualWindow,
  ChangesVirtualItem,
} from "./FileChangesView.virtual"
import { createFileChangesModel, type FileChangesViewProps } from "./file-changes-model"

export { type FileChangesViewProps } from "./file-changes-model"

export function FileChangesView(props: FileChangesViewProps) {
  const {
    refs, cancelVirtualRowFocus, pinCurrentSelection, filterQuery, setFilterQuery, statusFilter, setStatusFilter,
    sortMode, setSortMode, hideNonTextFiles, setHideNonTextFiles, hideReviewed, setHideReviewed, fileListVisible,
    setFileListVisible, collapsed, showList, toggleScope, fileControlsID, fileListID, filterKeyboardHintID,
    sharedVirtualGroupID, clearFilters, groups, files, summary, hasGroupLabels, summaryCommitRef, allRows,
    isRowViewed, reviewedCount, filteredRows, markAllReviewed, resetAllReviewed, toggleRowViewed, visibleGroups,
    filteredByKey, shouldShowFilter, shouldVirtualizeRows, sharedVirtualGroup, disallowEmptySelection, listState,
    selectedRow, selectedDiffTarget, statusCounts, statusFilterOptions, selectRow, selectedRowPosition, selectAdjacentRow,
    keyboardDelegate, canBrowseFilterResults, settleVirtualRowFocus, onListShortcutKeyDown, scrollToFocusedRow,
    onFilterKeyDown,
  } = createFileChangesModel(props)

  const [narrowFiltersOpen, setNarrowFiltersOpen] = createSignal(false)
  const hasActiveFilter = createMemo(
    () =>
      Boolean(filterQuery().trim()) ||
      statusFilter() !== "all" ||
      hideNonTextFiles() ||
      hideReviewed(),
  )
  const narrowFiltersExpanded = createMemo(() => narrowFiltersOpen() || hasActiveFilter())
  const distinctFileCount = createMemo(() => new Set(allRows().map((row) => row.item.file)).size)
  const unreviewedTargetCount = createMemo(() => {
    const scopeRows = hasActiveFilter() ? filteredRows() : allRows()
    return scopeRows.filter((row) => !isRowViewed(row)).length
  })
  let reviewToolbarEl: HTMLDivElement | undefined

  function runToolbarReviewAction(
    trigger: HTMLButtonElement,
    action: () => void,
    counterpartSelector: string,
  ): void {
    const wasFocused = document.activeElement === trigger
    action()
    if (!wasFocused) return
    queueMicrotask(() => {
      if (trigger.isConnected) return
      const active = document.activeElement
      if (active && active !== document.body && active !== document.documentElement) return
      const next =
        reviewToolbarEl?.querySelector<HTMLElement>(counterpartSelector) ??
        reviewToolbarEl?.querySelector<HTMLElement>('[data-ui="changes-hide-reviewed"] input') ??
        reviewToolbarEl?.querySelector<HTMLElement>("button:not(:disabled)")
      next?.focus({ preventScroll: true })
    })
  }

  return (
    <div class="file-changes-view">
      <Show when={props.showHeading}>
        <div class="file-changes-view__heading oc-section-heading">
          <Icon name="file-document" class="file-changes-view__heading-icon" />
          <span>{t("section.files")}</span>
        </div>
      </Show>
      <Show when={reviewFocusFailure()?.target.taskID === props.scopeKey}>
        <p class="empty-hint" role="alert">
          {t("files.focus_unavailable", { file: reviewFocusFailure()!.target.filePath })}
        </p>
      </Show>
      <Show when={summary().hasUnresolvedChanges && (files().length === 0 || groups().some((group) => (group.unavailableReceipts?.length ?? 0) > 0))}>
        <p class="empty-hint">{t("diff.unresolved_changes")}</p>
      </Show>
      <Show when={files().length > 0}>
        <div class="changes-summary">
          <span data-ui="changes-summary-count">
            {distinctFileCount() !== allRows().length
              ? t("files.recorded_files_and_records", {
                  files: tc("files.file_count", distinctFileCount(), {
                    count: distinctFileCount().toLocaleString(localeTag()),
                  }),
                  records: tc("files.record_count", allRows().length, {
                    count: allRows().length.toLocaleString(localeTag()),
                  }),
                })
              : tc("files.recorded_count", allRows().length, { count: allRows().length.toLocaleString(localeTag()) })}
          </span>
          <span class="changes-total">
            <Show when={statusCounts().conflicted > 0}>
              <span class="change-status" data-status="conflicted">
                {t("rsi.operation.conflict")} · {formatNumber(statusCounts().conflicted)}
              </span>
            </Show>
            <Show when={summaryCommitRef()}>
              <span class="changes-commit" title={`${t("chat.git.commit")} ${summaryCommitRef()}`}>
                {t("chat.git.commit")} {shortCommit(summaryCommitRef())}
              </span>
            </Show>
            <ChangeLineStats {...summary()} labelled aggregate />
          </span>
        </div>

        <div class="changes-review-toolbar" ref={reviewToolbarEl}>
          <Show when={showList()}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              aria-expanded={fileListVisible()}
              aria-controls={`${fileControlsID} ${fileListID}`}
              onClick={() => setFileListVisible((visible) => !visible)}
            >
              {t(fileListVisible() ? "files.hide_record_list" : "files.show_record_list")}
            </Button>
          </Show>
          <span
            class="changes-reviewed-pill"
            data-ui="changes-reviewed-progress"
            data-complete={allRows().length > 0 && reviewedCount() === allRows().length ? "true" : undefined}
            role="status"
          >
            <Icon name="check" size="compact" />
            <span>
              {t("files.reviewed_progress", {
                reviewed: reviewedCount().toLocaleString(localeTag()),
                total: allRows().length.toLocaleString(localeTag()),
              })}
            </span>
          </span>
          <Show when={allRows().length > 1}>
            <Checkbox
              class="changes-hide-reviewed-filter"
              data-ui="changes-hide-reviewed"
              checked={hideReviewed()}
              onChange={setHideReviewed}
            >
              {t("files.hide_reviewed")}
            </Checkbox>
          </Show>
          <Show when={allRows().length > 1 && unreviewedTargetCount() > 0}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              data-ui="changes-mark-all-reviewed"
              title={
                hasActiveFilter()
                  ? t("files.mark_visible_reviewed_hint", {
                      count: filteredRows().length.toLocaleString(localeTag()),
                    })
                  : t("files.mark_all_reviewed_hint")
              }
              onClick={(event) =>
                runToolbarReviewAction(
                  event.currentTarget,
                  markAllReviewed,
                  '[data-ui="changes-reset-reviewed"]',
                )
              }
            >
              {hasActiveFilter()
                ? t("files.mark_visible_reviewed", {
                    count: filteredRows().length.toLocaleString(localeTag()),
                  })
                : t("files.mark_all_reviewed")}
            </Button>
          </Show>
          <Show when={reviewedCount() > 0}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              data-ui="changes-reset-reviewed"
              title={t("files.reset_reviewed_hint")}
              onClick={(event) =>
                runToolbarReviewAction(
                  event.currentTarget,
                  resetAllReviewed,
                  '[data-ui="changes-mark-all-reviewed"]',
                )
              }
            >
              {t("files.reset_reviewed")}
            </Button>
          </Show>
          <Show when={fileListVisible() && sharedVirtualGroup()} keyed>
            {(group) => (
              <span class="changes-shared-group" id={sharedVirtualGroupID} title={group.label}>
                {group.label}
              </span>
            )}
          </Show>
          <Show when={showList() && fileListVisible() && (shouldShowFilter() || allRows().length > 0)}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone={hasActiveFilter() ? "accent" : "neutral"}
              class="changes-narrow-filters-toggle"
              data-ui="changes-filters-toggle"
              aria-expanded={narrowFiltersExpanded()}
              aria-controls={fileControlsID}
              title={t("files.status_filter_label")}
              onClick={() => setNarrowFiltersOpen((open) => !open)}
            >
              <Icon name="search" size="compact" decorative />
              <span>{t("files.status_filter_label")}</span>
            </Button>
          </Show>
          <Popover.Root placement="bottom-end" gutter={6} fitViewport>
            <Popover.Trigger as={Button} type="button" class="changes-reading-guide-trigger" variant="outline" size="sm" tone="neutral">
              <Icon name="info-circle" size="compact" decorative />
              {t("files.reading_help")}
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content class="changes-reading-guide" aria-label={t("files.reading_help")}>
                <p>{t("files.recorded_comparison_hint", { action: t("diff.open_current_file") })}</p>
                <Show when={summary().additions === null || summary().deletions === null}>
                  <p>{t(summary().isText === false ? "diff.non_text" : "files.total_counts_unavailable")}</p>
                </Show>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
        <div class="changes-review-workspace" data-file-list-visible={showList() && fileListVisible()}>
          <Show when={showList()}>
            <div
              id={fileControlsID}
              class="changes-file-controls"
              data-narrow-open={String(narrowFiltersExpanded())}
              hidden={!fileListVisible()}
            >
              <Show when={shouldShowFilter()}>
                <div class="changes-toolbar">
                  <SearchField
                    clearable
                    class="changes-filter-field"
                    inputRef={(element) => {
                      refs.filterInputEl = element
                    }}
                    inputDataUI="file-changes-search-input"
                    value={filterQuery()}
                    placeholder={t("files.filter_placeholder")}
                    ariaDescribedBy={canBrowseFilterResults() ? filterKeyboardHintID : undefined}
                    ariaKeyShortcuts={canBrowseFilterResults() ? "ArrowUp ArrowDown" : undefined}
                    resultFocusTarget={() => canBrowseFilterResults() ? refs.listEl : undefined}
                    onValueChange={setFilterQuery}
                    onKeyDown={onFilterKeyDown}
                    clearLabel={t("files.clear_filter")}
                    clearDataUI="file-changes-search-clear"
                  />
                </div>
              </Show>

              <Show when={canBrowseFilterResults()}>
                <p class="changes-status-explanation" id={filterKeyboardHintID}>{t("files.filter_keyboard_hint")}</p>
              </Show>

              <Show when={allRows().length > 0}>
                <div class="changes-status-strip">
                  <div class="changes-status-filter-group">
                    <SegmentedControl<ChangeStatusFilter>
                      size="sm"
                      options={statusFilterOptions()}
                      value={statusFilter()}
                      onChange={setStatusFilter}
                      onActivate={setStatusFilter}
                      ariaLabel={t("files.status_filter_label")}
                      class="changes-status-filter"
                      itemAttributes={(option) => ({
                        "data-ui": "file-changes-status-filter-option",
                        "data-status": option.value,
                      })}
                    />
                  </div>
                  <div class="changes-filter-summary">
                    <Checkbox
                      class="changes-non-text-filter"
                      data-ui="file-changes-non-text-filter"
                      checked={hideNonTextFiles()}
                      onChange={setHideNonTextFiles}
                    >
                      {t("files.hide_non_text")}
                    </Checkbox>
                    <Show when={allRows().length > 1}>
                      <SegmentedControl<ReviewSortMode>
                        size="sm"
                        class="changes-sort-control"
                        value={sortMode()}
                        ariaLabel={t("files.sort.label")}
                        options={[
                          { value: "default", label: t("files.sort.default") },
                          { value: "changes", label: t("files.sort.changes") },
                          { value: "path", label: t("files.sort.path") },
                        ]}
                        itemAttributes={(option) => ({
                          "data-ui": "changes-sort-option",
                          "data-sort": option.value,
                        })}
                        onChange={setSortMode}
                      />
                    </Show>
                    <p class="changes-status-explanation" role="status" aria-atomic="true">
                      {t("files.filter_result_count", {
                        shown: filteredRows().length.toLocaleString(localeTag()),
                        total: allRows().length.toLocaleString(localeTag()),
                      })}
                    </p>
                  </div>
                </div>
              </Show>

              <Show when={statusFilter() === "changed"}>
                <p class="changes-status-explanation">{t("files.status.changed_hint")}</p>
              </Show>
            </div>
          </Show>
          <div class="changes-review-content">
            <section
              ref={(el) => {
                refs.diffPaneEl = el
              }}
              class="changes-diff-pane"
              aria-label={t("workspace.diff")}
              onFocusIn={pinCurrentSelection}
              onPointerDown={pinCurrentSelection}
              onKeyDown={(event) => {
                if (
                  event.defaultPrevented ||
                  isImeKeyboardEvent(event) ||
                  filteredRows().length <= 1 ||
                  !event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey
                ) {
                  return
                }
                const target = event.target
                if (
                  target instanceof HTMLInputElement ||
                  target instanceof HTMLTextAreaElement ||
                  (target instanceof HTMLElement && target.isContentEditable)
                ) {
                  return
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault()
                  selectAdjacentRow(-1)
                } else if (event.key === "ArrowDown") {
                  event.preventDefault()
                  selectAdjacentRow(1)
                }
              }}
            >
              <Show
                when={filteredRows().length > 0}
                fallback={
                  <div class="changes-filter-empty">
                    <Feedback tone="neutral" actions={
                      <Button type="button" variant="outline" size="sm" tone="neutral" onClick={clearFilters}>
                        {t("files.clear_filters")}
                      </Button>
                    }>
                      {t("files.clear_filters_hint")}
                    </Feedback>
                  </div>
                }
              >
                <DiffPreviewPanel
                  git={props.git}
                  gitScope={
                    selectedRow()?.item.status === "conflicted" ||
                    (selectedRow()?.group.gitScope && props.git?.isScopeDisabled?.(selectedRow()!.group.gitScope!))
                      ? undefined
                      : selectedRow()?.group.gitScope
                  }
                  target={selectedDiffTarget()}
                  currentFilePath={selectedRow()?.item.openPath}
                  scopeKey={props.scopeKey || ""}
                  groups={groups()}
                  directory={props.directory}
                  viewed={selectedRow() ? isRowViewed(selectedRow()!) : false}
                  onToggleViewed={selectedRow() ? () => toggleRowViewed(selectedRow()!) : undefined}
                  filePosition={
                    selectedRowPosition() >= 0 && filteredRows().length > 1
                      ? { index: selectedRowPosition(), total: filteredRows().length }
                      : undefined
                  }
                  onPrevFile={filteredRows().length > 1 ? () => selectAdjacentRow(-1) : undefined}
                  onNextFile={filteredRows().length > 1 ? () => selectAdjacentRow(1) : undefined}
                />
              </Show>
            </section>

            <Show when={showList()}>
              <aside id={fileListID} class="changes-file-pane" hidden={!fileListVisible()} aria-label={t("section.files")}>
                <ListboxRoot<ChangeRowModel>
                  ref={(element) => { refs.listEl = element }}
                  class="changes-list"
                  density="default"
                  data-virtualized={shouldVirtualizeRows() ? "true" : "false"}
                  aria-label={t("section.files")}
                  aria-describedby={fileListVisible() && sharedVirtualGroup() ? sharedVirtualGroupID : undefined}
                  state={listState}
                  keyboardDelegate={keyboardDelegate}
                  disallowEmptySelection={disallowEmptySelection()}
                  virtualized
                  scrollToItem={scrollToFocusedRow}
                  onKeyDown={onListShortcutKeyDown}
                  onFocusIn={pinCurrentSelection}
                  onFocusOut={(event) => {
                    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                      cancelVirtualRowFocus()
                    }
                  }}
                >
                  {(collection) => {
                    const nodeByKey = createMemo(() => {
                      const map = new Map<string, ChangeRowCollectionNode>()
                      for (const node of collection()) {
                        if (node.type === "item") map.set(node.key, node as ChangeRowCollectionNode)
                      }
                      return map
                    })
                    const nodeForRow = (row: ChangeRowModel): ChangeRowCollectionNode => {
                      const node = nodeByKey().get(row.key)
                      if (!node) throw new Error(`missing file change row node: ${row.key}`)
                      return node
                    }

                    return (
                      <Show
                        when={filteredRows().length > 0}
                        fallback={<p class="empty-hint changes-empty-hint">{t("files.no_matches")}</p>}
                      >
                        <Show
                          when={shouldVirtualizeRows()}
                          fallback={
                            <For each={visibleGroups().map((entry) => entry.key)}>
                              {(key) => (
                                <Show when={visibleGroups().find((entry) => entry.key === key)}>
                                  {(entry) => (
                                    <div class="changes-list-group" data-group-id={entry().group.id}>
                                      <Show when={entry().group.gitScope} fallback={
                                        <Show when={hasGroupLabels()}>
                                          <div class="changes-group-header oc-section-heading" title={entry().title}>
                                            <span class="changes-group-label">{entry().label}</span>
                                            <span class="changes-group-meta">
                                              <Show when={entry().group.commitRef}>
                                                <span class="changes-group-commit">
                                                  {shortCommit(entry().group.commitRef)}
                                                </span>
                                              </Show>
                                              <span>{formatNumber(entry().rows.length)}</span>
                                            </span>
                                          </div>
                                        </Show>
                                      }>
                                        {scope => {
                                          const visiblePaths = createMemo(() => bulkIndexPaths(entry().rows))
                                          const isFilteredScope = () => visiblePaths().length < entry().group.changes.length
                                          const scopeDisabled = () => Boolean(props.git?.isScopeDisabled?.(scope()))
                                          return (
                                            <div class="git-section-header" onFocusIn={event => {
                                              // A disclosure or bulk action owns focus independently of the row collection.
                                              event.stopPropagation()
                                              listState.selectionManager().setFocused(false)
                                            }}>
                                              <button type="button" aria-expanded={!collapsed().has(key)}
                                                data-git-scope-toggle={scope()}
                                                onClick={() => toggleScope(key)} onKeyDown={event => event.stopPropagation()}>
                                                <Icon name={collapsed().has(key) ? "chevron" : "chevron-down"} size="compact" />
                                                {t(scope() === "staged" ? "git_review.staged" : "git_review.changes",
                                                  { count: entry().group.changes.length.toLocaleString(localeTag()) })}
                                              </button>
                                              <button type="button" disabled={!visiblePaths().length || scopeDisabled()}
                                                aria-disabled={props.git?.busy || scopeDisabled() || undefined}
                                                aria-busy={props.git?.busy || undefined}
                                                data-ui={scope() === "staged" ? "git-unstage-all" : "git-stage-all"}
                                                data-scope={isFilteredScope() ? "visible" : "all"}
                                                onKeyDown={event => event.stopPropagation()}
                                                onClick={(event) => {
                                                  if (!props.git?.busy && !scopeDisabled()) {
                                                    event.currentTarget.focus({ preventScroll: true })
                                                    props.git?.index(scope(), { paths: visiblePaths() })
                                                  }
                                                }}>
                                                {isFilteredScope()
                                                  ? t(scope() === "staged" ? "git_review.unstage_visible" : "git_review.stage_visible", {
                                                      count: visiblePaths().length.toLocaleString(localeTag()),
                                                    })
                                                  : t(scope() === "staged" ? "git_review.unstage_all" : "git_review.stage_all")}
                                              </button>
                                            </div>
                                          )
                                        }}
                                      </Show>
                                      <div class="changes-list-chunk" data-group-id={entry().group.id} data-active={String(!collapsed().has(key))}>
                                        <For each={collapsed().has(key) ? [] : entry().rows.map((row) => row.key)}>
                                          {(rowKey) => (
                                            <Show when={filteredByKey().get(rowKey)}>
                                              {(row) => (
                                                <ChangeRow
                                                  git={props.git}
                                                  node={nodeForRow(row())}
                                                  row={row()}
                                                  showScope={false}
                                                  viewed={isRowViewed(row())}
                                                  onToggleViewed={() => toggleRowViewed(row())}
                                                  onSelect={selectRow}
                                                />
                                              )}
                                            </Show>
                                          )}
                                        </For>
                                      </div>
                                    </div>
                                  )}
                                </Show>
                              )}
                            </For>
                          }
                        >
                          <Virtualizer
                            ref={(handle) => {
                              refs.rowVirtualizer = handle
                            }}
                            data={filteredRows().map((row) => row.key)}
                            bufferSize={VIRTUAL_CHANGE_ROW_BUFFER_PIXELS}
                            itemSize={ESTIMATED_CHANGE_ROW_HEIGHT}
                            as={ChangesVirtualWindow}
                            item={(itemProps) => <ChangesVirtualItem {...itemProps} onLayout={settleVirtualRowFocus} />}
                            onScrollEnd={settleVirtualRowFocus}
                          >
                            {(key) => (
                              <Show when={filteredByKey().get(key)}>
                                {(row) => (
                                  <ChangeRow
                                    node={nodeForRow(row())}
                                    row={row()}
                                    showScope={hasGroupLabels() && !sharedVirtualGroup()}
                                    viewed={isRowViewed(row())}
                                    onToggleViewed={() => toggleRowViewed(row())}
                                    onSelect={selectRow}
                                  />
                                )}
                              </Show>
                            )}
                          </Virtualizer>
                        </Show>
                      </Show>
                    )
                  }}
                </ListboxRoot>
              </aside>
            </Show>
          </div>
        </div>
      </Show>
      <Show when={files().length === 0 && !summary().hasUnresolvedChanges && props.groupsSettled !== false}>
        <div class="right-dock-panel-empty">
          <span class="right-dock-panel-empty__icon" aria-hidden="true">
            <Icon name="files" size="medium" />
          </span>
          <strong>{t("right_dock.tool.review")}</strong>
          <p>{props.emptyMessage}</p>
        </div>
      </Show>
    </div>
  )
}
