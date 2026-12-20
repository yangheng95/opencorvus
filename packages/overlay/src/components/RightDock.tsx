import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api-state"
import { MIN_SPLIT_RATIO, MAX_SPLIT_RATIO } from "../store/right-dock"
import type { SaveBatchProgress } from "../services/file-workbench"
import { For, Show, createEffect, createMemo, createSignal, onCleanup, type Accessor, type JSX } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import { Icon, type IconName } from "./ui/Icon"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { SearchField } from "./ui/SearchField"
import { Tab, TabList, Tabs } from "./ui/Tabs"
import { Tooltip } from "./ui/Tooltip"
import { randomUUID } from "../utils/random-id"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { restoreRightDockFocus } from "../utils/right-dock-focus"
import type { RightDockPanel, RightDockTab } from "../store/right-dock"

export type { RightDockPanel, RightDockTab }

export type RightDockToolGroupID = "workspace" | "inspect" | "task"

export interface RightDockPanelMeta {
  id: RightDockPanel
  icon: IconName
  labelKey: string
  tabLabelKey: string
  descriptionKey?: string
  group?: RightDockToolGroupID
  shortcut?: string
  multiInstance?: boolean
}

export interface RightDockTabBadge {
  text?: string
  dot?: "accent" | "good" | "warn" | "bad" | "muted"
  title?: string
}

// Tools listed in the empty-page chooser and the "+" add menu, grouped semantically.
export const RIGHT_DOCK_CATALOG: readonly RightDockPanelMeta[] = [
  {
    id: "explorer",
    icon: "folder",
    labelKey: "explorer.title",
    tabLabelKey: "explorer.title",
    descriptionKey: "right_dock.tool.explorer_desc",
    group: "workspace",
    shortcut: "Ctrl+Shift+E",
  },
  {
    id: "search",
    icon: "search",
    labelKey: "right_dock.tool.search",
    tabLabelKey: "right_dock.tool.search",
    descriptionKey: "right_dock.tool.search_desc",
    group: "workspace",
    shortcut: "Ctrl+Shift+F",
  },
  {
    id: "terminal",
    icon: "terminal",
    labelKey: "right_dock.tool.terminal",
    tabLabelKey: "right_dock.tool.terminal",
    descriptionKey: "right_dock.tool.terminal_desc",
    group: "workspace",
    shortcut: "Ctrl+`",
    multiInstance: true,
  },
  {
    id: "problems",
    icon: "error-reason",
    labelKey: "problems.title",
    tabLabelKey: "problems.title",
    descriptionKey: "problems.description",
    group: "inspect",
  },
  {
    id: "diff",
    icon: "files",
    labelKey: "right_dock.tool.review",
    tabLabelKey: "right_dock.tool.review",
    descriptionKey: "right_dock.tool.review_desc",
    group: "inspect",
  },
  {
    id: "browser",
    icon: "web-search",
    labelKey: "right_dock.tool.browser",
    tabLabelKey: "right_dock.tab.new",
    descriptionKey: "right_dock.tool.browser_desc",
    group: "inspect",
    multiInstance: true,
  },
  {
    id: "deliveries",
    icon: "file-document",
    labelKey: "deliveries.title",
    tabLabelKey: "deliveries.title",
    descriptionKey: "right_dock.tool.deliveries_desc",
    group: "inspect",
  },
  {
    id: "screenshots",
    icon: "screenshots",
    labelKey: "screenshots.title",
    tabLabelKey: "screenshots.title",
    descriptionKey: "right_dock.tool.screenshots_desc",
    group: "inspect",
  },
  {
    id: "requirements",
    icon: "spec",
    labelKey: "right_dock.tool.requirements",
    tabLabelKey: "right_dock.tool.requirements",
    descriptionKey: "right_dock.tool.requirements_desc",
    group: "task",
  },
  {
    id: "goals",
    icon: "goals",
    labelKey: "task_scope.goals",
    tabLabelKey: "task_scope.goals",
    descriptionKey: "right_dock.tool.goals_desc",
    group: "task",
  },
]

