import { For, Show, createEffect, createMemo, createSignal, onCleanup, type Accessor, type JSX } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import { Icon, type IconName } from "./ui/Icon"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Tab, TabList, Tabs } from "./ui/Tabs"
import { Tooltip } from "./ui/Tooltip"
import { randomUUID } from "../utils/random-id"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { restoreRightDockFocus } from "../utils/right-dock-focus"

export type RightDockPanel =
  | "requirements"
  | "goals"
  | "deliveries"
  | "explorer"
  | "diff"
  | "browser"
  | "screenshots"
  | "subagent"
  | "side-chat"
  | "file"
  | "artifact"

export interface RightDockPanelMeta {
  id: RightDockPanel
  icon: IconName
  labelKey: string
  tabLabelKey: string
}

export interface RightDockTab {
  id: string
  panel: RightDockPanel
}

// Tools listed in the empty-page chooser and the "+" add menu, in display order.
// "file" is opened programmatically by the editor, so it is not user-addable.
export const RIGHT_DOCK_CATALOG: readonly RightDockPanelMeta[] = [
  { id: "browser", icon: "web-search", labelKey: "right_dock.tool.browser", tabLabelKey: "right_dock.tab.new" },
  { id: "diff", icon: "files", labelKey: "right_dock.tool.review", tabLabelKey: "right_dock.tool.review" },
  { id: "explorer", icon: "folder", labelKey: "explorer.title", tabLabelKey: "explorer.title" },
  { id: "screenshots", icon: "screenshots", labelKey: "screenshots.title", tabLabelKey: "screenshots.title" },
  { id: "deliveries", icon: "file-document", labelKey: "deliveries.title", tabLabelKey: "deliveries.title" },
  {
    id: "requirements",
    icon: "spec",
    labelKey: "right_dock.tool.requirements",
    tabLabelKey: "right_dock.tool.requirements",
  },
  { id: "goals", icon: "goals", labelKey: "task_scope.goals", tabLabelKey: "task_scope.goals" },
]

const FILE_PANEL_META: RightDockPanelMeta = {
  id: "file",
  icon: "file-document",
  labelKey: "file.title",
  tabLabelKey: "file.title",
}

const ARTIFACT_PANEL_META: RightDockPanelMeta = {
  id: "artifact",
  icon: "file-document",
  labelKey: "deliveries.title",
  tabLabelKey: "deliveries.title",
}

const SUBAGENT_PANEL_META: RightDockPanelMeta = {
  id: "subagent",
  icon: "config-agent-models",
  labelKey: "right_dock.tool.subagent",
  tabLabelKey: "right_dock.tool.subagent",
}

const SIDE_CHAT_PANEL_META: RightDockPanelMeta = {
  id: "side-chat",
  icon: "side-chat",
  labelKey: "side_chat.title",
  tabLabelKey: "side_chat.title",
}

// Environment Information is the parent launcher for every Right Dock
// feature. Visibility remains data-driven in TaskDirBar; this catalog only
// centralizes identity, order, icon, and labels.
export const RIGHT_DOCK_ENVIRONMENT_TOOL_CATALOG: readonly RightDockPanelMeta[] = [
  ...RIGHT_DOCK_CATALOG,
  FILE_PANEL_META,
]

const ALL_RIGHT_DOCK_PANELS = [
  ...RIGHT_DOCK_CATALOG.map((meta) => meta.id),
  SUBAGENT_PANEL_META.id,
  SIDE_CHAT_PANEL_META.id,
  FILE_PANEL_META.id,
  ARTIFACT_PANEL_META.id,
] as const

const FIXED_RIGHT_DOCK_TABS = new Map<RightDockPanel, RightDockTab>(
  ALL_RIGHT_DOCK_PANELS.map((panel) => [panel, { id: panel, panel }]),
)

