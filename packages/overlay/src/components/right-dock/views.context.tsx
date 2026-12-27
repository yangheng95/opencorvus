import { Show } from "solid-js"
import { t } from "../../utils/i18n"
import { Icon } from "../ui/Icon"
import { DropdownMenu } from "../ui/DropdownMenu"
import type { createRightDockController } from "./controller"
import type { RightDockProps } from "./model"

type DockController = ReturnType<typeof createRightDockController>

export function renderDockContext(controller: DockController, props: RightDockProps) {
  const { contextMenuTarget, setContextMenuTarget, splitTab, contextMenuTab, closeTab, bindings } = controller
  let pendingPinFocusTabID: string | null = null
  const restoreTabFocusAfterPin = (tabID: string) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const active = document.activeElement
        if (active && active !== document.body && active.isConnected) return
        const tabButton = bindings.stripEl?.querySelector<HTMLButtonElement>(
          `button.right-dock-tab[data-tab="${CSS.escape(tabID)}"]:not(:disabled)`,
        ) ?? document.querySelector<HTMLButtonElement>(
          `button.right-dock-tab[data-tab="${CSS.escape(tabID)}"]:not(:disabled)`,
        )
        if (tabButton?.isConnected) {
          tabButton.focus({ preventScroll: true })
          return
        }
        const overflow = bindings.moreBtnEl?.isConnected && !bindings.moreBtnEl.disabled
          ? bindings.moreBtnEl
          : document.querySelector<HTMLButtonElement>('[data-ui="right-dock-tab-switcher-trigger"]:not(:disabled)')
        if (overflow?.isConnected) overflow.focus({ preventScroll: true })
      })
    })
  }
  return (
    <DropdownMenu.Root
      open={Boolean(contextMenuTab())}
      onOpenChange={(open) => {
        if (!open) setContextMenuTarget(null)
      }}
      placement="bottom-start"
      gutter={2}
      fitViewport
      getAnchorRect={() => {
        const target = contextMenuTarget()
        return target ? { x: target.x, y: target.y, width: 0, height: 0 } : undefined
      }}
    >
      <DropdownMenu.Portal>
        <Show when={contextMenuTab()}>
          {(targetTab) => {
            const targetID = () => targetTab().id
            const isPinned = () => Boolean(targetTab().pinned)
            const otherClosable = () => props.tabs().some((item) => item.id !== targetID() && !item.pinned)
            const rightClosable = () => {
              const list = props.tabs()
              const idx = list.findIndex((item) => item.id === targetID())
              return idx >= 0 && list.slice(idx + 1).some((item) => !item.pinned)
            }
            const allClosable = () => props.tabs().some((item) => !item.pinned)
            return (
              <DropdownMenu.Content
                class="right-dock-menu"
                data-ui="right-dock-tab-context-menu"
                onCloseAutoFocus={(event) => {
                  const id = pendingPinFocusTabID
                  if (!id) return
                  pendingPinFocusTabID = null
                  event.preventDefault()
                  restoreTabFocusAfterPin(id)
                }}
              >
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  class="right-dock-menu-item"
                  data-ui="right-dock-ctx-pin"
                  onSelect={() => {
                    const id = targetID()
                    pendingPinFocusTabID = id
                    props.onTogglePin(id)
                    restoreTabFocusAfterPin(id)
                  }}
                >
                  <Icon name="pin" size="compact" />
                  <span>{t(isPinned() ? "right_dock.tab.unpin" : "right_dock.tab.pin")}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  class="right-dock-menu-item"
                  data-ui="right-dock-ctx-expand"
                  onSelect={() => props.onToggleExpanded()}
                >
                  <Icon name={props.expanded() ? "restore" : "maximize"} size="compact" />
                  <span>{t(props.expanded() ? "right_dock.restore" : "right_dock.expand")}</span>
                </DropdownMenu.Item>
                <Show when={props.onSplitTab && props.tabs().length > 1}>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="right-dock-ctx-split"
                    onSelect={() => {
                      if (splitTab()?.id === targetID()) props.onCloseSplit?.()
                      else props.onSplitTab?.(targetID())
                    }}
                  >
                    <Icon name="panel-right" size="compact" />
                    <span>
                      {t(splitTab()?.id === targetID() ? "right_dock.split.close" : "right_dock.split.open_tab")}
                    </span>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.onRevealTabInExplorer && props.canRevealTabInExplorer?.(targetTab())}>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="right-dock-ctx-reveal-explorer"
                    onSelect={() => props.onRevealTabInExplorer?.(targetTab())}
                  >
                    <Icon name="folder-open" size="compact" />
                    <span>{t("file_editor.show_containing_folder")}</span>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.onReferenceTabInChat && props.canReferenceTabInChat?.(targetTab())}>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="right-dock-ctx-reference-chat"
                    onSelect={() => props.onReferenceTabInChat?.(targetTab())}
                  >
                    <Icon name="quotation" size="compact" />
                    <span>{t("explorer.reference_in_chat")}</span>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.onCopyRelativeTabPath && props.canCopyRelativeTabPath?.(targetTab())}>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="right-dock-ctx-copy-relative-path"
                    onSelect={() => props.onCopyRelativeTabPath?.(targetTab())}
                  >
                    <Icon name="copy" size="compact" />
                    <span>{t("explorer.copy_relative_path")}</span>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.onCopyTabPath && props.canCopyTabPath?.(targetTab())}>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="right-dock-ctx-copy-path"
                    onSelect={() => props.onCopyTabPath?.(targetTab())}
                  >
                    <Icon name="copy" size="compact" />
                    <span>{t("explorer.copy_full_path")}</span>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.onRenameTerminalTab && props.canRenameTerminalTab?.(targetTab())}>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="right-dock-ctx-rename-terminal"
                    onSelect={() => props.onRenameTerminalTab?.(targetTab())}
                  >
                    <Icon name="edit" size="compact" />
                    <span>{t("terminal.rename")}</span>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.onCopyBrowserUrl && props.canCopyBrowserUrl?.(targetTab())}>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="right-dock-ctx-copy-url"
                    onSelect={() => props.onCopyBrowserUrl?.(targetTab())}
                  >
                    <Icon name="copy" size="compact" />
                    <span>{t("browser_preview.web.copy_url")}</span>
                  </DropdownMenu.Item>
                </Show>
                <DropdownMenu.Separator />
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  class="right-dock-menu-item"
                  data-ui="right-dock-ctx-close"
                  onSelect={() => void closeTab(targetID())}
                >
                  <Icon name="close" size="compact" />
                  <span>{t("right_dock.tab.close_action")}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  class="right-dock-menu-item"
                  data-ui="right-dock-ctx-close-others"
                  disabled={!otherClosable()}
                  onSelect={() => void props.onCloseOtherTabs(targetID())}
                >
                  <Icon name="close" size="compact" />
                  <span>{t("right_dock.tab.close_others")}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  class="right-dock-menu-item"
                  data-ui="right-dock-ctx-close-right"
                  disabled={!rightClosable()}
                  onSelect={() => void props.onCloseTabsToRight(targetID())}
                >
                  <Icon name="nav-forward" size="compact" />
                  <span>{t("right_dock.tab.close_right")}</span>
                </DropdownMenu.Item>
                <Show when={props.onCloseSavedTabs}>
                  {(closeSaved) => (
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      class="right-dock-menu-item"
                      data-ui="right-dock-ctx-close-saved"
                      disabled={(props.savedClosableCount?.() ?? 0) === 0}
                      onSelect={() => void closeSaved()()}
                    >
                      <Icon name="check" size="compact" />
                      <span>{t("right_dock.tab.close_saved")}</span>
                    </DropdownMenu.Item>
                  )}
                </Show>
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  class="right-dock-menu-item"
                  data-ui="right-dock-ctx-close-all"
                  disabled={!allClosable()}
                  onSelect={() => void props.onCloseAllTabs()}
                >
                  <Icon name="delete" size="compact" />
                  <span>{t("right_dock.tab.close_all")}</span>
                </DropdownMenu.Item>
                <Show when={props.canReopenClosedTab()}>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="right-dock-ctx-reopen"
                    onSelect={() => props.onReopenClosedTab()}
                  >
                    <Icon name="rewind" size="compact" />
                    <span>{t("right_dock.tab.reopen_closed")}</span>
                  </DropdownMenu.Item>
                </Show>
              </DropdownMenu.Content>
            )
          }}
        </Show>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
