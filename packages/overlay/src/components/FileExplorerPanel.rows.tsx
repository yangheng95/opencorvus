import { createMemo, createResource, createSignal, onCleanup, Show, untrack, type Accessor } from "solid-js"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { fileIconName } from "../utils/file-icon"
import { ContextMenu } from "./ui/ContextMenu"
import {
  fileGitStatusLabelKey, fileGitStatusLetter, lookupExplorerGitStatus, type ResolvedExplorerGitStatus,
} from "../services/file-git-status"
import { createDirtyPathLookup, dirtyOpenFilePathsForDirectory, requestFileExplorerFolder } from "../services/file-workbench"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Dialog } from "./ui/Dialog"
import { DiffView } from "./DiffView"
import { loadVcsDiffChangeGroups } from "../services/diff"
import { FileRowContent } from "./ui/FileRow"
import { type ExplorerOperationScope, type ExplorerRow, EXPLORER_ROW_KEY_SHORTCUTS } from "./FileExplorerPanel.contract"
import type { ExplorerTreeRow } from "./FileExplorerPanel.tree-selection"
import type { FileExplorerPanelController } from "./FileExplorerPanel.controller"
import { explorerDirectoryDisplayPath } from "./FileExplorerPanel.feedback"
import type { createExplorerMenus } from "./FileExplorerPanel.menus"

function DeletedFileReview(props: { scope: ExplorerOperationScope; path: string; close: () => void }) {
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const [deletion] = createResource(async () => {
    const groups = await Promise.all((["staged", "unstaged"] as const).map(mode =>
      loadVcsDiffChangeGroups({ ...props.scope, mode, signal: controller.signal })))
    return groups.flat().flatMap(group => group.changes)
      .find(change => change.file === props.path && change.status === "deleted")
  })
  return (
    <Dialog open wide title={filePathLabel(props.path)} onClose={props.close}>
      <Show when={!deletion.loading} fallback={t("diff.loading")}>
        <Show when={!deletion.error} fallback={t("diff.load_failed")}>
          <Show when={deletion()} fallback={t("diff.no_preview")}>
            {item => <DiffView item={item()} />}
          </Show>
        </Show>
      </Show>
    </Dialog>
  )
}

export function createExplorerRows(
  model: FileExplorerPanelController,
  renderItemContextMenu: ReturnType<typeof createExplorerMenus>["renderItemContextMenu"],
) {
  const {
    navigation: {
      gitStatusIndex, draggedItems, setDropTargetPath, dropTargetRowPath, setDropTargetRowPath, dropStatus,
      directory, setFocusedRowKey, rowElements, registerRowElement, handleRowKeyDown, dirname,
      selectionFromNode, selectionFromRow,
    },
    listing: {
      currentOperationScope, ownsExplorerOperation, searchDirectoryHints, rowByKey, currentFilePath,
      commandBusy, isSelected, handleRowClick, prepareContextSelection,
    },
    operations: {
      contextTargetDirectory, clearExplorerDrag, beginExplorerRowDrag, updateExplorerDropTarget,
      handleExplorerDrop, openExplorerFile, toggleDirectory,
    },
  } = model
  const dirtyLookup = createMemo(() => createDirtyPathLookup(dirtyOpenFilePathsForDirectory(directory()), directory()))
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

  const renderRow = (current: Accessor<ExplorerTreeRow>) => {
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
      const isRowDirty = () => dirtyLookup()(item().path, isDirectory())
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
    if (untrack(current).historical) {
      const [review, setReview] = createSignal<ExplorerOperationScope>()
      const gitStatus = () => lookupExplorerGitStatus(gitStatusIndex(), node().path, isDirectory(), directory())
      const title = () => [filePathLabel(node().path), t("files.status.deleted")].join(" · ")
      return (
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            class="oc-file-row file-explorer-row"
            ref={(element) => registerRowElement(row, element)}
            onFocus={() => setFocusedRowKey(row().key)}
            onKeyDown={(event) => handleRowKeyDown(event, row())}
            data-ui="file-explorer-row"
            data-kind={node().type}
            data-git-status={gitStatus()?.status}
            data-git-status-scope={gitStatus()?.kind}
            aria-expanded={isDirectory() ? row().expanded : undefined}
            aria-haspopup={isDirectory() ? undefined : "dialog"}
            aria-label={title()}
            style={{ "--file-explorer-row-depth": String(row().depth) }}
            title={title()}
            onClick={() => {
              if (isDirectory()) toggleDirectory(node().path, true)
              else setReview(currentOperationScope())
            }}
          >
            <FileRowContent
              name={filePathLabel(node().name)}
              icon={isDirectory() ? (row().expanded ? "folder-open" : "folder") : fileIconName(node().name)}
              expandable={isDirectory()}
              expanded={row().expanded}
              trailing={renderGitStatusBadge(gitStatus)}
            />
          </Button>
          <Show when={review()} keyed>
            {scope => <Show when={ownsExplorerOperation(scope)}>
              <DeletedFileReview scope={scope} path={node().path} close={() => setReview(undefined)} />
            </Show>}
          </Show>
        </>
      )
    }
    const item = () => selectionFromNode(node())
    const gitStatus = () => lookupExplorerGitStatus(gitStatusIndex(), item().path, isDirectory(), directory())
    const isRowDirty = () => dirtyLookup()(item().path, isDirectory())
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
  return renderRowKey
}
