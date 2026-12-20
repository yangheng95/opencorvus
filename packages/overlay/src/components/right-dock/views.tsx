import { MIN_SPLIT_RATIO, MAX_SPLIT_RATIO } from "../../store/right-dock"
import { For, Show, createMemo, type JSX } from "solid-js"
import { localeTag, t } from "../../utils/i18n"
import { Icon } from "../ui/Icon"
import { Button } from "../ui/Button"
import { DropdownMenu } from "../ui/DropdownMenu"
import { SearchField } from "../ui/SearchField"
import { Tab, TabList, Tabs } from "../ui/Tabs"
import { Tooltip } from "../ui/Tooltip"
import type { RightDockPanel } from "../../store/right-dock"
import { rightDockPanelMeta, type RightDockProps } from "./model"
import { createRightDockController } from "./controller"

export function RightDock(props: RightDockProps): JSX.Element {
  const {
    hidden,
    draggingTabID,
    dropIndicator,
    setDropIndicator,
    splitDropHover,
    setSplitDropHover,
    contextMenuTarget,
    setContextMenuTarget,
    splitDragging,
    tabSwitcherQuery,
    setTabSwitcherQuery,
    canDropToSplit,
    splitTab,
    saving,
    progress,
    saveAll,
    sideBySide,
    observeSeparator,
    handleSplitResizerPointerDown,
    handleStripWheel,
    contextMenuTab,
    openSet,
    scheduleReflow,
    closeTab,
    activateOverflowTab,
    onOverflowMenuCloseAutoFocus,
    handleTabKeyDown,
    hiddenTabs,
    showTabSwitcherButton,
    filteredSwitcherTabs,
    tabCollection,
    tabsValue,
    tabForID,
    triggerAltSplit,
    handleTabsValueChange,
    tabIcon,
    tabLabel,
    openTabChooserFromStrip,
    launchCatalogTool,
    toolGroups,
    handleTabDragStart,
    handleTabDragOver,
    handleTabDrop,
    clearTabDrag,
    handleSplitDropZoneDrop,
    bindings,
  } = createRightDockController(props)

  return (
    <Tabs
      class="right-dock-tabs-root"
      value={tabsValue()}
      onValueChange={handleTabsValueChange}
      onKeyDown={props.onKeyDown}
    >
      <div class="right-dock-tabs">
        <TabList
          class="right-dock-tab-strip"
          size="md"
          tone="neutral"
          layout="strip"
          aria-label={t("right_dock.open_tools")}
          ref={bindings.stripEl}
          onDblClick={openTabChooserFromStrip}
          onWheel={handleStripWheel}
        >
          <For each={tabCollection()}>
            {(tabID) => {
              const tab = () => tabForID(tabID)
              const title = () => tabLabel(tab())
              const tooltipText = () => props.tooltipForTab?.(tab()) || title()
              const badge = () => props.badgeForTab?.(tab())
              const closeLabel = () => t("right_dock.close_tab", { tab: title() })
              const isOpen = () => openSet().has(tabID)
              const isPinned = () => Boolean(tab().pinned)
              const shortcuts = () => {
                if (tabsValue() !== tabID) return "Delete"
                if (tab().panel === "explorer") return "Delete Control+f Meta+f"
                if (tab().panel === "file" && props.canNavigateTextFile()) {
                  return "Delete Control+f Meta+f Control+Alt+g Meta+Alt+g"
                }
                return "Delete"
              }
              const dropPos = () => (dropIndicator()?.tabID === tabID ? dropIndicator()!.position : undefined)

              return (
                <div
                  class="right-dock-tab-shell"
                  data-tab={tabID}
                  data-panel={tab().panel}
                  data-open={String(isOpen())}
                  data-overflowed={String(hidden().has(tabID))}
                  data-pinned={String(isPinned())}
                  data-dirty={badge()?.dot === "warn" ? "true" : undefined}
                  data-dragging={draggingTabID() === tabID ? "true" : undefined}
                  data-drop-position={dropPos()}
                  aria-hidden={!isOpen() || hidden().has(tabID)}
                  draggable={isOpen()}
                  onDragStart={(event: DragEvent) => handleTabDragStart(event, tabID)}
                  onDragOver={(event: DragEvent) => handleTabDragOver(event, tabID)}
                  onDragLeave={() => {
                    if (dropIndicator()?.tabID === tabID) setDropIndicator(null)
                  }}
                  onDrop={(event: DragEvent) => handleTabDrop(event, tabID)}
                  onDragEnd={clearTabDrag}
                  onMouseDown={(event: MouseEvent) => {
                    if (event.button === 1) event.preventDefault()
                  }}
                  onAuxClick={(event: MouseEvent) => {
                    if (event.button !== 1 || !isOpen()) return
                    event.preventDefault()
                    void closeTab(tabID)
                  }}
                  onContextMenu={(event: MouseEvent) => {
                    if (!isOpen()) return
                    event.preventDefault()
                    event.stopPropagation()
                    props.onAddMenuOpenChange(false)
                    props.onOverflowMenuOpenChange(false)
                    setContextMenuTarget({ tabID, x: event.clientX, y: event.clientY })
                  }}
                >
                  <Tab
                    value={tabID}
                    size="md"
                    tone="neutral"
                    class="right-dock-tab"
                    data-tab={tabID}
                    data-panel={tab().panel}
                    data-pinned={String(isPinned())}
                    data-split-secondary={splitTab()?.id === tabID ? "true" : undefined}
                    disabled={!isOpen() || hidden().has(tabID)}
                    aria-label={title()}
                    aria-keyshortcuts={shortcuts()}
                    title={tooltipText()}
                    onPointerDown={(event) => {
                      if (
                        event.button === 0 &&
                        event.altKey &&
                        !event.ctrlKey &&
                        !event.metaKey &&
                        !event.shiftKey &&
                        isOpen() &&
                        props.onSplitTab &&
                        props.tabs().length > 1
                      ) {
                        event.preventDefault()
                        event.stopPropagation()
                        triggerAltSplit(tabID)
                      }
                    }}
                    onKeyDown={(event) => handleTabKeyDown(event, tabID)}
                    onDblClick={(event) => {
                      event.stopPropagation()
                      if (isOpen()) props.onToggleExpanded()
                    }}
                  >
                    <Show when={isPinned()}>
                      <Icon name="pin" size="compact" class="right-dock-tab__pin" />
                    </Show>
                    <Icon name={tabIcon(tab())} size="medium" />
                    <span class="right-dock-tab__label">{title()}</span>
                    <Show when={badge()}>
                      {(currentBadge) => (
                        <span
                          class="right-dock-tab__badge"
                          data-dot={currentBadge().dot}
                          data-has-text={currentBadge().text ? "true" : undefined}
                          title={currentBadge().title}
                        >
                          <Show when={currentBadge().dot}>
                            {(dotTone) => <span class="right-dock-tab__dot" data-tone={dotTone()} aria-hidden="true" />}
                          </Show>
                          <Show when={currentBadge().text}>
                            {(text) => <span class="right-dock-tab__count">{text()}</span>}
                          </Show>
                        </span>
                      )}
                    </Show>
                  </Tab>
                  <Tooltip.Root
                    disabled={!props.open() || !isOpen() || hidden().has(tabID)}
                    openDelay={160}
                    placement="bottom-end"
                    gutter={7}
                    fitViewport
                  >
                    <Tooltip.Trigger
                      as={Button}
                      type="button"
                      variant="ghost"
                      size="icon"
                      tone="neutral"
                      data-chrome="icon-action"
                      class="right-dock-tab__close"
                      aria-label={closeLabel()}
                      onPointerDown={(event: PointerEvent) => event.stopPropagation()}
                      onKeyDown={(event: KeyboardEvent) => event.stopPropagation()}
                      onClick={(event: MouseEvent) => {
                        event.stopPropagation()
                        void closeTab(tabID)
                      }}
                    >
                      <Icon name="close" size="medium" />
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Content>
                        <div aria-hidden="true">{closeLabel()}</div>
                        <div>{t("right_dock.close_tab_shortcut")}</div>
                      </Tooltip.Content>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                </div>
              )
            }}
          </For>
        </TabList>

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
                  <DropdownMenu.Content class="right-dock-menu" data-ui="right-dock-tab-context-menu">
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      class="right-dock-menu-item"
                      data-ui="right-dock-ctx-pin"
                      onSelect={() => props.onTogglePin(targetID())}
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

        <div class="right-dock-more-wrap" data-show={String(showTabSwitcherButton())}>
          <DropdownMenu.Root
            open={props.overflowMenuOpen()}
            onOpenChange={(open) => {
              if (open) {
                bindings.overflowActivation = undefined
                props.onAddMenuOpenChange(false)
                setTabSwitcherQuery("")
                queueMicrotask(() => bindings.tabSwitcherInputEl?.focus({ preventScroll: true }))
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
                  ? t("right_dock.more_count", { count: hiddenTabs().length.toLocaleString(localeTag()) })
                  : t("right_dock.tab_switcher.title", { count: props.tabs().length.toLocaleString(localeTag()) })
              }
              aria-label={
                hiddenTabs().length > 0
                  ? t("right_dock.more_count", { count: hiddenTabs().length.toLocaleString(localeTag()) })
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
                onCloseAutoFocus={onOverflowMenuCloseAutoFocus}
              >
                <div class="right-dock-overflow-search">
                  <SearchField
                    size="sm"
                    clearable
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
                      if (event.key === "Escape") {
                        if (tabSwitcherQuery()) {
                          event.preventDefault()
                          event.stopPropagation()
                          setTabSwitcherQuery("")
                        }
                        return
                      }
                      if (event.key === "Enter") {
                        const first = filteredSwitcherTabs()[0]
                        if (first) {
                          event.preventDefault()
                          event.stopPropagation()
                          activateOverflowTab(first.id)
                        }
                        return
                      }
                      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
                        event.stopPropagation()
                      }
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
                                void closeTab(tab.id)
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

        <div class="right-dock-add-wrap">
          <DropdownMenu.Root
            open={props.addMenuOpen()}
            onOpenChange={(open) => {
              if (open) props.onOverflowMenuOpenChange(false)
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
              <DropdownMenu.Content class="right-dock-menu right-dock-add-menu" data-ui="right-dock-add-menu">
                <Show when={props.onQuickOpenFile}>
                  {(quickOpen) => (
                    <>
                      <DropdownMenu.Item
                        as="button"
                        type="button"
                        class="right-dock-menu-item"
                        data-ui="right-dock-add-quick-open"
                        onSelect={() => quickOpen()()}
                      >
                        <Icon name="file-code" size="compact" />
                        <span class="right-dock-add-item__label">{t("quick_open.title")}</span>
                        <kbd class="right-dock-menu-shortcut">Ctrl+P</kbd>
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
                              onSelect={() => launchCatalogTool(item)}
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
                              <Show when={item.shortcut}>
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
                    onSelect={() => props.onReopenClosedTab()}
                  >
                    <Icon name="rewind" size="compact" />
                    <span class="right-dock-add-item__label">{t("right_dock.tab.reopen_closed")}</span>
                    <kbd class="right-dock-menu-shortcut">Ctrl+Alt+T</kbd>
                  </DropdownMenu.Item>
                </Show>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>

        <Show when={(props.dirtyFileCount?.() ?? 0) > 1 && props.onSaveAllDirty}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            tone="accent"
            class="right-dock-save-all"
            data-ui="right-dock-save-all"
            title={t("file_editor.save_all_hint", {
              count: (props.dirtyFileCount?.() ?? 0).toLocaleString(localeTag()),
            })}
            disabled={saving()}
            onClick={() => void saveAll()}
          >
            <Icon name="check" size="compact" />
            <span>
              {t("file_editor.save_all", { count: (props.dirtyFileCount?.() ?? 0).toLocaleString(localeTag()) })}
            </span>
          </Button>
        </Show>

        <Show when={progress()}>
          {(value) => (
            <span role="status" class="right-dock-save-all">
              {t(saving() ? "file_editor.batch_progress" : "file_editor.batch_result", {
                done: (value().saved + value().failed).toLocaleString(localeTag()),
                total: value().total.toLocaleString(localeTag()),
                saved: value().saved.toLocaleString(localeTag()),
                failed: value().failed.toLocaleString(localeTag()),
              })}
            </span>
          )}
        </Show>
        <Show when={props.onToggleSplit && props.tabs().length > 0}>
          <Button
            type="button"
            variant={splitTab() ? "outline" : "ghost"}
            size="icon"
            tone={splitTab() ? "accent" : "neutral"}
            data-chrome="icon-action"
            data-ui="right-dock-split-toggle"
            class="right-dock-split-toggle"
            aria-pressed={Boolean(splitTab())}
            title={t(splitTab() ? "right_dock.split.close" : "right_dock.split.toggle")}
            aria-label={t(splitTab() ? "right_dock.split.close" : "right_dock.split.toggle")}
            onClick={() => props.onToggleSplit?.()}
          >
            <Icon name="panel-right" size="medium" />
          </Button>
        </Show>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          data-chrome="icon-action"
          data-ui="right-dock-expand"
          class="right-dock-expand"
          aria-pressed={props.expanded()}
          title={t(props.expanded() ? "right_dock.restore" : "right_dock.expand")}
          aria-label={t(props.expanded() ? "right_dock.restore" : "right_dock.expand")}
          onClick={() => props.onToggleExpanded()}
        >
          <Icon name={props.expanded() ? "restore" : "maximize"} size="medium" />
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          data-chrome="icon-action"
          class="right-dock-close"
          title={t("right_dock.close")}
          aria-label={t("right_dock.close")}
          onClick={() => {
            props.onAddMenuOpenChange(false)
            props.onOverflowMenuOpenChange(false)
            props.onCloseDock()
          }}
        >
          <Icon name="close" size="medium" />
        </Button>
      </div>

      <div
        ref={bindings.bodyEl}
        class="right-dock-body"
        id="rightDockBody"
        data-split={splitTab() ? "true" : undefined}
        style={
          splitTab()
            ? {
                "--right-dock-split-primary-fr": `${Math.round((props.splitRatio?.() ?? 0.5) * 1000) / 10}fr`,
                "--right-dock-split-secondary-fr": `${Math.round((1 - (props.splitRatio?.() ?? 0.5)) * 1000) / 10}fr`,
              }
            : undefined
        }
      >
        <Show when={props.open()}>
          <div class="right-dock-empty" data-active={String(props.tabs().length === 0)}>
            <div class="right-dock-empty__launcher" aria-label={t("right_dock.open_tools")}>
              <div class="right-dock-empty__hero">
                <div class="right-dock-empty__head oc-section-heading">{t("right_dock.open_tools")}</div>
                <p class="right-dock-empty__subtitle">{t("right_dock.empty_subtitle")}</p>
              </div>
              <Show when={props.onQuickOpenFile}>
                {(quickOpen) => (
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    tone="neutral"
                    class="right-dock-empty__quick-open"
                    data-ui="right-dock-empty-quick-open"
                    onClick={() => quickOpen()()}
                  >
                    <Icon name="file-code" size="compact" />
                    <span class="right-dock-empty__quick-open-label">{t("quick_open.title")}</span>
                    <kbd class="right-dock-empty__shortcut">Ctrl+P</kbd>
                  </Button>
                )}
              </Show>
              <For each={toolGroups()}>
                {(group) => (
                  <section class="right-dock-empty__group">
                    <div class="right-dock-empty__group-title">{t(group.labelKey)}</div>
                    <div class="right-dock-empty__list">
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
                            <Show when={meta.shortcut}>
                              {(shortcut) => <kbd class="right-dock-empty__shortcut">{shortcut()}</kbd>}
                            </Show>
                            <Icon class="right-dock-empty__chevron" name="chevron" size="compact" />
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
                  variant="outline"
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
                aria-valuenow={Math.round((props.splitRatio?.() ?? 0.5) * 100)}
                aria-valuemin={MIN_SPLIT_RATIO * 100}
                aria-valuemax={MAX_SPLIT_RATIO * 100}
                tabIndex={0}
                title={t("right_dock.split.resizer_hint")}
                aria-label={t("right_dock.split.resizer_hint")}
                onPointerDown={handleSplitResizerPointerDown}
                onDblClick={() => props.onSplitRatioChange?.(0.5)}
                onKeyDown={(event) => {
                  const current = props.splitRatio?.() ?? 0.5
                  if (event.key === (sideBySide() ? "ArrowLeft" : "ArrowUp")) {
                    event.preventDefault()
                    props.onSplitRatioChange?.(current - 0.05)
                  } else if (event.key === (sideBySide() ? "ArrowRight" : "ArrowDown")) {
                    event.preventDefault()
                    props.onSplitRatioChange?.(current + 0.05)
                  } else if (event.key === "Home" || event.key === "Enter") {
                    event.preventDefault()
                    props.onSplitRatioChange?.(0.5)
                  }
                }}
              />
              <header class="right-dock-split-header" data-ui="right-dock-split-header">
                <DropdownMenu.Root placement="bottom-start" gutter={4} fitViewport>
                  <DropdownMenu.Trigger
                    as="button"
                    type="button"
                    class="right-dock-split-header__picker"
                    data-ui="right-dock-split-picker"
                    title={t("right_dock.split.switch_pane")}
                    aria-label={t("right_dock.split.switch_pane")}
                  >
                    <Icon name={tabIcon(secondary())} size="compact" />
                    <span class="right-dock-split-header__title">{tabLabel(secondary())}</span>
                    <Icon name="chevron-down" size="compact" class="right-dock-split-header__caret" />
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content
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
                              onSelect={() => props.onSplitTab?.(candidate.id)}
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
                                    onSelect={() => openInSplit()(meta.id)}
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
                    onClick={() => props.onCloseSplit?.()}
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
    </Tabs>
  )
}