const TOOL_GROUP_ORDER: readonly { id: RightDockToolGroupID; labelKey: string }[] = [
  { id: "workspace", labelKey: "right_dock.group.workspace" },
  { id: "inspect", labelKey: "right_dock.group.inspect" },
  { id: "task", labelKey: "right_dock.group.task" },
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

// Environment Information is a parent launcher for Right Dock workspace tools.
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
  [...RIGHT_DOCK_CATALOG, SUBAGENT_PANEL_META, SIDE_CHAT_PANEL_META, FILE_PANEL_META, ARTIFACT_PANEL_META].map(
    (meta) => [meta.id, meta],
  ),
) as Record<RightDockPanel, RightDockPanelMeta>

export function rightDockPanelMeta(id: RightDockPanel): RightDockPanelMeta {
  return META_BY_ID[id]
}

export interface RightDockProps {
  /** Open tool tabs, in tab order (pinned tabs always precede regular tabs). */
  tabs: Accessor<RightDockTab[]>
  /** Whether the Dock is visible. Open file drafts and terminals retain their mount while hidden. */
  open: Accessor<boolean>
  /** Whether the Dock is expanded into full-workspace focus mode. */
  expanded: Accessor<boolean>
  /** Currently active (visible) tab. */
  active: Accessor<string | null>
  /** Optional secondary split tab shown simultaneously inside the Right Dock body. */
  splitTabID?: Accessor<string | null>
  splitRatio?: Accessor<number>
  onSplitTab?: (tabID: string) => void
  onOpenInSplit?: (panel: RightDockPanel) => void
  onToggleSplit?: () => void
  onCloseSplit?: () => void
  onSwapSplit?: () => void
  onSplitRatioChange?: (ratio: number) => void
  dirtyFileCount?: Accessor<number>
  onSaveAllDirty?: typeof import("../services/file-workbench").saveAllDirtyFileTabs
  onSelect: (tabID: string) => void
  onOpen: (panel: RightDockPanel) => void
  onNewBrowserTab: (tabID: string) => void
  onNewTerminalTab: (tabID: string) => void
  onClose: (tabID: string) => Promise<boolean>
  onCloseOtherTabs: (tabID: string) => Promise<void>
  onCloseTabsToRight: (tabID: string) => Promise<void>
  onCloseAllTabs: () => Promise<void>
  savedClosableCount?: Accessor<number>
  onCloseSavedTabs?: () => Promise<void>
  onTogglePin: (tabID: string) => void
  onReorderTab: (sourceID: string, targetID: string, position: "before" | "after") => void
  canReopenClosedTab: Accessor<boolean>
  onReopenClosedTab: () => void
  onToggleExpanded: () => void
  onCloseDock: () => void
  canNavigateTextFile: Accessor<boolean>
  onKeyDown?: JSX.EventHandler<HTMLDivElement, KeyboardEvent>
  addMenuOpen: Accessor<boolean>
  onAddMenuOpenChange: (open: boolean) => void
  overflowMenuOpen: Accessor<boolean>
  onOverflowMenuOpenChange: (open: boolean) => void
  titleForTab?: (tab: RightDockTab) => string | undefined
  tooltipForTab?: (tab: RightDockTab) => string | undefined
  iconForTab?: (tab: RightDockTab) => IconName | undefined
  badgeForTab?: (tab: RightDockTab) => RightDockTabBadge | undefined
  canCopyTabPath?: (tab: RightDockTab) => boolean
  onCopyTabPath?: (tab: RightDockTab) => void
  canCopyRelativeTabPath?: (tab: RightDockTab) => boolean
  onCopyRelativeTabPath?: (tab: RightDockTab) => void
  canRevealTabInExplorer?: (tab: RightDockTab) => boolean
  onRevealTabInExplorer?: (tab: RightDockTab) => void
  canReferenceTabInChat?: (tab: RightDockTab) => boolean
  onReferenceTabInChat?: (tab: RightDockTab) => void
  canRenameTerminalTab?: (tab: RightDockTab) => boolean
  onRenameTerminalTab?: (tab: RightDockTab) => void
  canCopyBrowserUrl?: (tab: RightDockTab) => boolean
  onCopyBrowserUrl?: (tab: RightDockTab) => void
  onQuickOpenFile?: () => void
  /** Panel bodies. Open browser/terminal/file owners survive tool selection changes. */
  children: JSX.Element
}