const META_BY_ID = Object.fromEntries(
  [...RIGHT_DOCK_CATALOG, SUBAGENT_PANEL_META, SIDE_CHAT_PANEL_META, FILE_PANEL_META, ARTIFACT_PANEL_META].map((meta) => [
    meta.id,
    meta,
  ]),
) as Record<RightDockPanel, RightDockPanelMeta>

export function rightDockPanelMeta(id: RightDockPanel): RightDockPanelMeta {
  return META_BY_ID[id]
}

export interface RightDockProps {
  /** Open tool tabs, in tab order (active tab is last). */
  tabs: Accessor<RightDockTab[]>
  /** Whether the Dock is visible. Open file drafts retain their tab mount while hidden. */
  open: Accessor<boolean>
  /** Currently active (visible) tab. */
  active: Accessor<string | null>
  onSelect: (tabID: string) => void
  onOpen: (panel: RightDockPanel) => void
  onNewBrowserTab: (tabID: string) => void
  onClose: (tabID: string) => Promise<boolean>
  onCloseDock: () => void
  canNavigateTextFile: Accessor<boolean>
  onKeyDown?: JSX.EventHandler<HTMLDivElement, KeyboardEvent>
  addMenuOpen: Accessor<boolean>
  onAddMenuOpenChange: (open: boolean) => void
  overflowMenuOpen: Accessor<boolean>
  onOverflowMenuOpenChange: (open: boolean) => void
  titleForTab?: (tab: RightDockTab) => string | undefined
  iconForTab?: (tab: RightDockTab) => IconName | undefined
  /** Panel bodies. Open browser/file owners and the child transcript survive tool selection changes. */
  children: JSX.Element
}

