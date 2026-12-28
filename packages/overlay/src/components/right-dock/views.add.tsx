import { For, Show } from "solid-js"
import { t } from "../../utils/i18n"
import { QUICK_OPEN_SHORTCUT } from "../../solid/hotkey"
import { DOCK_SHORTCUTS, dockPanelShortcut } from "../titlebar/file-shortcuts"
import { Icon } from "../ui/Icon"
import { Button } from "../ui/Button"
import { DropdownMenu } from "../ui/DropdownMenu"
import type { createRightDockController } from "./controller"
import type { RightDockProps } from "./model"

type DockController = ReturnType<typeof createRightDockController>

export function renderDockAdd(controller: DockController, props: RightDockProps) {
  const {
    clearAddMenuLaunch,
    markDelegatedAddMenuLaunch,
    reopenClosedTabFromAddMenu,
    launchCatalogTool,
    onAddMenuCloseAutoFocus,
    toolGroups,
  } = controller
  return (
    <div class="right-dock-add-wrap">
      <DropdownMenu.Root
        open={props.addMenuOpen()}
        onOpenChange={(open) => {
          if (open) {
            clearAddMenuLaunch()
            props.onOverflowMenuOpenChange(false)
          }
          props.onAddMenuOpenChange(open)
        }}
        placement="bottom-end"
        gutter={6}
        fitViewport
      >
        <DropdownMenu.Trigger
          as={Button}
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          data-chrome="icon-action"
          class="right-dock-add"
          title={t("right_dock.add")}
          aria-label={t("right_dock.add")}
        >
          <Icon name="plus" size="medium" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            class="right-dock-menu right-dock-add-menu"
            data-ui="right-dock-add-menu"
            onCloseAutoFocus={onAddMenuCloseAutoFocus}
          >
            <Show when={props.onQuickOpenFile}>
              {(quickOpen) => (
                <>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="right-dock-add-quick-open"
                    onSelect={() => {
                      markDelegatedAddMenuLaunch()
                      quickOpen()()
                    }}
                  >
                    <Icon name="file-code" size="compact" />
                    <span class="right-dock-add-item__label">{t("quick_open.title")}</span>
                    <kbd class="right-dock-menu-shortcut">{QUICK_OPEN_SHORTCUT.display}</kbd>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator />
                </>
              )}
            </Show>
            <For each={toolGroups()}>
              {(group, groupIndex) => (
                <>
                  <Show when={groupIndex() > 0}>
                    <DropdownMenu.Separator />
                  </Show>
                  <div class="right-dock-menu-heading">{t(group.labelKey)}</div>
                  <For each={group.items}>
                    {(item) => {
                      const alreadyOpen = () =>
                        !item.multiInstance && props.tabs().some((tab) => tab.panel === item.id)
                      return (
                        <DropdownMenu.Item
                          as="button"
                          type="button"
                          class="right-dock-menu-item right-dock-add-item"
                          data-ui={`right-dock-add-${item.id}`}
                          data-open={alreadyOpen() ? "true" : undefined}
                          onSelect={() => {
                            launchCatalogTool(item)
                          }}
                        >
                          <Icon name={item.icon} size="compact" />
                          <span class="right-dock-add-item__label">{t(item.labelKey)}</span>
                          <Show when={alreadyOpen()}>
                            <span
                              class="right-dock-add-item__open-dot"
                              title={t("right_dock.tab.already_open")}
                              aria-hidden="true"
                            />
                          </Show>
                          <Show when={dockPanelShortcut(item.id)}>
                            {(shortcut) => <kbd class="right-dock-menu-shortcut">{shortcut()}</kbd>}
                          </Show>
                        </DropdownMenu.Item>
                      )
                    }}
                  </For>
                </>
              )}
            </For>
            <Show when={props.canReopenClosedTab()}>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                as="button"
                type="button"
                class="right-dock-menu-item"
                data-ui="right-dock-add-reopen"
                onSelect={() => {
                  reopenClosedTabFromAddMenu()
                }}
              >
                <Icon name="rewind" size="compact" />
                <span class="right-dock-add-item__label">{t("right_dock.tab.reopen_closed")}</span>
                <kbd class="right-dock-menu-shortcut">{DOCK_SHORTCUTS.reopen.display}</kbd>
              </DropdownMenu.Item>
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
}
