import { For, Show, createMemo, onCleanup } from "solid-js"
import { t } from "../../utils/i18n"
import { QUICK_OPEN_SHORTCUT } from "../../solid/hotkey"
import { dockPanelShortcut } from "../titlebar/file-shortcuts"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { Icon } from "../ui/Icon"
import { Button } from "../ui/Button"
import { DropdownMenu } from "../ui/DropdownMenu"
import type { RightDockPanel } from "../../store/right-dock"
import { rightDockPanelMeta, type RightDockProps } from "./model"
import type { createRightDockController } from "./controller"

type DockController = ReturnType<typeof createRightDockController>

export function renderDockBody(controller: DockController, props: RightDockProps) {
  const {
    splitDropHover,
    setSplitDropHover,
    splitDragging,
    canDropToSplit,
    splitTab,
    sideBySide,
    splitBounds,
    effectiveSplitRatio,
    observeSeparator,
    handleSplitResizerPointerDown,
    scheduleReflow,
    tabIcon,
    tabLabel,
    launchCatalogTool,
    toolGroups,
    handleSplitDropZoneDrop,
    bindings,
  } = controller
  return (
    <div
      ref={bindings.bodyEl}
      class="right-dock-body"
      id="rightDockBody"
      data-split={splitTab() ? "true" : undefined}
      style={
        splitTab()
          ? {
              "--right-dock-split-primary-fr": `${Math.round(effectiveSplitRatio() * 1000) / 10}fr`,
              "--right-dock-split-secondary-fr": `${Math.round((1 - effectiveSplitRatio()) * 1000) / 10}fr`,
            }
          : undefined
      }
    >
      <Show when={props.open()}>
        <div class="right-dock-empty" data-active={String(props.tabs().length === 0)}>
          <div class="right-dock-empty__launcher" aria-label={t("right_dock.empty_title")}>
            <div class="right-dock-empty__hero">
              <div class="right-dock-empty__head oc-section-heading">{t("right_dock.empty_title")}</div>
              <p class="right-dock-empty__subtitle">{t("right_dock.empty_subtitle")}</p>
            </div>
            <Show when={props.onQuickOpenFile}>
              {(quickOpen) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="md"
                  tone="neutral"
                  class="right-dock-empty__quick-open"
                  data-ui="right-dock-empty-quick-open"
                  onClick={() => quickOpen()()}
                >
                  <Icon name="search" size="compact" />
                  <span class="right-dock-empty__quick-open-label">{t("quick_open.title")}</span>
                  <kbd class="right-dock-empty__shortcut">{QUICK_OPEN_SHORTCUT.display}</kbd>
                </Button>
              )}
            </Show>
            <For each={toolGroups()}>
              {(group) => (
                <section class="right-dock-empty__group" data-group={group.id}>
                  <div class="right-dock-empty__group-title">{t(group.labelKey)}</div>
                  <div class="right-dock-empty__list" data-group={group.id}>
                    <For each={group.items}>
                      {(meta) => (
                        <Button
                          type="button"
                          variant="ghost"
                          size="md"
                          tone="neutral"
                          class="right-dock-empty__item"
                          data-ui={`right-dock-empty-${meta.id}`}
                          onClick={(event) => {
                            const origin = event.currentTarget
                            launchCatalogTool(meta)
                            bindings.focusReturn = { origin }
                            scheduleReflow()
                          }}
                        >
                          <span class="right-dock-empty__icon" aria-hidden="true">
                            <Icon name={meta.icon} size="compact" />
                          </span>
                          <span class="right-dock-empty__copy">
                            <span class="right-dock-empty__label">{t(meta.labelKey)}</span>
                            <Show when={meta.descriptionKey}>
                              {(key) => <span class="right-dock-empty__desc">{t(key())}</span>}
                            </Show>
                          </span>
                          <Show when={dockPanelShortcut(meta.id)}>
                            {(shortcut) => <kbd class="right-dock-empty__shortcut">{shortcut()}</kbd>}
                          </Show>
                        </Button>
                      )}
                    </For>
                  </div>
                </section>
              )}
            </For>
            <Show when={props.canReopenClosedTab()}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                class="right-dock-empty__reopen"
                data-ui="right-dock-empty-reopen"
                onClick={() => props.onReopenClosedTab()}
              >
                <Icon name="rewind" size="compact" />
                <span>{t("right_dock.tab.reopen_closed")}</span>
              </Button>
            </Show>
          </div>
        </div>
      </Show>
      <Show when={splitTab()}>
        {(secondary) => (
          <>
            <div
              class="right-dock-split-resizer"
              data-ui="right-dock-split-resizer"
              data-active={splitDragging() ? "true" : undefined}
              ref={observeSeparator}
              role="separator"
              aria-orientation={sideBySide() ? "vertical" : "horizontal"}
              aria-valuenow={Math.round(effectiveSplitRatio() * 100)}
              aria-valuemin={Math.round(splitBounds().min * 100)}
              aria-valuemax={Math.round(splitBounds().max * 100)}
              tabIndex={0}
              title={t("right_dock.split.resizer_hint")}
              aria-label={t("right_dock.split.resizer_hint")}
              onPointerDown={handleSplitResizerPointerDown}
              onDblClick={() => props.onSplitRatioChange?.(0.5)}
              onKeyDown={(event) => {
                if (
                  event.defaultPrevented ||
                  isImeKeyboardEvent(event) ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey
                ) {
                  return
                }
                const bounds = splitBounds()
                const current = effectiveSplitRatio()
                if (event.key === (sideBySide() ? "ArrowLeft" : "ArrowUp")) {
                  event.preventDefault()
                  props.onSplitRatioChange?.(Math.max(bounds.min, current - 0.05))
                } else if (event.key === (sideBySide() ? "ArrowRight" : "ArrowDown")) {
                  event.preventDefault()
                  props.onSplitRatioChange?.(Math.min(bounds.max, current + 0.05))
                } else if (event.key === "Home" || event.key === "Enter") {
                  event.preventDefault()
                  props.onSplitRatioChange?.(Math.min(bounds.max, Math.max(bounds.min, 0.5)))
                }
              }}
            />
            <header class="right-dock-split-header" data-ui="right-dock-split-header">
              {(() => {
                let release: AbortController | undefined
                let menu: HTMLElement | undefined
                const clearOpeningGesture = () => {
                  release?.abort()
                  release = undefined
                }
                onCleanup(clearOpeningGesture)
                function trackOpeningGesture(event: PointerEvent) {
                  clearOpeningGesture()
                  if (event.button !== 0) return
                  const pointer = event.pointerId
                  const owner = event.currentTarget as HTMLElement
                  release = new AbortController()
                  const options = { capture: true, signal: release.signal }
                  const finish = (end: PointerEvent) => {
                    if (end.pointerId !== pointer) return
                    clearOpeningGesture()
                    // Kobalte selects and closes on pointerup, even with a different press origin.
                    if (end.type === "pointerup" && menu && end.composedPath().includes(menu)) {
                      end.stopPropagation()
                    }
                  }
                  owner.ownerDocument.addEventListener("pointerup", finish, options)
                  owner.ownerDocument.addEventListener("pointercancel", finish, options)
                  owner.ownerDocument.addEventListener("pointerdown", finish, options)
                }
                return (
                  <DropdownMenu.Root
                    placement="bottom-start"
                    gutter={4}
                    fitViewport
                    onOpenChange={(open) => {
                      if (!open) clearOpeningGesture()
                    }}
                  >
                    <DropdownMenu.Trigger
                      as="button"
                      type="button"
                      class="right-dock-split-header__picker"
                      data-ui="right-dock-split-picker"
                      title={t("right_dock.split.switch_pane")}
                      aria-label={t("right_dock.split.switch_pane")}
                      onPointerDown={trackOpeningGesture}
                    >
                      <Icon name={tabIcon(secondary())} size="compact" />
                      <span class="right-dock-split-header__title">{tabLabel(secondary())}</span>
                      <Icon name="chevron-down" size="compact" class="right-dock-split-header__caret" />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content
                        ref={(element) => { menu = element }}
                        class="right-dock-menu right-dock-split-picker-menu"
                        data-ui="right-dock-split-picker-menu"
                      >
                        <div class="right-dock-menu-heading">{t("right_dock.split.switch_pane")}</div>
                        <For each={props.tabs().filter((tab) => tab.id !== props.active())}>
                          {(candidate) => {
                            const isCurrent = () => candidate.id === secondary().id
                            return (
                              <DropdownMenu.Item
                                as="button"
                                type="button"
                                class="right-dock-menu-item"
                                data-ui="right-dock-split-picker-tab"
                                data-tab={candidate.id}
                                data-checked={isCurrent() ? "" : undefined}
                                onSelect={() => {
                                  props.onSplitTab?.(candidate.id)
                                }}
                              >
                                <Icon name={tabIcon(candidate)} size="compact" />
                                <span class="right-dock-overflow-item__label">{tabLabel(candidate)}</span>
                                <Show when={isCurrent()}>
                                  <Icon name="check" size="compact" />
                                </Show>
                              </DropdownMenu.Item>
                            )
                          }}
                        </For>
                        <Show when={props.onOpenInSplit}>
                          {(openInSplit) => {
                            const quickPanels = createMemo(() => {
                              const openPanelSet = new Set(props.tabs().map((tab) => tab.panel))
                              const coreIDs: RightDockPanel[] = ["explorer", "search", "diff", "terminal", "browser"]
                              return coreIDs
                                .map((id) => rightDockPanelMeta(id))
                                .filter((meta) => meta.multiInstance || !openPanelSet.has(meta.id))
                            })
                            return (
                              <Show when={quickPanels().length > 0}>
                                <DropdownMenu.Separator />
                                <div class="right-dock-menu-heading">{t("right_dock.split.open_tool")}</div>
                                <For each={quickPanels()}>
                                  {(meta) => (
                                    <DropdownMenu.Item
                                      as="button"
                                      type="button"
                                      class="right-dock-menu-item"
                                      data-ui={`right-dock-split-open-${meta.id}`}
                                      onSelect={() => {
                                        openInSplit()(meta.id)
                                      }}
                                    >
                                      <Icon name={meta.icon} size="compact" />
                                      <span class="right-dock-overflow-item__label">{t(meta.labelKey)}</span>
                                    </DropdownMenu.Item>
                                  )}
                                </For>
                              </Show>
                            )
                          }}
                        </Show>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                )
              })()}
              <div class="right-dock-split-header__actions">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="right-dock-split-swap"
                  title={t("right_dock.split.swap_hint")}
                  aria-label={t("right_dock.split.swap")}
                  onClick={() => props.onSwapSplit?.()}
                >
                  <Icon name="git-compare" size="compact" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="right-dock-split-close"
                  title={t("right_dock.split.close")}
                  aria-label={t("right_dock.split.close")}
                  onClick={() => {
                    const dock = bindings.bodyEl?.closest<HTMLElement>(".right-dock")
                    props.onCloseSplit?.()
                    requestAnimationFrame(() => {
                      const active = document.activeElement
                      if (active && active !== document.body && active.isConnected) return
                      const body = bindings.bodyEl
                      const primaryView = body?.querySelector<HTMLElement>(
                        '.center-workbench-view[data-active="true"]:not([data-split-role="secondary"])',
                      )
                      const primaryControl = primaryView?.querySelector<HTMLElement>(
                        '.cm-content[contenteditable="true"], textarea:not([disabled]), [tabindex="0"]',
                      )
                      if (
                        primaryControl?.isConnected &&
                        primaryControl.getClientRects().length > 0 &&
                        !primaryControl.closest('[hidden], [inert], [aria-hidden="true"]')
                      ) {
                        primaryControl.focus({ preventScroll: true })
                        return
                      }
                      const activeTab = dock?.querySelector<HTMLButtonElement>(
                        '.right-dock-tab[aria-selected="true"]:enabled',
                      )
                      if (activeTab?.isConnected && activeTab.getClientRects().length > 0) {
                        activeTab.focus({ preventScroll: true })
                      }
                    })
                  }}
                >
                  <Icon name="close" size="compact" />
                </Button>
              </div>
            </header>
          </>
        )}
      </Show>
      {props.children}
      <Show when={canDropToSplit()}>
        <div
          class="right-dock-split-dropzone"
          data-ui="right-dock-split-dropzone"
          data-hover={splitDropHover() ? "true" : undefined}
          role="region"
          aria-label={t("right_dock.split.drop_hint")}
          onDragOver={(event) => {
            event.preventDefault()
            if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
            if (!splitDropHover()) setSplitDropHover(true)
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
            setSplitDropHover(false)
          }}
          onDrop={handleSplitDropZoneDrop}
        >
          <div class="right-dock-split-dropzone__card">
            <Icon name="panel-right" size="medium" />
            <span>{t("right_dock.split.drop_hint")}</span>
          </div>
        </div>
      </Show>
    </div>
  )
}
