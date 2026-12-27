import {
  FILE_EXPLORER_ROW_HEIGHT_PX, FILE_EXPLORER_ROW_INDENT_PX, FILE_EXPLORER_ROW_CHEVRON_WIDTH_PX,
  FILE_EXPLORER_ROW_ICON_WIDTH_PX, FILE_EXPLORER_ROW_GAP_PX, FILE_EXPLORER_ROW_PADDING_START_PX,
  FILE_EXPLORER_ROW_PADDING_END_PX,
} from "./FileExplorerPanel.contract"
import { createEffect, createSignal, For, Show } from "solid-js"
import { createExplorerRows } from "./FileExplorerPanel.rows"
import { ContextMenu } from "./ui/ContextMenu"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Virtualizer } from "virtua/solid"
import { localeTag, t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { SearchField } from "./ui/SearchField"
import { Feedback } from "./ui/Feedback"
import { SEARCH_LIMIT, type FileExplorerPanelProps } from "./FileExplorerPanel.contract"
import { createFileExplorerPanelController, type FileExplorerPanelController } from "./FileExplorerPanel.controller"
import { ExplorerVirtualWindow } from "./FileExplorerPanel.entries"
import { explorerDirectoryDisplayPath, ExplorerActionFeedback, fileErrorSummary } from "./FileExplorerPanel.feedback"
import { createExplorerMenus } from "./FileExplorerPanel.menus"

export type { FileExplorerPanelProps } from "./FileExplorerPanel.contract"

export function FileExplorerPanel(props: FileExplorerPanelProps = {}) {
  const model: FileExplorerPanelController = createFileExplorerPanelController(props)
  const {
    navigation: {
      query, setQuery, deferredQuery, changedOnly, gitStatusIndex, directoryErrors, uploadFeedback,
      setDropTargetPath, dropTargetPath, dropTargetRowPath, setDropTargetRowPath, dropStatus, mutationFeedback,
      pathClipboard, pathCopyFeedback, directory, projectName, settleRowFocus,
      ExplorerVirtualItem, handleSearchKeyDown, uploading,
    },
    listing: {
      searchResults, refetchSearch, searchHasMore, rows, rowKeys, cancelFolderReveal,
      focusedVirtualRows, explorerRowItemSize,
      rootLoading, searchLoading, rootError, searchError, directoryReadPending, readRetryPending,
      visibleDirectoryFailurePaths, selectedItemList, searchSelection, commandBusy,
      refreshingExplorer, projectCommandsDisabled,
      selectionCountLabel, deselectOutsideSearchResults,
    },
    operations: {
      contextTargetDirectory, updateExplorerDropTarget, handleExplorerDrop, refreshVisibleDirectories,
      retryReadFromFeedback, retryDirectoryFailure, createEntry, handleUploadInputChange, collapseAllFolders,
      activeProjectFilePath, locateActiveFile,
      toggleChangedOnlyFilter, hasExpandedSubfolders,
    },
    refs,
  } = model
  const [newMenuOpen, setNewMenuOpen] = createSignal(false)
  createEffect(() => {
    if (projectCommandsDisabled() && newMenuOpen()) setNewMenuOpen(false)
  })
  const explorerPanelStyle = () => ({
    "--file-explorer-row-height": `calc(${FILE_EXPLORER_ROW_HEIGHT_PX}px * var(--ui-scale))`,
    "--file-explorer-row-indent": `calc(${FILE_EXPLORER_ROW_INDENT_PX}px * var(--ui-scale))`,
    "--file-explorer-row-chevron-width": `calc(${FILE_EXPLORER_ROW_CHEVRON_WIDTH_PX}px * var(--ui-scale))`,
    "--file-explorer-row-icon-width": `calc(${FILE_EXPLORER_ROW_ICON_WIDTH_PX}px * var(--ui-scale))`,
    "--file-explorer-row-gap": `calc(${FILE_EXPLORER_ROW_GAP_PX}px * var(--ui-scale))`,
    "--file-explorer-row-padding-start": `calc(${FILE_EXPLORER_ROW_PADDING_START_PX}px * var(--ui-scale))`,
    "--file-explorer-row-padding-end": `calc(${FILE_EXPLORER_ROW_PADDING_END_PX}px * var(--ui-scale))`,
  })

  const { renderItemContextMenu, renderBackgroundContextMenu } = createExplorerMenus(model, props)
  const renderRowKey = createExplorerRows(model, renderItemContextMenu)

  return (
    <section
      ref={refs.explorerElement}
      class="file-explorer-panel"
      aria-label={t("explorer.title")}
      data-uploading={uploading() ? "true" : "false"}
      style={explorerPanelStyle()}
      on:pointerdown={{ handleEvent: cancelFolderReveal, capture: true }}
      on:keydown={{ handleEvent: cancelFolderReveal, capture: true }}
    >
      <input
        ref={(node) => {
          refs.uploadInputRef = node
        }}
        type="file"
        multiple
        class="file-explorer-upload-input"
        data-ui="file-explorer-upload-input"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => void handleUploadInputChange(event)}
      />
      <Show when={directory()}>
        <div class="file-explorer-project">
          <strong class="file-explorer-project-name" title={directory()}>{projectName()}</strong>
          <div class="file-explorer-project-actions">
            <Show when={gitStatusIndex().totalChanged > 0 || changedOnly()}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="file-explorer-changed-only"
                aria-pressed={changedOnly()}
                disabled={!directory()}
                title={t("explorer.changed_only_hint", { count: new Intl.NumberFormat(localeTag()).format(gitStatusIndex().totalChanged) })}
                aria-label={t("explorer.changed_only")}
                onClick={toggleChangedOnlyFilter}
              >
                <Icon name="git-compare" size="compact" />
              </Button>
            </Show>
            <Show when={activeProjectFilePath()}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="file-explorer-locate-active"
                disabled={!directory()}
                aria-disabled={commandBusy() || undefined}
                title={t("explorer.locate_active")}
                aria-label={t("explorer.locate_active")}
                onClick={(event) => {
                  if (!commandBusy()) void locateActiveFile(event.currentTarget)
                }}
              >
                <Icon name="locate-current" size="compact" />
              </Button>
            </Show>
            <Show when={hasExpandedSubfolders()}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="file-explorer-collapse-all"
                disabled={!directory()}
                title={t("explorer.collapse_all")}
                aria-label={t("explorer.collapse_all")}
                onClick={collapseAllFolders}
              >
                <Icon name="minimize" size="compact" />
              </Button>
            </Show>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="file-explorer-refresh"
              disabled={!directory()}
              aria-disabled={commandBusy() || undefined}
              aria-busy={refreshingExplorer() || undefined}
              title={t("explorer.refresh")}
              aria-label={t("explorer.refresh")}
              onClick={() => void refreshVisibleDirectories()}
            >
              <Icon name={refreshingExplorer() ? "loading" : "refresh"} size="compact" />
            </Button>
            <DropdownMenu.Root
              placement="bottom-end"
              fitViewport
              open={!projectCommandsDisabled() && newMenuOpen()}
              onOpenChange={(nextOpen) => {
                if (projectCommandsDisabled()) setNewMenuOpen(false)
                else setNewMenuOpen(nextOpen)
              }}
            >
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                class="file-explorer-new"
                disabled={!directory()}
                aria-disabled={commandBusy() || undefined}
                aria-busy={refreshingExplorer() || undefined}
                title={t("explorer.create_in", {
                  target: explorerDirectoryDisplayPath(contextTargetDirectory(selectedItemList()[0] ?? null)),
                })}
                aria-label={t("explorer.new_item")}
              >
                <Icon name="plus" size="compact" />
                {t("explorer.new_item")}
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content>
                  <DropdownMenu.Item as="button" type="button" disabled={commandBusy()}
                    onSelect={() => void createEntry("file")}>
                    <Icon name="file-document" size="compact" />
                    {t("explorer.new_file")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item as="button" type="button" disabled={commandBusy()}
                    onSelect={() => void createEntry("directory")}>
                    <Icon name="folder" size="compact" />
                    {t("explorer.new_folder")}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </div>
      </Show>
      <div class="file-explorer-search-bar" data-ui="file-explorer-toolbar">
        <SearchField
          inputRef={(element) => { refs.searchInput = element }}
          inputDataUI="file-explorer-search-input"
          clearable
          size="sm"
          class="file-explorer-search"
          value={query()}
          placeholder={t("explorer.search_placeholder")}
          ariaKeyShortcuts="Control+f Meta+f"
          disabled={!directory()}
          onValueChange={(value) => {
            refs.pendingFocus = undefined
            setQuery(value)
          }}
          onKeyDown={handleSearchKeyDown}
          clearDataUI="file-explorer-search-clear"
        />
      </div>
      <Show when={searchSelection()}>
        {(selection) => (
          <div class="file-explorer-search-selection">
            <span role="status">{selectionCountLabel(selection().total, selection().outside)}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              aria-disabled={commandBusy() || searchResults.loading || undefined}
              aria-busy={searchResults.loading || undefined}
              onClick={() => {
                if (!commandBusy() && !searchResults.loading) deselectOutsideSearchResults()
              }}
            >
              {t("explorer.deselect_outside_results")}
            </Button>
          </div>
        )}
      </Show>
      <Show when={uploading() || uploadFeedback() || mutationFeedback() || pathCopyFeedback() || visibleDirectoryFailurePaths().length > 0 || searchHasMore()}>
        <div class="file-explorer-feedback-stack">
          <Show when={uploading()}>
            <Feedback class="file-explorer-feedback" tone="info">
              {t("explorer.uploading")}
            </Feedback>
          </Show>
          <Show when={!uploading() && uploadFeedback()}>
            {(feedback) => <ExplorerActionFeedback feedback={feedback()} dataUI="file-explorer-upload-message" />}
          </Show>
          <Show when={mutationFeedback()}>
            {(feedback) => <ExplorerActionFeedback feedback={feedback()} dataUI="file-explorer-command-message" />}
          </Show>
          <Show when={pathCopyFeedback()}>
            <Feedback
              class="file-explorer-feedback"
              tone={pathClipboard.copied() ? "success" : "error"}
              details={pathClipboard.failure()?.details}
            >
              {pathClipboard.copied() ? pathClipboard.label() : t("cwd.copy_failed")}
            </Feedback>
          </Show>
          <For each={visibleDirectoryFailurePaths()}>
            {(path) => (
              <Show when={directoryErrors().get(path)}>
                {(failure) => (
                  <Feedback
                    class="file-explorer-feedback"
                    tone="error"
                    data-explorer-directory-error={path}
                    title={failure().reveal ? undefined : t("explorer.directory_load_failed", { path: explorerDirectoryDisplayPath(path) })}
                    details={formatErrorDetails(failure().error) || undefined}
                    actions={
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="neutral"
                        data-explorer-directory-retry={failure().reveal ? "" : undefined}
                        aria-disabled={directoryReadPending(path) || undefined}
                        aria-busy={directoryReadPending(path) || undefined}
                        onClick={(event) => retryDirectoryFailure(path, event.currentTarget)}
                      >
                        {t(directoryReadPending(path) ? "common.loading" : "common.retry")}
                      </Button>
                    }
                  >
                    {failure().reveal?.notListed
                      ? t("explorer.directory_not_listed", { path: explorerDirectoryDisplayPath(path) })
                      : fileErrorSummary(failure().error, "load", failure().reveal
                        ? t("explorer.directory_load_failed", { path: explorerDirectoryDisplayPath(path) })
                        : undefined)}
                  </Feedback>
                )}
              </Show>
            )}
          </For>
          <Show when={searchHasMore()}>
            <Feedback class="file-explorer-feedback" tone="info">
              {t("explorer.search_more", { count: new Intl.NumberFormat(localeTag()).format(SEARCH_LIMIT) })}
            </Feedback>
          </Show>
        </div>
      </Show>
      <ContextMenu.Root>
        <ContextMenu.Trigger
          as="div"
          ref={(element: HTMLDivElement) => { refs.listElement = element }}
          class="file-explorer-list"
          data-app-context-menu-trigger="true"
          data-drop-target={dropTargetPath() === "" && dropTargetRowPath() === null ? dropStatus() : undefined}
          data-searching={deferredQuery() ? "true" : "false"}
          onDragEnter={(event) => updateExplorerDropTarget(event, "")}
          onDragOver={(event) => updateExplorerDropTarget(event, "")}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
            setDropTargetPath(null)
            setDropTargetRowPath(null)
          }}
          onDrop={(event) => void handleExplorerDrop(event, "")}
        >
          <Show when={directory()} fallback={
            <p class="empty-hint file-explorer-empty" role="status">{t("explorer.choose_project")}</p>
          }>
          <Show
            when={!rootLoading() && !searchLoading()}
            fallback={<p class="empty-hint file-explorer-empty">{t("common.loading")}</p>}
          >
            <Show
              when={!rootError() && !searchError()}
              fallback={
                <Show when={searchError() ?? rootError()}>
                  {(failure) => (
                    <Feedback
                      class="file-explorer-feedback file-explorer-read-feedback"
                      tone="error"
                      data-explorer-directory-error={searchError() ? undefined : ""}
                      data-explorer-search-error={searchError() ? "" : undefined}
                      details={formatErrorDetails(failure().error) || undefined}
                      actions={
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tone="neutral"
                          data-ui={searchError() ? "file-explorer-search-retry" : "file-explorer-retry"}
                          data-explorer-directory-retry={!searchError() && rootError()?.reveal ? "" : undefined}
                          aria-disabled={readRetryPending() || undefined}
                          aria-busy={readRetryPending() || undefined}
                          onClick={(event) => {
                            if (readRetryPending()) return
                            if (searchError()) retryReadFromFeedback(event.currentTarget, refetchSearch)
                            else retryDirectoryFailure("", event.currentTarget)
                          }}
                        >
                          {t(readRetryPending() ? (searchError() ? "common.retrying" : "common.loading") : "common.retry")}
                        </Button>
                      }
                    >
                      {fileErrorSummary(failure().error, searchError() ? "search" : "load")}
                    </Feedback>
                  )}
                </Show>
              }
            >
              <Show
                when={rows().length > 0}
                fallback={
                  <p class="empty-hint file-explorer-empty">
                    {deferredQuery() ? t("explorer.no_matches") : t("explorer.empty")}
                  </p>
                }
              >
                <Virtualizer
                  ref={(handle) => { refs.virtualizer = handle }}
                  data={rowKeys()}
                  keepMounted={focusedVirtualRows()}
                  itemSize={explorerRowItemSize()}
                  bufferSize={explorerRowItemSize() * 12}
                  as={ExplorerVirtualWindow}
                  item={ExplorerVirtualItem}
                  onScroll={() => {
                    if (refs.pendingFocus?.waitingForScroll) {
                      refs.pendingFocus.waitingForScroll = false
                      queueMicrotask(settleRowFocus)
                    }
                  }}
                >
                  {renderRowKey}
                </Virtualizer>
              </Show>
            </Show>
          </Show>
          </Show>
        </ContextMenu.Trigger>
        {renderBackgroundContextMenu()}
      </ContextMenu.Root>
    </section>
  )
}