export function RightDock(props: RightDockProps): JSX.Element {
  let stripEl!: HTMLDivElement
  let moreBtnEl!: HTMLButtonElement
  let disposed = false
  let focusReturn: { origin: Element; tabID?: string } | undefined
  let overflowActivation: { origin: Element; tabID: string } | undefined
  const [hidden, setHidden] = createSignal<Set<string>>(new Set())

  const openSet = () => new Set(props.tabs().map((tab) => tab.id))

  function reflow(): void {
    const strip = stripEl
    const moreBtn = moreBtnEl
    if (!strip) return
    const tabEls = Array.from(strip.querySelectorAll<HTMLElement>('.right-dock-tab-shell[data-open="true"]'))
    const avail = strip.clientWidth
    if (avail === 0) return
    if (tabEls.length === 0) {
      commitHidden(new Set<string>())
      return
    }

    const stripStyle = getComputedStyle(strip)
    const gap = Number.parseFloat(stripStyle.columnGap)
    const minimumTabWidth = Number.parseFloat(getComputedStyle(tabEls[0]).minWidth)
    const dockGap = Number.parseFloat(getComputedStyle(strip.parentElement!).columnGap)
    const overflowControlWidth = Number.parseFloat(getComputedStyle(moreBtn).width) + dockGap
    const overflowVisible = hidden().size > 0
    // When overflow is already visible, reconstruct the width the strip would
    // regain after removing that control before deciding every tab fits again.
    const fullStripWidth = avail + (overflowVisible ? overflowControlWidth : 0)
    const allTabsMinimumWidth = tabEls.length * minimumTabWidth + Math.max(0, tabEls.length - 1) * gap
    if (allTabsMinimumWidth <= fullStripWidth) {
      commitHidden(new Set<string>())
      return
    }

    const budget = avail - (overflowVisible ? 0 : overflowControlWidth)
    // Capacity follows the stable minimum contract, not the current flexed
    // widths, so hiding one tab cannot make the next reflow hide another.
    const visibleCapacity = Math.max(1, Math.floor((budget + gap) / (minimumTabWidth + gap)))
    const order = props.tabs()
    const activeKey = props.active()
    const lastKey = order[order.length - 1]?.id ?? null
    const visible = new Set<string>()
    const requiredKey = activeKey ?? lastKey
    if (requiredKey) visible.add(requiredKey)

    for (let j = order.length - 1; j >= 0 && visible.size < visibleCapacity; j--) {
      visible.add(order[j].id)
    }

    const nextHidden = new Set<string>()
    for (const el of tabEls) {
      const key = el.dataset.tab
      if (key && !visible.has(key)) nextHidden.add(key)
    }
    commitHidden(nextHidden)
  }

  // Only write the `hidden` signal when the overflow set actually changes.
  // Reflow runs on every tab/active/resize change and previously allocated a
  // fresh Set each time, so identical results still re-rendered the strip —
  // which re-triggered the ResizeObserver and produced a visible tab flicker.
  function commitHidden(next: Set<string>): void {
    const prev = hidden()
    if (prev.size === next.size) {
      let same = true
      for (const key of next) {
        if (!prev.has(key)) {
          same = false
          break
        }
      }
      if (same) return
    }
    setHidden(next)
  }

  function reflowAndRestoreFocus(): void {
    reflow()
    const request = focusReturn
    focusReturn = undefined
    if (!request || disposed || !props.open()) return
    if (request.tabID !== undefined && (props.active() !== request.tabID || props.overflowMenuOpen())) return
    const dock = stripEl.closest<HTMLElement>("#rightDock")
    if (dock) restoreRightDockFocus(dock, request.origin)
  }
  const reflowScheduler = createAnimationFrameScheduler(reflowAndRestoreFocus)
  const scheduleReflow = reflowScheduler.schedule
  onCleanup(() => {
    disposed = true
    focusReturn = undefined
    overflowActivation = undefined
    reflowScheduler.cancel()
  })

  async function closeTab(tabID: string): Promise<void> {
    const origin = document.activeElement
    const closed = await props.onClose(tabID)
    if (!closed || disposed || !props.open() || props.tabs().some((tab) => tab.id === tabID) || !origin) return
    focusReturn = { origin }
    scheduleReflow()
  }

  function activateOverflowTab(tabID: string): void {
    const origin = moreBtnEl.ownerDocument.activeElement
    props.onSelect(tabID)
    const activation = origin && props.open() && props.active() === tabID ? { origin, tabID } : undefined
    overflowActivation = activation
    props.onOverflowMenuOpenChange(false)
    if (!activation) return

    focusReturn = activation
    // Let the controlled selection and menu close settle before focusing the revealed tab.
    queueMicrotask(() => {
      if (focusReturn !== activation) return
      reflowScheduler.cancel()
      reflowAndRestoreFocus()
    })
  }

  function onOverflowMenuCloseAutoFocus(event: Event): void {
    const activation = overflowActivation
    overflowActivation = undefined
    if (!activation || !props.open() || props.active() !== activation.tabID) return
    event.preventDefault()
  }

  function handleTabKeyDown(event: KeyboardEvent, tabID: string): void {
    if (event.key !== "Delete" || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    void closeTab(tabID)
  }

  createEffect(() => {
    // re-run when tabs/active change
    props.tabs()
    props.active()
    scheduleReflow()
  })

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => scheduleReflow())
    createEffect(() => {
      if (stripEl) ro.observe(stripEl)
    })
    onCleanup(() => ro.disconnect())
  }

  const hiddenTabs = () => props.tabs().filter((tab) => hidden().has(tab.id))
  createEffect(() => {
    if (hiddenTabs().length === 0 && props.overflowMenuOpen()) {
      props.onOverflowMenuOpenChange(false)
    }
  })
  const browserTabIdentitySignature = createMemo(() =>
    props
      .tabs()
      .filter((tab) => tab.panel === "browser")
      .map((tab) => tab.id)
      .sort()
      .join("\u0000"),
  )
  const nextBlankBrowserTab = createMemo<RightDockTab>(() => {
    browserTabIdentitySignature()
    return { id: `browser:${randomUUID()}`, panel: "browser" }
  })
  const tabCollection = () => {
    const open = props.tabs()
    const openIDs = new Set(open.map((tab) => tab.id))
    return [
      ...open.map((tab) => tab.id),
      ...ALL_RIGHT_DOCK_PANELS.filter((panel) => !openIDs.has(panel)),
      nextBlankBrowserTab().id,
    ]
  }
  const tabsValue = () => (props.open() ? props.active() : null) ?? nextBlankBrowserTab().id
  const tabForID = (tabID: string): RightDockTab => {
    const openTab = props.tabs().find((tab) => tab.id === tabID)
    if (openTab) return openTab
    const fixedTab = FIXED_RIGHT_DOCK_TABS.get(tabID as RightDockPanel)
    if (fixedTab) return fixedTab
    const nextBrowserTab = nextBlankBrowserTab()
    if (nextBrowserTab.id === tabID) return nextBrowserTab
    throw new Error(`Right Dock tab "${tabID}" has no open, fixed, or reserved identity`)
  }
  const tabTitle = (tab: RightDockTab) => props.titleForTab?.(tab) || t(rightDockPanelMeta(tab.panel).tabLabelKey)
  const tabIcon = (tab: RightDockTab): IconName => props.iconForTab?.(tab) ?? rightDockPanelMeta(tab.panel).icon
  const tabLabels = createMemo(() => {
    const byTitle = new Map<string, string[]>()
    for (const tab of props.tabs()) {
      const title = tabTitle(tab)
      const ids = byTitle.get(title)
      if (ids) ids.push(tab.id)
      else byTitle.set(title, [tab.id])
    }
    const labels = new Map<string, string>()
    for (const [title, ids] of byTitle) {
      ids.forEach((id, index) => {
        labels.set(id, ids.length === 1 ? title : t("right_dock.tab.duplicate_title", {
          index: (index + 1).toLocaleString(localeTag()),
          title,
        }))
      })
    }
    return labels
  })
  const tabLabel = (tab: RightDockTab) => tabLabels().get(tab.id) ?? tabTitle(tab)

  function openTabChooserFromStrip(event: MouseEvent): void {
    if (event.target !== event.currentTarget) return
    props.onOverflowMenuOpenChange(false)
    props.onAddMenuOpenChange(true)
  }

  function addMenuGroups() {
    const items = RIGHT_DOCK_CATALOG.map((meta) => ({
      id: meta.id,
      label: t(meta.labelKey),
      icon: meta.icon,
      enabled: meta.id === "browser" || !props.tabs().some((tab) => tab.panel === meta.id),
    }))
    return [{ items: items.slice(0, 5) }, { items: items.slice(5, 6) }, { items: items.slice(6) }]
  }

  return (
    <Tabs class="right-dock-tabs-root" value={tabsValue()} onValueChange={props.onSelect} onKeyDown={props.onKeyDown}>
      <div class="right-dock-tabs">
        <TabList
          class="right-dock-tab-strip"
          size="md"
          tone="neutral"
          layout="strip"
          aria-label={t("right_dock.open_tools")}
          ref={stripEl}
          onDblClick={openTabChooserFromStrip}
        >
          <For each={tabCollection()}>
            {(tabID) => {
              const tab = () => tabForID(tabID)
              const title = () => tabLabel(tab())
              const closeLabel = () => t("right_dock.close_tab", { tab: title() })
              const meta = () => rightDockPanelMeta(tab().panel)
              const isOpen = () => openSet().has(tabID)
              const shortcuts = () => {
                if (tabsValue() !== tabID) return "Delete"
                if (tab().panel === "explorer") return "Delete Control+f Meta+f"
                if (tab().panel === "file" && props.canNavigateTextFile()) {
                  return "Delete Control+f Meta+f Control+Alt+g Meta+Alt+g"
                }
                return "Delete"
              }
              return (
                <div
                  class="right-dock-tab-shell"
                  data-tab={tabID}
                  data-panel={tab().panel}
                  data-open={String(isOpen())}
                  data-overflowed={String(hidden().has(tabID))}
                  aria-hidden={!isOpen() || hidden().has(tabID)}
                >
                  <Tab
                    value={tabID}
                    size="md"
                    tone="neutral"
                    class="right-dock-tab"
                    data-tab={tabID}
                    data-panel={tab().panel}
                    disabled={!isOpen() || hidden().has(tabID)}
                    aria-label={title()}
                    aria-keyshortcuts={shortcuts()}
                    title={title()}
                    onKeyDown={(event) => handleTabKeyDown(event, tabID)}
                  >
                    <Icon name={tabIcon(tab())} size="medium" />
                    <span class="right-dock-tab__label">{title()}</span>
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

        <div class="right-dock-more-wrap" data-show={String(hiddenTabs().length > 0)}>
          <DropdownMenu.Root
            open={props.overflowMenuOpen()}
            onOpenChange={(open) => {
              if (open) {
                overflowActivation = undefined
                props.onAddMenuOpenChange(false)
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
              class="right-dock-more"
              ref={moreBtnEl}
              title={t("right_dock.more")}
              aria-label={t("right_dock.more")}
            >
              <Icon name="more-horizontal" size="medium" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                class="right-dock-menu"
                data-ui="right-dock-overflow-menu"
                onCloseAutoFocus={onOverflowMenuCloseAutoFocus}
              >
                <For each={hiddenTabs()}>
                  {(tab) => {
                    const meta = () => rightDockPanelMeta(tab.panel)
                    return (
                      <DropdownMenu.Item
                        as="button"
                        type="button"
                        class="right-dock-menu-item"
                        closeOnSelect={false}
                        data-checked={props.active() === tab.id ? "" : undefined}
                        onSelect={() => activateOverflowTab(tab.id)}
                      >
                        <Icon name={tabIcon(tab)} size="compact" />
                        <span>{tabLabel(tab)}</span>
                      </DropdownMenu.Item>
                    )
                  }}
                </For>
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
              <DropdownMenu.Content class="right-dock-menu" data-ui="right-dock-add-menu">
                <For each={addMenuGroups()}>
                  {(group, groupIndex) => (
                    <>
                      <Show when={groupIndex() > 0}>
                        <DropdownMenu.Separator />
                      </Show>
                      <For each={group.items}>
                        {(item) => (
                          <DropdownMenu.Item
                            as="button"
                            type="button"
                            class="right-dock-menu-item"
                            disabled={!item.enabled}
                            onSelect={() => {
                              if (!item.enabled) return
                              if (item.id === "browser") {
                                props.onNewBrowserTab(nextBlankBrowserTab().id)
                                return
                              }
                              props.onOpen(item.id)
                            }}
                          >
                            <Icon name={item.icon} size="compact" />
                            <span>{item.label}</span>
                          </DropdownMenu.Item>
                        )}
                      </For>
                    </>
                  )}
                </For>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>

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

      <div class="right-dock-body" id="rightDockBody">
        <Show when={props.open()}>
          <div class="right-dock-empty" data-active={String(props.tabs().length === 0)}>
            <div class="right-dock-empty__list" aria-label={t("right_dock.open_tools")}>
              <div class="right-dock-empty__head oc-section-heading">{t("right_dock.open_tools")}</div>
              <For each={RIGHT_DOCK_CATALOG}>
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
                      if (meta.id === "browser") props.onNewBrowserTab(nextBlankBrowserTab().id)
                      else props.onOpen(meta.id)
                      focusReturn = { origin }
                      scheduleReflow()
                    }}
                  >
                    <span class="right-dock-empty__icon" aria-hidden="true">
                      <Icon name={meta.icon} size="compact" />
                    </span>
                    <span class="right-dock-empty__label">{t(meta.labelKey)}</span>
                    <Icon class="right-dock-empty__chevron" name="chevron" size="compact" />
                  </Button>
                )}
              </For>
            </div>
          </div>
        </Show>
        {props.children}
      </div>
    </Tabs>
  )
}
