import {
  FILE_EXPLORER_ROW_HEIGHT_PX, FILE_EXPLORER_ROW_INDENT_PX, FILE_EXPLORER_ROW_CHEVRON_WIDTH_PX,
  FILE_EXPLORER_ROW_ICON_WIDTH_PX, FILE_EXPLORER_ROW_GAP_PX, FILE_EXPLORER_ROW_PADDING_START_PX,
  FILE_EXPLORER_ROW_PADDING_END_PX,
} from "./FileExplorerPanel.contract"
import { createEffect, createMemo, createSignal, For, Show, untrack, type Accessor } from "solid-js"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { fileIconName } from "../utils/file-icon"
import { ContextMenu } from "./ui/ContextMenu"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Virtualizer } from "virtua/solid"
import {
  fileGitStatusLabelKey, fileGitStatusLetter, lookupExplorerGitStatus, type ResolvedExplorerGitStatus,
} from "../services/file-git-status"
import { dirtyOpenFilePathsForDirectory, requestFileExplorerFolder } from "../services/file-workbench"
import { localeTag, t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { SearchField } from "./ui/SearchField"
import { FileRowContent } from "./ui/FileRow"
import { Feedback } from "./ui/Feedback"
import {
  type ExplorerRow, EXPLORER_ROW_KEY_SHORTCUTS, SEARCH_LIMIT, type FileExplorerPanelProps,
} from "./FileExplorerPanel.contract"
import { createFileExplorerPanelController, type FileExplorerPanelController } from "./FileExplorerPanel.controller"
import { ExplorerVirtualWindow } from "./FileExplorerPanel.entries"
import { explorerDirectoryDisplayPath, ExplorerActionFeedback, fileErrorSummary } from "./FileExplorerPanel.feedback"
import { createExplorerMenus } from "./FileExplorerPanel.menus"

export type { FileExplorerPanelProps } from "./FileExplorerPanel.contract"

export function FileExplorerPanel(props: FileExplorerPanelProps = {}) {
  const model: FileExplorerPanelController = createFileExplorerPanelController(props)
  const {
    navigation: {
      query, setQuery, deferredQuery, changedOnly, gitStatusIndex, directoryErrors, uploadFeedback, draggedItems,
      setDropTargetPath, dropTargetPath, dropTargetRowPath, setDropTargetRowPath, dropStatus, mutationFeedback,
      pathClipboard, pathCopyFeedback, directory, projectName, setFocusedRowKey, rowElements, settleRowFocus,
      ExplorerVirtualItem, registerRowElement, handleRowKeyDown, handleSearchKeyDown, dirname, selectionFromNode,
      selectionFromRow, uploading,
    },
    listing: {
      currentOperationScope, ownsExplorerOperation, searchResults, refetchSearch, searchHasMore,
      searchDirectoryHints, rows, rowByKey, rowKeys, cancelFolderReveal, focusedVirtualRows, explorerRowItemSize,
      rootLoading, searchLoading, rootError, searchError, directoryReadPending, readRetryPending,
      visibleDirectoryFailurePaths, selectedItemList, searchSelection, currentFilePath, commandBusy,
      refreshingExplorer, projectCommandsDisabled, isSelected, handleRowClick, prepareContextSelection,
      selectionCountLabel, deselectOutsideSearchResults,
    },
    operations: {
      contextTargetDirectory, clearExplorerDrag, beginExplorerRowDrag, updateExplorerDropTarget, handleExplorerDrop,
      openExplorerFile, refreshVisibleDirectories, retryReadFromFeedback, retryDirectoryFailure, createEntry,
      toggleDirectory, handleUploadInputChange, collapseAllFolders, activeProjectFilePath, locateActiveFile,
      toggleChangedOnlyFilter, hasExpandedSubfolders,
    },
    refs,
  } = model
  const [newMenuOpen, setNewMenuOpen] = createSignal(false)
  const dirtyFilePathSet = createMemo(() => new Set(dirtyOpenFilePathsForDirectory(directory())))
  const isPathDirty = (targetPath: string, isDir: boolean) => {
    const dirtyPaths = dirtyFilePathSet()
    if (dirtyPaths.size === 0) return false
    if (!isDir) return dirtyPaths.has(targetPath)
    const prefix = `${targetPath}/`
    for (const candidate of dirtyPaths) {
      if (candidate.startsWith(prefix)) return true
    }
    return false
  }
  const renderDirtyIndicator = (dirty: () => boolean) => (
    <Show when={dirty()}>
      <span
        class="file-explorer-dirty-dot"
        data-ui="file-explorer-dirty-dot"
        title={t("file_editor.unsaved")}
        aria-hidden="true"
      />
    </Show>
  )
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

  const gitStatusTooltip = (status: ResolvedExplorerGitStatus) =>
    status.kind === "directory" ? t("vcs.dirty") : t(fileGitStatusLabelKey(status.status))

  const renderGitStatusBadge = (status: Accessor<ResolvedExplorerGitStatus | undefined>) => (
    <Show when={status()}>
      {(info) => (
        <Show
          when={info().kind === "file"}
          fallback={
            <span
              class="oc-file-row__git-dot"
              data-ui="file-explorer-git-dot"
              data-status={info().status}
              role="img"
              aria-label={t("vcs.dirty")}
              title={t("vcs.dirty")}
            />
          }
        >
          <span
            class="oc-file-row__git-status"
            data-ui="file-explorer-git-status"
            data-status={info().status}
            role="img"
            aria-label={t(fileGitStatusLabelKey(info().status))}
            title={t(fileGitStatusLabelKey(info().status))}
          >
            {fileGitStatusLetter(info().status)}
          </span>
        </Show>
      )}
    </Show>
  )

  const renderRow = (current: Accessor<ExplorerRow>) => {
    if (untrack(current).kind === "search") {
      const row = () => current() as Extract<ExplorerRow, { kind: "search" }>
      const item = () => selectionFromRow(row())
      const isDirectory = () => item().type === "directory"
      const gitStatus = () => lookupExplorerGitStatus(gitStatusIndex(), item().path, isDirectory(), directory())
      const hasGitStatus = createMemo(() => Boolean(gitStatus()))
      const activate = () => {
        if (!isDirectory()) {
          openExplorerFile(item().path)
          return
        }
        const scope = currentOperationScope()
        const trigger = rowElements.get(row().key)
        if (!scope?.authority || !trigger || !ownsExplorerOperation(scope)) return
        const document = trigger.ownerDocument
        const focused = document.activeElement
        const menuID = trigger.getAttribute("aria-controls")
        const menu = menuID ? document.getElementById(menuID) : null
        const origin = focused instanceof HTMLElement && menu?.contains(focused) ? focused : trigger
        requestFileExplorerFolder({ ...scope, authority: scope.authority, path: item().path, origin })
      }
      const directoryHint = () => searchDirectoryHints().get(row().entry.path)
      const directoryDetail = () => {
        const hint = directoryHint()
        return hint === undefined ? filePathLabel(dirname(item().path)) : explorerDirectoryDisplayPath(hint)
      }
      const isSearchRowSelected = () => isSelected(item())
      const isSearchRowCurrent = () => currentFilePath() === item().path
      const isSearchRowDragging = () => draggedItems().some((entry) => entry.path === item().path)
      const isSearchRowDropTarget = () => dropTargetRowPath() === item().path
      const rowDropDirectory = () => contextTargetDirectory(item())
      const isRowDirty = () => isPathDirty(item().path, isDirectory())
      const label = () => isDirectory()
        ? t("explorer.folder_search_result", { path: filePathLabel(item().path) })
        : filePathLabel(item().path)
      const searchRowTitle = () =>
        [label(), isRowDirty() ? t("file_editor.unsaved") : undefined, gitStatus() ? gitStatusTooltip(gitStatus()!) : undefined]
          .filter(Boolean)
          .join(" · ")
      return (
        <ContextMenu.Root>
          <ContextMenu.Trigger
            as={Button}
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            class="oc-file-row file-explorer-row"
            ref={(element: HTMLButtonElement) => registerRowElement(row, element)}
            onFocus={() => setFocusedRowKey(row().key)}
            onKeyDown={(event) => handleRowKeyDown(event, row())}
            data-ui="file-explorer-row"
            data-app-context-menu-trigger="true"
            data-kind={item().type}
            data-search-result=""
            data-distinct-location={directoryHint() !== undefined ? "" : undefined}
            data-active={isSearchRowSelected() ? "true" : "false"}
            data-selected={isSearchRowSelected() ? "true" : "false"}
            data-dirty={isRowDirty() ? "true" : undefined}
            data-dragging={isSearchRowDragging() ? "true" : undefined}
            data-drop-target={isSearchRowDropTarget() ? dropStatus() : undefined}
            data-git-status={gitStatus()?.status}
            data-git-status-scope={gitStatus()?.kind}
            aria-current={isSearchRowCurrent() ? "true" : undefined}
            aria-label={isSearchRowSelected() ? t("explorer.selected_path_hint", { path: searchRowTitle() }) : searchRowTitle()}
            aria-keyshortcuts={`${EXPLORER_ROW_KEY_SHORTCUTS} Escape`}
            draggable={!commandBusy()}
            style={{ "--file-explorer-row-depth": String(row().depth) }}
            title={searchRowTitle()}
            onContextMenu={() => prepareContextSelection(item())}
            onDragStart={(event) => beginExplorerRowDrag(event, item())}
            onDragEnd={clearExplorerDrag}
            onDragEnter={(event) => {
              event.stopPropagation()
              updateExplorerDropTarget(event, rowDropDirectory(), item().path)
            }}
            onDragOver={(event) => {
              event.stopPropagation()
              updateExplorerDropTarget(event, rowDropDirectory(), item().path)
            }}
            onDragLeave={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
              if (dropTargetRowPath() === item().path) {
                setDropTargetPath(null)
                setDropTargetRowPath(null)
              }
            }}
            onDrop={(event) => void handleExplorerDrop(event, rowDropDirectory())}
            onClick={(event) => handleRowClick(event, item(), activate)}
          >
            <FileRowContent
              name={filePathLabel(item().name)}
              icon={isDirectory() ? "folder" : fileIconName(item().name)}
              detail={directoryDetail()}
              trailing={
                isRowDirty() || hasGitStatus() ? (
                  <>
                    {renderDirtyIndicator(isRowDirty)}
                    {hasGitStatus() ? renderGitStatusBadge(gitStatus) : undefined}
                  </>
                ) : undefined
              }
            />
          </ContextMenu.Trigger>
          {renderItemContextMenu(item, () => ({ isDirectory: isDirectory(), activate }))}
        </ContextMenu.Root>
      )
    }

    const row = () => current() as Extract<ExplorerRow, { kind: "node" }>
    const node = () => row().node
    const isDirectory = () => node().directoryTarget
    const item = () => selectionFromNode(node())
    const gitStatus = () => lookupExplorerGitStatus(gitStatusIndex(), item().path, isDirectory(), directory())
    const isRowDirty = () => isPathDirty(item().path, isDirectory())
    const isNodeSelected = () => isSelected(item())
    const readStatus = () => {
      const current = row()
      if (current.loading) return t("common.loading")
      if (current.error) return t("common.error")
      return current.empty ? t("explorer.folder_empty") : undefined
    }
    const hasTrailing = createMemo(() => Boolean(readStatus() || isRowDirty() || gitStatus()))
    const nodeRowTitle = () =>
      [
        filePathLabel(node().path),
        isRowDirty() ? t("file_editor.unsaved") : undefined,
        gitStatus() ? gitStatusTooltip(gitStatus()!) : undefined,
      ]
        .filter(Boolean)
        .join(" · ")
    const selectedLabel = () => {
      if (!isNodeSelected()) return isRowDirty() ? nodeRowTitle() : undefined
      const label = t("explorer.selected_path_hint", { path: nodeRowTitle() })
      const status = readStatus()
      return status ? `${label} · ${status}` : label
    }
    const isNodeCurrent = () => currentFilePath() === item().path
    const isNodeDragging = () => draggedItems().some((entry) => entry.path === item().path)
    const isNodeDropTarget = () => dropTargetRowPath() === item().path
    const rowDropDirectory = () => contextTargetDirectory(item())
    const activate = () => {
      if (isDirectory()) toggleDirectory(item().path)
      else openExplorerFile(item().path)
    }
    return (
      <ContextMenu.Root>
        <ContextMenu.Trigger
          as={Button}
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          class="oc-file-row file-explorer-row"
          ref={(element: HTMLButtonElement) => registerRowElement(row, element)}
          onFocus={() => setFocusedRowKey(row().key)}
          onKeyDown={(event) => handleRowKeyDown(event, row())}
          data-ui="file-explorer-row"
          data-app-context-menu-trigger="true"
          data-kind={node().type}
          data-active={isNodeSelected() ? "true" : "false"}
          data-selected={isNodeSelected() ? "true" : "false"}
          data-dirty={isRowDirty() ? "true" : undefined}
          data-dragging={isNodeDragging() ? "true" : undefined}
          data-drop-target={isNodeDropTarget() ? dropStatus() : undefined}
          data-ignored={node().ignored ? "true" : "false"}
          data-git-status={gitStatus()?.status}
          data-git-status-scope={gitStatus()?.kind}
          aria-current={isNodeCurrent() ? "true" : undefined}
          aria-expanded={isDirectory() ? row().expanded : undefined}
          aria-label={selectedLabel()}
          aria-keyshortcuts={EXPLORER_ROW_KEY_SHORTCUTS}
          draggable={!commandBusy()}
          style={{ "--file-explorer-row-depth": String(row().depth) }}
          title={nodeRowTitle()}
          onContextMenu={() => prepareContextSelection(item())}
          onDragStart={(event) => beginExplorerRowDrag(event, item())}
          onDragEnd={clearExplorerDrag}
          onDragEnter={(event) => {
            event.stopPropagation()
            updateExplorerDropTarget(event, rowDropDirectory(), item().path)
          }}
          onDragOver={(event) => {
            event.stopPropagation()
            updateExplorerDropTarget(event, rowDropDirectory(), item().path)
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
            if (dropTargetRowPath() === item().path) {
              setDropTargetPath(null)
              setDropTargetRowPath(null)
            }
          }}
          onDrop={(event) => void handleExplorerDrop(event, rowDropDirectory())}
          onClick={(event) => handleRowClick(event, item(), activate)}
        >
          <FileRowContent
            name={filePathLabel(node().name)}
            icon={isDirectory() ? (row().expanded ? "folder-open" : "folder") : fileIconName(node().name)}
            expandable={isDirectory()}
            expanded={row().expanded}
            trailing={
              hasTrailing() ? (
                <>
                  <Show when={readStatus()}>{(status) => <span>{status()}</span>}</Show>
                  {renderDirtyIndicator(isRowDirty)}
                  {renderGitStatusBadge(gitStatus)}
                </>
              ) : undefined
            }
          />
        </ContextMenu.Trigger>
        {renderItemContextMenu(item, () => ({ isDirectory: isDirectory(), expanded: row().expanded, activate }))}
      </ContextMenu.Root>
    )
  }
  const renderRowKey = (key: string) => <Show when={rowByKey().get(key)}>{renderRow}</Show>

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