export function RightDock(props: RightDockProps): JSX.Element {
  let stripEl!: HTMLDivElement
  let moreBtnEl!: HTMLButtonElement
  let bodyEl!: HTMLDivElement
  let disposed = false
  let focusReturn: { origin: Element; tabID?: string } | undefined
  let overflowActivation: { origin: Element; tabID: string } | undefined
  let altSplitSuppressTabID: string | null = null
  let altSplitSuppressTimer: ReturnType<typeof setTimeout> | undefined
  const [hidden, setHidden] = createSignal<Set<string>>(new Set())
  const [draggingTabID, setDraggingTabID] = createSignal<string | null>(null)
  const [dropIndicator, setDropIndicator] = createSignal<{ tabID: string; position: "before" | "after" } | null>(null)
  const [splitDropHover, setSplitDropHover] = createSignal(false)
  const [contextMenuTarget, setContextMenuTarget] = createSignal<{ tabID: string; x: number; y: number } | null>(null)
  const [splitDragging, setSplitDragging] = createSignal(false)
  const [tabSwitcherQuery, setTabSwitcherQuery] = createSignal("")
  let tabSwitcherInputEl: HTMLInputElement | undefined

  const canDropToSplit = createMemo(
    () => Boolean(draggingTabID() && props.onSplitTab && props.tabs().length >= 2),
  )

  const splitTab = createMemo(() => {
    const splitID = props.splitTabID?.()
    if (!splitID || splitID === props.active()) return null
    return props.tabs().find((item) => item.id === splitID) ?? null
  })

  const [saving, setSaving] = createSignal(false)
  const [progress, setProgress] = createSignal<SaveBatchProgress>()
  createEffect(() => {
    captureApiAuthority()
    setProgress(undefined)
    setSaving(false)
  })
  async function saveAll() {
    if (saving() || !props.onSaveAllDirty) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    setSaving(true)
    try {
      await props.onSaveAllDirty(state => {
        if (owns()) setProgress(state)
      })
    } finally {
      if (owns()) setSaving(false)
    }
  }

  // The container query is the single source for the grid and separator axis.
  const [sideBySide, setSideBySide] = createSignal(false)
  const observeSeparator = (element: HTMLDivElement) => {
    const measure = () => setSideBySide(getComputedStyle(element).getPropertyValue("--right-dock-split-axis").trim() === "x")
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    onCleanup(() => observer.disconnect())
  }

  let finishSplitDrag: (() => void) | undefined
  onCleanup(() => finishSplitDrag?.())

  function handleSplitResizerPointerDown(event: PointerEvent) {
    if (finishSplitDrag || event.button !== 0 || !bodyEl || !props.onSplitRatioChange) return
    event.preventDefault()
    const target = event.currentTarget as HTMLElement
    const { pointerId } = event
    target.setPointerCapture(pointerId)
    setSplitDragging(true)
    const updateFromPointer = (clientX: number, clientY: number) => {
      const rect = bodyEl.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const raw = sideBySide()
        ? (clientX - rect.left) / rect.width
        : (clientY - rect.top) / rect.height
      props.onSplitRatioChange?.(raw)
    }
    const controller = new AbortController()
    const options = { signal: controller.signal }
    const finish = () => {
      controller.abort()
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
      finishSplitDrag = undefined
      setSplitDragging(false)
    }
    finishSplitDrag = finish
    const endPointer = (event: PointerEvent) => {
      if (event.pointerId === pointerId) finish()
    }
    window.addEventListener("pointermove", (event) => {
      if (event.pointerId === pointerId) updateFromPointer(event.clientX, event.clientY)
    }, options)
    window.addEventListener("pointerup", endPointer, options)
    window.addEventListener("pointercancel", endPointer, options)
    target.addEventListener("lostpointercapture", endPointer, options)
    window.addEventListener("blur", finish, options)
  }

  function handleStripWheel(event: WheelEvent) {
    const list = props.tabs()
    if (list.length <= 1 || !props.open()) return
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
    if (Math.abs(delta) < 12) return
    event.preventDefault()
    const currentIndex = list.findIndex((item) => item.id === props.active())
    const step = delta > 0 ? 1 : -1
    const nextIndex = currentIndex < 0 ? 0 : (currentIndex + step + list.length) % list.length
    const next = list[nextIndex]
    if (next) props.onSelect(next.id)
  }
  const contextMenuTab = createMemo(() => {
    const target = contextMenuTarget()
    if (!target) return null
    return props.tabs().find((item) => item.id === target.tabID) ?? null
  })
  createEffect(() => {
    if (!props.open() || !contextMenuTab()) setContextMenuTarget(null)
  })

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
    const gap = Number.parseFloat(stripStyle.columnGap) || 0
    const firstRegular = tabEls.find((el) => el.dataset.pinned !== "true") ?? tabEls[0]!
    const regularMinWidth = Number.parseFloat(getComputedStyle(firstRegular).minWidth) || 110
    const firstPinned = tabEls.find((el) => el.dataset.pinned === "true")
    const pinnedMinWidth = firstPinned ? Number.parseFloat(getComputedStyle(firstPinned).minWidth) || regularMinWidth : regularMinWidth
    const widthForTab = (pinned: boolean) => (pinned ? pinnedMinWidth : regularMinWidth)
    const dockGap = Number.parseFloat(getComputedStyle(strip.parentElement!).columnGap) || 0
    const overflowControlWidth = (Number.parseFloat(getComputedStyle(moreBtn).width) || 36) + dockGap
    const moreShown = hidden().size > 0 || props.tabs().length >= 2
    const fullStripWidth = moreShown && props.tabs().length >= 2 ? avail : avail + (moreShown ? overflowControlWidth : 0)
    const allTabsMinimumWidth =
      tabEls.reduce((sum, el) => sum + widthForTab(el.dataset.pinned === "true"), 0) +
      Math.max(0, tabEls.length - 1) * gap
    if (allTabsMinimumWidth <= fullStripWidth) {
      commitHidden(new Set<string>())
      return
    }

    const budget = avail - (moreShown ? 0 : overflowControlWidth)
    const order = props.tabs()
    const activeKey = props.active()
    const lastKey = order[order.length - 1]?.id ?? null
    const visible = new Set<string>()
    let usedWidth = 0
    const tryAdd = (tab: RightDockTab | undefined, force = false): boolean => {
      if (!tab || visible.has(tab.id)) return false
      const tabWidth = widthForTab(Boolean(tab.pinned))
      const addedWidth = visible.size === 0 ? tabWidth : gap + tabWidth
      if (!force && usedWidth + addedWidth > budget) return false
      visible.add(tab.id)
      usedWidth += addedWidth
      return true
    }

    const requiredKey = activeKey ?? lastKey
    if (requiredKey) tryAdd(order.find((tab) => tab.id === requiredKey), true)

    // Pinned tabs get priority to stay visible before unpinned tabs.
    for (let i = 0; i < order.length; i++) {
      if (order[i]?.pinned) tryAdd(order[i])
    }

    for (let j = order.length - 1; j >= 0; j--) {
      tryAdd(order[j])
    }

    const nextHidden = new Set<string>()
    for (const el of tabEls) {
      const key = el.dataset.tab
      if (key && !visible.has(key)) nextHidden.add(key)
    }
    commitHidden(nextHidden)
  }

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
    altSplitSuppressTabID = null
    if (altSplitSuppressTimer !== undefined) {
      clearTimeout(altSplitSuppressTimer)
      altSplitSuppressTimer = undefined
    }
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
    if (event.key !== "Delete" || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    void closeTab(tabID)
  }

  createEffect(() => {
    props.tabs()
    props.active()
    props.expanded()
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
  const showTabSwitcherButton = () => hiddenTabs().length > 0 || props.tabs().length >= 2
  const filteredSwitcherTabs = createMemo(() => {
    const query = tabSwitcherQuery().trim().toLowerCase()
    const all = props.tabs()
    const ordered =
      hidden().size > 0
        ? [...all.filter((tab) => hidden().has(tab.id)), ...all.filter((tab) => !hidden().has(tab.id))]
        : all
    if (!query) return ordered
    return ordered.filter((tab) => {
      const text = [tabLabel(tab), props.tooltipForTab?.(tab) ?? ""].join(" ").toLowerCase()
      return text.includes(query)
    })
  })
  createEffect(() => {
    if (!showTabSwitcherButton() && props.overflowMenuOpen()) {
      props.onOverflowMenuOpenChange(false)
    }
    if (!props.overflowMenuOpen() && tabSwitcherQuery()) {
      setTabSwitcherQuery("")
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

  const terminalTabIdentitySignature = createMemo(() =>
    props
      .tabs()
      .filter((tab) => tab.panel === "terminal")
      .map((tab) => tab.id)
      .sort()
      .join("\u0000"),
  )
  const nextBlankTerminalTab = createMemo<RightDockTab>(() => {
    terminalTabIdentitySignature()
    return { id: `terminal:${randomUUID()}`, panel: "terminal" }
  })

  const tabCollection = () => {
    const open = props.tabs()
    const openIDs = new Set(open.map((tab) => tab.id))
    return [
      ...open.map((tab) => tab.id),
      ...ALL_RIGHT_DOCK_PANELS.filter((panel) => !openIDs.has(panel)),
      nextBlankBrowserTab().id,
      nextBlankTerminalTab().id,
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
    const nextTerminalTab = nextBlankTerminalTab()
    if (nextTerminalTab.id === tabID) return nextTerminalTab
    throw new Error(`Right Dock tab "${tabID}" has no open, fixed, or reserved identity`)
  }

  let knownCollectionIDs = new Set<string>()
  let pendingMountActiveID: string | null = null
  createEffect(() => {
    const currentIDs = new Set(tabCollection())
    const activeID = props.open() ? props.active() : null
    if (activeID && !knownCollectionIDs.has(activeID)) {
      pendingMountActiveID = activeID
      queueMicrotask(() => {
        if (pendingMountActiveID === activeID) pendingMountActiveID = null
      })
    }
    knownCollectionIDs = currentIDs
  })

  function triggerAltSplit(tabID: string): void {
    altSplitSuppressTabID = tabID
    if (altSplitSuppressTimer !== undefined) clearTimeout(altSplitSuppressTimer)
    altSplitSuppressTimer = setTimeout(() => {
      if (altSplitSuppressTabID === tabID) altSplitSuppressTabID = null
      altSplitSuppressTimer = undefined
    }, 250)
    if (splitTab()?.id === tabID) props.onCloseSplit?.()
    else props.onSplitTab?.(tabID)
  }

  function handleTabsValueChange(nextID: string): void {
    if (altSplitSuppressTabID === nextID) {
      altSplitSuppressTabID = null
      if (altSplitSuppressTimer !== undefined) {
        clearTimeout(altSplitSuppressTimer)
        altSplitSuppressTimer = undefined
      }
      return
    }
    // Kobalte's TabsRoot effect runs before a newly appended dynamic <Tab> registers
    // in DomCollection and emits a spurious fallback to the first tab; ignore that
    // mount-tick fallback so newly opened multi-instance tabs keep focus cleanly.
    if (pendingMountActiveID && nextID !== pendingMountActiveID && props.active() === pendingMountActiveID) {
      return
    }
    props.onSelect(nextID)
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
        labels.set(
          id,
          ids.length === 1
            ? title
            : t("right_dock.tab.duplicate_title", {
                index: (index + 1).toLocaleString(localeTag()),
                title,
              }),
        )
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

  function launchCatalogTool(meta: RightDockPanelMeta): void {
    if (meta.id === "browser") {
      props.onNewBrowserTab(nextBlankBrowserTab().id)
      return
    }
    if (meta.id === "terminal") {
      props.onNewTerminalTab(nextBlankTerminalTab().id)
      return
    }
    props.onOpen(meta.id)
  }

  const toolGroups = createMemo(() =>
    TOOL_GROUP_ORDER.map((group) => ({
      id: group.id,
      labelKey: group.labelKey,
      items: RIGHT_DOCK_CATALOG.filter((meta) => meta.group === group.id),
    })),
  )

  function handleTabDragStart(event: DragEvent, tabID: string): void {
    setDraggingTabID(tabID)
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move"
      event.dataTransfer.setData("text/plain", tabID)
    }
  }

  function handleTabDragOver(event: DragEvent, tabID: string): void {
    const sourceID = draggingTabID()
    if (!sourceID || sourceID === tabID) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const position: "before" | "after" = event.clientX < rect.left + rect.width / 2 ? "before" : "after"
    const current = dropIndicator()
    if (!current || current.tabID !== tabID || current.position !== position) {
      setDropIndicator({ tabID, position })
    }
  }

  function handleTabDrop(event: DragEvent, targetID: string): void {
    event.preventDefault()
    const sourceID = draggingTabID()
    const indicator = dropIndicator()
    setDraggingTabID(null)
    setDropIndicator(null)
    if (!sourceID || sourceID === targetID) return
    props.onReorderTab(sourceID, targetID, indicator?.tabID === targetID ? indicator.position : "before")
  }

  function clearTabDrag(): void {
    setDraggingTabID(null)
    setDropIndicator(null)
    setSplitDropHover(false)
  }

  function handleSplitDropZoneDrop(event: DragEvent): void {
    event.preventDefault()
    event.stopPropagation()
    const sourceID = draggingTabID() || event.dataTransfer?.getData("text/plain")?.trim() || null
    clearTabDrag()
    if (!sourceID || !props.onSplitTab) return
    const openList = props.tabs()
    if (openList.length < 2 || !openList.some((tab) => tab.id === sourceID)) return
    if (sourceID === props.active()) {
      if (splitTab()) {
        props.onSwapSplit?.()
        return
      }
      const fallbackPrimary = openList.find((tab) => tab.id !== sourceID)
      if (!fallbackPrimary) return
      props.onSelect(fallbackPrimary.id)
      props.onSplitTab(sourceID)
      return
    }
    props.onSplitTab(sourceID)
  }

  return (
    <Tabs class="right-dock-tabs-root" value={tabsValue()} onValueChange={handleTabsValueChange} onKeyDown={props.onKeyDown}>
      <div class="right-dock-tabs">
        <TabList
          class="right-dock-tab-strip"
          size="md"
          tone="neutral"
          layout="strip"
          aria-label={t("right_dock.open_tools")}
          ref={stripEl}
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
                overflowActivation = undefined
                props.onAddMenuOpenChange(false)
                setTabSwitcherQuery("")
                queueMicrotask(() => tabSwitcherInputEl?.focus({ preventScroll: true }))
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
              ref={moreBtnEl}
              title={
                hiddenTabs().length > 0
                  ? t("right_dock.more_count", { count: (hiddenTabs().length).toLocaleString(localeTag()) })
                  : t("right_dock.tab_switcher.title", { count: (props.tabs().length).toLocaleString(localeTag()) })
              }
              aria-label={
                hiddenTabs().length > 0
                  ? t("right_dock.more_count", { count: (hiddenTabs().length).toLocaleString(localeTag()) })
                  : t("right_dock.tab_switcher.title", { count: (props.tabs().length).toLocaleString(localeTag()) })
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
                      tabSwitcherInputEl = element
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
                  {t("right_dock.tab_switcher.title", { count: (filteredSwitcherTabs().length).toLocaleString(localeTag()) })}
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
                          {t("right_dock.tab.close_saved_count", { count: (props.savedClosableCount?.() ?? 0).toLocaleString(localeTag()) })}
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
            title={t("file_editor.save_all_hint", { count: (props.dirtyFileCount?.() ?? 0).toLocaleString(localeTag()) })}
            disabled={saving()}
            onClick={() => void saveAll()}
          >
            <Icon name="check" size="compact" />
            <span>{t("file_editor.save_all", { count: (props.dirtyFileCount?.() ?? 0).toLocaleString(localeTag()) })}</span>
          </Button>
        </Show>

        <Show when={progress()}>
          {(value) => <span role="status" class="right-dock-save-all">
            {t(saving() ? "file_editor.batch_progress" : "file_editor.batch_result", {
              done: (value().saved + value().failed).toLocaleString(localeTag()),
              total: value().total.toLocaleString(localeTag()),
              saved: value().saved.toLocaleString(localeTag()),
              failed: value().failed.toLocaleString(localeTag()),
            })}
          </span>}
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
        ref={bodyEl}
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
                              focusReturn = { origin }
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
