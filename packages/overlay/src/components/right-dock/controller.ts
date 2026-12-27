import { createSplitInteractions } from "./split-interactions"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../services/api-state"
import type { SaveBatchProgress } from "../../services/file-workbench"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { localeTag, t } from "../../utils/i18n"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { type IconName } from "../ui/Icon"
import { randomUUID } from "../../utils/random-id"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { restoreRightDockFocus } from "../../utils/right-dock-focus"
import type { RightDockPanel, RightDockTab } from "../../store/right-dock"
import {
  type RightDockPanelMeta,
  RIGHT_DOCK_CATALOG,
  TOOL_GROUP_ORDER,
  ALL_RIGHT_DOCK_PANELS,
  FIXED_RIGHT_DOCK_TABS,
  rightDockPanelMeta,
  type RightDockProps,
} from "./model"

export function createRightDockController(props: RightDockProps) {
  let stripEl!: HTMLDivElement
  let moreBtnEl!: HTMLButtonElement
  let bodyEl!: HTMLDivElement
  let lastFocusedPaneEl: HTMLElement | null = null
  let disposed = false
  let focusReturn: { origin: Element; tabID?: string } | undefined
  let overflowActivation: { origin: Element; tabID: string } | undefined
  let addMenuLaunch: { kind: "delegated" } | { kind: "dock-tab"; origin: Element } | undefined
  let pendingUserTabSelectID: string | null = null
  let altSplitSuppressTabID: string | null = null
  let altSplitSuppressTimer: ReturnType<typeof setTimeout> | undefined
  const [hidden, setHidden] = createSignal<Set<string>>(new Set())
  const split = createSplitInteractions(props, () => bodyEl, (tabID) => {
    if (disposed || !props.open() || props.active() !== tabID) return
    focusReturn = { origin: document.body, tabID }
    scheduleReflow()
  })
  const [contextMenuTarget, setContextMenuTarget] = createSignal<{ tabID: string; x: number; y: number } | null>(null)
  const [tabSwitcherQuery, setTabSwitcherQuery] = createSignal("")
  let tabSwitcherInputEl: HTMLInputElement | undefined

  const SAVE_RESULT_DISMISS_MS = 4000
  const [saving, setSaving] = createSignal(false)
  const [progress, setProgress] = createSignal<SaveBatchProgress>()
  let progressClearTimer: ReturnType<typeof setTimeout> | undefined
  function clearProgressTimer() {
    if (progressClearTimer !== undefined) {
      clearTimeout(progressClearTimer)
      progressClearTimer = undefined
    }
  }
  let bodyFocusCleanup: (() => void) | undefined
  onCleanup(() => {
    clearProgressTimer()
    bodyFocusCleanup?.()
    bodyFocusCleanup = undefined
  })
  createEffect(() => {
    captureApiAuthority()
    clearProgressTimer()
    setProgress(undefined)
    setSaving(false)
  })
  async function saveAll(trigger?: HTMLElement) {
    if (saving() || !props.onSaveAllDirty) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    const originEditor = lastFocusedPaneEl?.isConnected ? lastFocusedPaneEl : null
    clearProgressTimer()
    setSaving(true)
    let latest: SaveBatchProgress | undefined
    try {
      await props.onSaveAllDirty((state) => {
        latest = state
        if (owns()) setProgress(state)
      })
    } finally {
      if (owns()) {
        setSaving(false)
        if (latest && latest.failed === 0) {
          progressClearTimer = setTimeout(() => {
            progressClearTimer = undefined
            if (owns()) setProgress(undefined)
          }, SAVE_RESULT_DISMISS_MS)
        }
        requestAnimationFrame(() => {
          if (!owns()) return
          const active = document.activeElement
          if (
            active &&
            active !== document.body &&
            active !== trigger &&
            active.isConnected
          ) {
            return
          }
          const isUsable = (el: HTMLElement | null | undefined): el is HTMLElement =>
            Boolean(
              el?.isConnected &&
                el.getClientRects().length > 0 &&
                !el.closest('[hidden], [inert], [aria-hidden="true"]'),
            )
          if (isUsable(originEditor)) {
            originEditor.focus({ preventScroll: true })
            return
          }
          const fallbackEditor = bodyEl?.querySelector<HTMLElement>(
            '.center-workbench-view[data-active="true"] .cm-content[contenteditable="true"], .center-workbench-view[data-active="true"] textarea:not([disabled])',
          )
          if (isUsable(fallbackEditor)) {
            fallbackEditor.focus({ preventScroll: true })
            return
          }
          const dock = bodyEl?.closest<HTMLElement>(".right-dock")
          if (dock && trigger) restoreRightDockFocus(dock, trigger)
        })
      }
    }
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
    if (!strip?.isConnected || !strip.parentElement) return
    const tabEls = Array.from(strip.querySelectorAll<HTMLElement>('.right-dock-tab-shell[data-open="true"]'))
    const avail = strip.clientWidth
    if (avail === 0) return
    if (tabEls.length === 0) {
      commitHidden(new Set<string>())
      return
    }

    const stripStyle = getComputedStyle(strip)
    const gap = Number.parseFloat(stripStyle.columnGap) || 0
    const activeKey = props.active()
    const firstRegular = tabEls.find((el) => el.dataset.pinned !== "true" && el.dataset.tab !== activeKey) ?? tabEls[0]!
    const regularMinWidth = Number.parseFloat(getComputedStyle(firstRegular).minWidth) || 110
    const firstPinned = tabEls.find((el) => el.dataset.pinned === "true")
    const pinnedMinWidth = firstPinned
      ? Number.parseFloat(getComputedStyle(firstPinned).minWidth) || regularMinWidth
      : regularMinWidth
    const activeEl = activeKey ? tabEls.find((el) => el.dataset.tab === activeKey) : undefined
    const activeMinWidth = activeEl
      ? Math.max(regularMinWidth, Number.parseFloat(getComputedStyle(activeEl).minWidth) || 136)
      : Math.max(regularMinWidth, 136)
    const minWidthByTab = new Map<string, number>()
    for (const el of tabEls) {
      const id = el.dataset.tab
      if (!id) continue
      const computed = Number.parseFloat(getComputedStyle(el).minWidth)
      if (Number.isFinite(computed) && computed > 0) minWidthByTab.set(id, computed)
    }
    const widthForTab = (tabID: string | undefined, pinned: boolean) => {
      const base = tabID && tabID === activeKey ? activeMinWidth : pinned ? pinnedMinWidth : regularMinWidth
      const own = tabID ? minWidthByTab.get(tabID) : undefined
      return own !== undefined ? Math.max(base, own) : base
    }
    const header = strip.parentElement!
    const headerStyle = getComputedStyle(header)
    const dockGap = Number.parseFloat(headerStyle.columnGap) || 0
    const overflowControlWidth = (Number.parseFloat(getComputedStyle(moreBtn).width) || 36) + dockGap
    const moreShown = hidden().size > 0 || props.tabs().length >= 2
    const actionsEl = moreBtn?.closest<HTMLElement>(".right-dock-header-actions")
    const wrapped = Boolean(actionsEl && actionsEl.offsetTop > strip.offsetTop + 4)
    // Prevent 1-row <-> 2-row flex-wrap oscillation when the overflow count badge
    // itself is what pushed `.right-dock-header-actions` onto a second row:
    // if removing the badge would unwrap actions back onto row 1, measure capacity
    // against the single-row strip width instead of the transient wrapped full width.
    let effectiveAvail = avail
    if (wrapped && actionsEl && hidden().size > 0) {
      const headerInnerWidth =
        header.clientWidth -
        (Number.parseFloat(headerStyle.paddingLeft) || 0) -
        (Number.parseFloat(headerStyle.paddingRight) || 0)
      const actionsWidth = actionsEl.getBoundingClientRect().width
      const badgeEl = moreBtn?.querySelector<HTMLElement>(".right-dock-more__count")
      const badgeDelta = badgeEl ? badgeEl.getBoundingClientRect().width + 4 : 0
      const actionsWithoutBadge = Math.max(0, actionsWidth - badgeDelta)
      if (activeMinWidth + dockGap + actionsWithoutBadge <= headerInnerWidth) {
        effectiveAvail = Math.min(avail, Math.max(activeMinWidth, headerInnerWidth - actionsWithoutBadge - dockGap))
      }
    }
    const fullStripWidth =
      moreShown && props.tabs().length >= 2 ? effectiveAvail : effectiveAvail + (moreShown ? overflowControlWidth : 0)
    const allTabsMinimumWidth =
      tabEls.reduce((sum, el) => sum + widthForTab(el.dataset.tab, el.dataset.pinned === "true"), 0) +
      Math.max(0, tabEls.length - 1) * gap
    if (allTabsMinimumWidth <= fullStripWidth) {
      commitHidden(new Set<string>())
      return
    }

    const budget = effectiveAvail - (moreShown ? 0 : overflowControlWidth)
    const order = props.tabs()
    const lastKey = order[order.length - 1]?.id ?? null
    const visible = new Set<string>()
    let usedWidth = 0
    const tryAdd = (tab: RightDockTab | undefined, force = false): boolean => {
      if (!tab || visible.has(tab.id)) return false
      const tabWidth = widthForTab(tab.id, Boolean(tab.pinned))
      const addedWidth = visible.size === 0 ? tabWidth : gap + tabWidth
      if (!force && usedWidth + addedWidth > budget) return false
      visible.add(tab.id)
      usedWidth += addedWidth
      return true
    }

    const requiredKey = activeKey ?? lastKey
    if (requiredKey)
      tryAdd(
        order.find((tab) => tab.id === requiredKey),
        true,
      )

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
    if (!stripEl?.isConnected) return
    const dock = stripEl.closest<HTMLElement>("#rightDock")
    if (dock) restoreRightDockFocus(dock, request.origin)
  }
  const reflowScheduler = createAnimationFrameScheduler(reflowAndRestoreFocus)
  const scheduleReflow = reflowScheduler.schedule
  onCleanup(() => {
    disposed = true
    focusReturn = undefined
    overflowActivation = undefined
    addMenuLaunch = undefined
    pendingUserTabSelectID = null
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

  function markUserTabInteraction(tabID: string): void {
    pendingUserTabSelectID = tabID
    queueMicrotask(() => {
      if (pendingUserTabSelectID === tabID) pendingUserTabSelectID = null
    })
  }

  function handleTabKeyDown(event: KeyboardEvent, tabID: string): void {
    if (event.defaultPrevented || isImeKeyboardEvent(event)) return
    if (
      (event.key === "Enter" || event.key === " " || event.key === "Spacebar") &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      markUserTabInteraction(tabID)
      return
    }
    if (
      event.key !== "Delete" ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    void closeTab(tabID)
  }

  createEffect(() => {
    props.tabs()
    props.dirtyFileCount?.()
    const activeID = props.open() ? props.active() : null
    if (activeID && hidden().has(activeID)) {
      const next = new Set(hidden())
      next.delete(activeID)
      setHidden(next)
    }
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

  function triggerAltSplit(tabID: string): void {
    altSplitSuppressTabID = tabID
    if (altSplitSuppressTimer !== undefined) clearTimeout(altSplitSuppressTimer)
    altSplitSuppressTimer = setTimeout(() => {
      if (altSplitSuppressTabID === tabID) altSplitSuppressTabID = null
      altSplitSuppressTimer = undefined
    }, 250)
    if (split.splitTab()?.id === tabID) props.onCloseSplit?.()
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
    // Kobalte's TabsRoot effect auto-falls back to the first enabled tab whenever
    // a newly opened or reflowed dynamic <Tab> is transiently absent/disabled in
    // DomCollection. Only accept selection changes initiated by real user tab
    // interaction while the dock is open; programmatic tab selection flows
    // directly through props.active().
    if (!props.open() || pendingUserTabSelectID !== nextID) {
      return
    }
    pendingUserTabSelectID = null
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

  const SELF_FOCUSING_ADD_MENU_PANELS = new Set<RightDockPanel>(["explorer", "search", "terminal", "browser"])

  function clearAddMenuLaunch(): void {
    addMenuLaunch = undefined
  }

  function markDelegatedAddMenuLaunch(): void {
    addMenuLaunch = { kind: "delegated" }
  }

  function reopenClosedTabFromAddMenu(): void {
    const origin = document.activeElement ?? document.body
    props.onReopenClosedTab()
    const activeID = props.active()
    const activeTab = activeID ? props.tabs().find((tab) => tab.id === activeID) : undefined
    if (
      activeTab &&
      activeTab.panel !== "file" &&
      !SELF_FOCUSING_ADD_MENU_PANELS.has(activeTab.panel) &&
      origin
    ) {
      addMenuLaunch = { kind: "dock-tab", origin }
      return
    }
    addMenuLaunch = { kind: "delegated" }
  }

  function launchCatalogTool(meta: RightDockPanelMeta): void {
    const origin = document.activeElement ?? document.body
    addMenuLaunch =
      SELF_FOCUSING_ADD_MENU_PANELS.has(meta.id) || !origin
        ? { kind: "delegated" }
        : { kind: "dock-tab", origin }
    if (meta.id === "browser") {
      props.onNewBrowserTab(nextBlankBrowserTab().id)
    } else if (meta.id === "terminal") {
      props.onNewTerminalTab(nextBlankTerminalTab().id)
    } else {
      props.onOpen(meta.id)
    }
  }

  function onAddMenuCloseAutoFocus(event: Event): void {
    const launch = addMenuLaunch
    addMenuLaunch = undefined
    if (!launch) return
    event.preventDefault()
    if (launch.kind !== "dock-tab") return
    const request = { origin: launch.origin }
    focusReturn = request
    queueMicrotask(() => {
      if (focusReturn !== request) return
      reflowScheduler.cancel()
      reflowAndRestoreFocus()
    })
  }

  const toolGroups = createMemo(() =>
    TOOL_GROUP_ORDER.map((group) => ({
      id: group.id,
      labelKey: group.labelKey,
      items: RIGHT_DOCK_CATALOG.filter((meta) => meta.group === group.id),
    })),
  )

  const bindings = {
    get stripEl() {
      return stripEl
    },
    set stripEl(value: typeof stripEl) {
      stripEl = value
    },
    get moreBtnEl() {
      return moreBtnEl
    },
    set moreBtnEl(value: typeof moreBtnEl) {
      moreBtnEl = value
    },
    get bodyEl() {
      return bodyEl
    },
    set bodyEl(value: typeof bodyEl) {
      bodyFocusCleanup?.()
      bodyFocusCleanup = undefined
      bodyEl = value
      if (!value) return
      const onFocusIn = (event: FocusEvent) => {
        const target = event.target
        if (target instanceof HTMLElement && target.closest(".center-workbench-view")) {
          lastFocusedPaneEl = target
        }
      }
      value.addEventListener("focusin", onFocusIn)
      bodyFocusCleanup = () => value.removeEventListener("focusin", onFocusIn)
    },
    get focusReturn() {
      return focusReturn
    },
    set focusReturn(value: typeof focusReturn) {
      focusReturn = value
    },
    get overflowActivation() {
      return overflowActivation
    },
    set overflowActivation(value: typeof overflowActivation) {
      overflowActivation = value
    },
    get tabSwitcherInputEl() {
      return tabSwitcherInputEl
    },
    set tabSwitcherInputEl(value: typeof tabSwitcherInputEl) {
      tabSwitcherInputEl = value
    },
  }
  return {
    hidden,
    ...split,
    contextMenuTarget,
    setContextMenuTarget,
    tabSwitcherQuery,
    setTabSwitcherQuery,
    saving,
    progress,
    saveAll,
    handleStripWheel,
    contextMenuTab,
    openSet,
    scheduleReflow,
    closeTab,
    activateOverflowTab,
    onOverflowMenuCloseAutoFocus,
    handleTabKeyDown,
    markUserTabInteraction,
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
    clearAddMenuLaunch,
    markDelegatedAddMenuLaunch,
    reopenClosedTabFromAddMenu,
    launchCatalogTool,
    onAddMenuCloseAutoFocus,
    toolGroups,
    bindings,
  }
}
