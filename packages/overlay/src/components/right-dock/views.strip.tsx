import { For, Show } from "solid-js"
import { t } from "../../utils/i18n"
import { Icon } from "../ui/Icon"
import { Button } from "../ui/Button"
import { Tab, TabList } from "../ui/Tabs"
import { Tooltip } from "../ui/Tooltip"
import type { createRightDockController } from "./controller"
import type { RightDockProps } from "./model"

type DockController = ReturnType<typeof createRightDockController>

export function renderDockStrip(controller: DockController, props: RightDockProps) {
  const {
    hidden,
    draggingTabID,
    dropIndicator,
    setDropIndicator,
    setContextMenuTarget,
    splitTab,
    handleStripWheel,
    openSet,
    closeTab,
    handleTabKeyDown,
    markUserTabInteraction,
    tabCollection,
    tabsValue,
    tabForID,
    triggerAltSplit,
    tabIcon,
    tabLabel,
    openTabChooserFromStrip,
    handleTabDragStart,
    handleTabDragOver,
    handleTabDrop,
    clearTabDrag,
    bindings,
  } = controller
  return (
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
              inert={!isOpen() || hidden().has(tabID)}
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
                aria-description={badge()?.title || undefined}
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
                    return
                  }
                  if (event.button === 0 && isOpen()) markUserTabInteraction(tabID)
                }}
                onPointerUp={(event) => {
                  if (event.button === 0 && isOpen()) markUserTabInteraction(tabID)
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
                  disabled={!isOpen() || hidden().has(tabID)}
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
  )
}
