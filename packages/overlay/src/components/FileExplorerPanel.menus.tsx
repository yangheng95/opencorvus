import { Show, type Accessor } from "solid-js"
import { ContextMenu } from "./ui/ContextMenu"
import { formatFileContextForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import { dirtyOpenFileTabsMatchingTargets, referenceFileTabInChat } from "../services/file-workbench"
import { t } from "../utils/i18n"
import { type ExplorerSelection, type FileExplorerPanelProps } from "./FileExplorerPanel.contract"
import { type FileExplorerPanelController } from "./FileExplorerPanel.controller"
import { FileExplorerContextMenuItem } from "./FileExplorerPanel.entries"

export function createExplorerMenus(model: FileExplorerPanelController, props: FileExplorerPanelProps) {
  const {
    navigation: {
      pathClipboard, parentPath, uploading,
    },
    listing: {
      commandBusy, projectCommandsDisabled, setSingleSelection, contextSelectionFor, contextSelectionDetail,
    },
    operations: {
      openExplorerFile, copyItemPath, refreshVisibleDirectories, createEntry, transferItem, moveItems, copyItems,
      confirmDeleteItems, openUploadPicker,
    },
  } = model
  function renderItemContextMenu(
    item: Accessor<ExplorerSelection>,
    options: Accessor<{ isDirectory: boolean; expanded?: boolean; activate: () => void }>,
  ) {
    const targets = () => contextSelectionFor(item())
    const hasMultipleTargets = () => targets().length > 1
    const targetDetail = () => contextSelectionDetail(targets())
    return (
      <ContextMenu.Portal>
        <ContextMenu.Content class="file-explorer-context-menu">
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-open"
            label={
              options().isDirectory && options().expanded !== undefined
                ? options().expanded
                  ? t("explorer.collapse")
                  : t("explorer.expand")
                : t("explorer.open")
            }
            detail={targetDetail()}
            disabled={hasMultipleTargets() || commandBusy()}
            onSelect={() => {
              setSingleSelection(item())
              options().activate()
            }}
          />
          <Show when={!options().isDirectory && !hasMultipleTargets()}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-open-split"
              label={t("right_dock.split.open_to_side")}
              disabled={commandBusy()}
              onSelect={() => {
                setSingleSelection(item())
                openExplorerFile(item().path, { split: true })
              }}
            />
          </Show>
          <Show when={!hasMultipleTargets()}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-copy-relative-path"
              label={t("explorer.copy_relative_path")}
              disabled={pathClipboard.pending()}
              onSelect={() => copyItemPath(item(), true)}
            />
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-copy-full-path"
              label={t("explorer.copy_full_path")}
              disabled={pathClipboard.pending()}
              onSelect={() => copyItemPath(item(), false)}
            />
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-reference-chat"
              label={t("explorer.reference_in_chat")}
              onSelect={() => {
                if (!options().isDirectory) {
                  const [edited] = dirtyOpenFileTabsMatchingTargets([item()], props.directory?.().trim() ?? "")
                  if (edited) return referenceFileTabInChat(edited.id)
                }
                const formatted = formatFileContextForChat({ path: item().path, projectFile: !options().isDirectory })
                if (formatted) sendContextToChat(formatted)
              }}
            />
          </Show>
          <Show when={options().isDirectory && !hasMultipleTargets() && props.onOpenSearchInFolder}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-find-in-folder"
              label={t("explorer.find_in_folder")}
              onSelect={() => props.onOpenSearchInFolder?.(item().path)}
            />
          </Show>
          <Show when={!hasMultipleTargets() && props.onOpenInTerminal}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-open-terminal"
              label={t("explorer.open_in_terminal")}
              disabled={commandBusy()}
              onSelect={() => props.onOpenInTerminal?.(options().isDirectory ? item().path : parentPath(item().path))}
            />
          </Show>
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-upload"
            label={t("explorer.upload_files")}
            detail={targetDetail()}
            disabled={hasMultipleTargets() || commandBusy() || uploading()}
            onSelect={() => openUploadPicker(options().isDirectory ? item().path : parentPath(item().path))}
          />
          <Show when={options().isDirectory && !hasMultipleTargets()}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-new-file"
              label={t("explorer.new_file")}
              disabled={commandBusy()}
              onSelect={() => void createEntry("file", item().path)}
            />
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-new-folder"
              label={t("explorer.new_folder")}
              disabled={commandBusy()}
              onSelect={() => void createEntry("directory", item().path)}
            />
          </Show>
          <ContextMenu.Separator />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-rename"
            label={t("explorer.rename")}
            detail={targetDetail()}
            disabled={hasMultipleTargets() || commandBusy()}
            onSelect={() => void transferItem("rename", targets()[0] ?? null)}
          />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-copy"
            label={t("explorer.copy")}
            detail={targetDetail()}
            disabled={commandBusy()}
            onSelect={() => void copyItems(targets())}
          />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-move"
            label={t("explorer.move")}
            detail={targetDetail()}
            disabled={commandBusy()}
            onSelect={() => void moveItems(targets())}
          />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-delete"
            label={t("explorer.delete")}
            detail={targetDetail()}
            tone="danger"
            disabled={commandBusy()}
            onSelect={() => void confirmDeleteItems(targets())}
          />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    )
  }

  function renderBackgroundContextMenu() {
    return (
      <ContextMenu.Portal>
        <ContextMenu.Content class="file-explorer-context-menu" data-scope="root">
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-upload"
            label={t("explorer.upload_files")}
            disabled={projectCommandsDisabled() || uploading()}
            onSelect={() => openUploadPicker("")}
          />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-new-file"
            label={t("explorer.new_file")}
            disabled={projectCommandsDisabled()}
            onSelect={() => void createEntry("file", "")}
          />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-new-folder"
            label={t("explorer.new_folder")}
            disabled={projectCommandsDisabled()}
            onSelect={() => void createEntry("directory", "")}
          />
          <Show when={props.onOpenInTerminal}>
            <FileExplorerContextMenuItem
              dataUi="file-explorer-context-open-terminal"
              label={t("explorer.open_in_terminal")}
              disabled={projectCommandsDisabled()}
              onSelect={() => props.onOpenInTerminal?.("")}
            />
          </Show>
          <ContextMenu.Separator />
          <FileExplorerContextMenuItem
            dataUi="file-explorer-context-refresh"
            label={t("explorer.refresh")}
            disabled={projectCommandsDisabled()}
            onSelect={() => void refreshVisibleDirectories()}
          />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    )
  }

  return { renderItemContextMenu, renderBackgroundContextMenu }
}
