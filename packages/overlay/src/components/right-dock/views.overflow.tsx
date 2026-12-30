import { For, onCleanup, Show } from "solid-js"
import { localeTag, t, tc } from "../../utils/i18n"
import { isFormSubmitShortcut, isPlainEscapeKey } from "../../utils/keyboard"
import { Icon } from "../ui/Icon"
import { Button } from "../ui/Button"
import { DropdownMenu } from "../ui/DropdownMenu"
import { SearchField } from "../ui/SearchField"
import type { createRightDockController } from "./controller"
import type { RightDockProps } from "./model"

type DockController = ReturnType<typeof createRightDockController>

export function renderDockOverflow(controller: DockController, props: RightDockProps) {
  const {
    tabSwitcherQuery,
    setTabSwitcherQuery,
    splitTab,
    closeTab,
    activateOverflowTab,
    onOverflowMenuCloseAutoFocus,
    hiddenTabs,
    showTabSwitcherButton,
    filteredSwitcherTabs,
    tabIcon,
    tabLabel,
    bindings,
  } = controller
  let focusFilterTimer: ReturnType<typeof setTimeout> | undefined
  const clearFocusFilterTimer = () => {
    if (focusFilterTimer !== undefined) {
      clearTimeout(focusFilterTimer)
      focusFilterTimer = undefined
    }
  }
  onCleanup(clearFocusFilterTimer)
  const focusTabSwitcherFilter = () => {
    if (props.overflowMenuOpen() && bindings.tabSwitcherInputEl?.isConnected) {
      bindings.tabSwitcherInputEl.focus({ preventScroll: true })
    }
  }
  return (
    <div class="right-dock-more-wrap" data-show={String(showTabSwitcherButton())}>
      <DropdownMenu.Root
        open={props.overflowMenuOpen()}
        onOpenChange={(open) => {
          clearFocusFilterTimer()
          if (open) {
            bindings.overflowActivation = undefined
            props.onAddMenuOpenChange(false)
            setTabSwitcherQuery("")
          }
          props.onOverflowMenuOpenChange(open)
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
          data-ui="right-dock-tab-switcher-trigger"
          class="right-dock-more"
          ref={bindings.moreBtnEl}
          title={
            hiddenTabs().length > 0
              ? tc("right_dock.more_count", hiddenTabs().length)
              : t("right_dock.tab_switcher.title", { count: props.tabs().length.toLocaleString(localeTag()) })
          }
          aria-label={
            hiddenTabs().length > 0
              ? tc("right_dock.more_count", hiddenTabs().length)
              : t("right_dock.tab_switcher.title", { count: props.tabs().length.toLocaleString(localeTag()) })
          }
        >
          <Icon name="more-horizontal" size="medium" />
          <Show when={hiddenTabs().length > 0}>
            <span class="right-dock-more__count" aria-hidden="true">
              {hiddenTabs().length.toLocaleString(localeTag())}
            </span>
          </Show>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            class="right-dock-menu right-dock-overflow-menu"
            data-ui="right-dock-overflow-menu"
            onOpenAutoFocus={(event) => {
              if (!bindings.tabSwitcherInputEl?.isConnected) return
              event.preventDefault()
              focusTabSwitcherFilter()
              clearFocusFilterTimer()
              // Kobalte's MenuContentBase schedules `createSelectableList` deferAutoFocus
              // in an earlier `onMount` `setTimeout(..., 0)` which steals focus to the first
              // item; queuing our timer inside `onOpenAutoFocus` runs strictly after it.
              focusFilterTimer = setTimeout(() => {
                focusFilterTimer = undefined
                focusTabSwitcherFilter()
              }, 0)
            }}
            onCloseAutoFocus={onOverflowMenuCloseAutoFocus}
          >
            <div
              class="right-dock-overflow-search"
              onFocusIn={(event) => event.stopPropagation()}
            >
              <SearchField
                size="sm"
                clearable
                spellcheck={false}
                autocomplete="off"
                autocapitalize="off"
                inputRef={(element) => {
                  bindings.tabSwitcherInputEl = element
                }}
                inputDataUI="right-dock-tab-filter"
                value={tabSwitcherQuery()}
                placeholder={t("right_dock.tab_switcher.placeholder")}
                ariaLabel={t("right_dock.tab_switcher.placeholder")}
                onValueChange={setTabSwitcherQuery}
                onClear={() => setTabSwitcherQuery("")}
                onKeyDown={(event) => {
                  if (isPlainEscapeKey(event)) {
                    if (tabSwitcherQuery()) {
                      event.preventDefault()
                      event.stopPropagation()
                      setTabSwitcherQuery("")
                    }
                    return
                  }
                  if (isFormSubmitShortcut(event, false)) {
                    const first = filteredSwitcherTabs()[0]
                    if (first) {
                      event.preventDefault()
                      event.stopPropagation()
                      activateOverflowTab(first.id)
                    }
                    return
                  }
                  const unmodifiedArrow =
                    (event.key === "ArrowDown" || event.key === "ArrowUp") &&
                    !event.altKey &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.shiftKey
                  if (unmodifiedArrow) {
                    event.preventDefault()
                    event.stopPropagation()
                    const matches = filteredSwitcherTabs()
                    if (matches.length === 0) return
                    const menu = event.currentTarget.closest<HTMLElement>(".right-dock-overflow-menu")
                    const items = Array.from(
                      menu?.querySelectorAll<HTMLElement>('[data-ui="right-dock-overflow-tab"]:not([disabled])') ?? [],
                    )
                    const target = event.key === "ArrowDown" ? items[0] : items.at(-1)
                    target?.focus()
                    return
                  }
                  event.stopPropagation()
                }}
              />
            </div>
            <div class="right-dock-menu-heading">
              {t("right_dock.tab_switcher.title", {
                count: filteredSwitcherTabs().length.toLocaleString(localeTag()),
              })}
            </div>
            <div class="right-dock-overflow-list">
              <Show
                when={filteredSwitcherTabs().length > 0}
                fallback={<div class="right-dock-overflow-empty">{t("right_dock.tab_switcher.empty")}</div>}
              >
                <For each={filteredSwitcherTabs()}>
                  {(tab) => {
                    const label = () => tabLabel(tab)
                    const badge = () => props.badgeForTab?.(tab)
                    const isSecondary = () => splitTab()?.id === tab.id
                    return (
                      <div class="right-dock-overflow-row">
                        <DropdownMenu.Item
                          as="button"
                          type="button"
                          class="right-dock-menu-item right-dock-overflow-item"
                          data-ui="right-dock-overflow-tab"
                          data-tab={tab.id}
                          aria-description={badge()?.title || undefined}
                          closeOnSelect={false}
                          data-checked={props.active() === tab.id ? "" : undefined}
                          onSelect={() => activateOverflowTab(tab.id)}
                        >
                          <Icon name={tabIcon(tab)} size="compact" />
                          <span class="right-dock-overflow-item__label">{label()}</span>
                          <Show when={badge()?.dot}>
                            {(dotTone) => (
                              <span
                                class="right-dock-tab__dot"
                                data-tone={dotTone()}
                                title={badge()?.title}
                                aria-hidden="true"
                              />
                            )}
                          </Show>
                          <Show when={isSecondary()}>
                            <span class="right-dock-menu-item__badge">{t("right_dock.split.secondary_badge")}</span>
                          </Show>
                          <Show when={badge()?.text}>
                            {(text) => <span class="right-dock-menu-item__badge">{text()}</span>}
                          </Show>
                        </DropdownMenu.Item>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          tone="neutral"
                          class="right-dock-overflow-close"
                          title={t("right_dock.close_tab", { tab: label() })}
                          aria-label={t("right_dock.close_tab", { tab: label() })}
                          onClick={(event: MouseEvent) => {
                            event.stopPropagation()
                            void Promise.resolve(closeTab(tab.id)).then(() => {
                              requestAnimationFrame(() => {
                                if (!bindings.tabSwitcherInputEl?.isConnected) return
                                const active = document.activeElement
                                if (active && active !== document.body && active !== document.documentElement) return
                                const menu = bindings.tabSwitcherInputEl.closest<HTMLElement>('[data-ui="right-dock-overflow-menu"]')
                                const firstItem = menu?.querySelector<HTMLElement>('.right-dock-overflow-close:enabled')
                                if (firstItem?.isConnected) {
                                  firstItem.focus({ preventScroll: true })
                                } else {
                                  focusTabSwitcherFilter()
                                }
                              })
                            })
                          }}
                        >
                          <Icon name="close" size="compact" />
                        </Button>
                      </div>
                    )
                  }}
                </For>
              </Show>
            </div>
            <Show when={(props.savedClosableCount?.() ?? 0) > 0 && props.onCloseSavedTabs}>
              {(closeSaved) => (
                <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="right-dock-overflow-close-saved"
                    onSelect={() => {
                      props.onOverflowMenuOpenChange(false)
                      void closeSaved()()
                    }}
                  >
                    <Icon name="check" size="compact" />
                    <span class="right-dock-overflow-item__label">
                      {t("right_dock.tab.close_saved_count", {
                        count: (props.savedClosableCount?.() ?? 0).toLocaleString(localeTag()),
                      })}
                    </span>
                  </DropdownMenu.Item>
                </>
              )}
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
}
