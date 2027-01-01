import { createSplitInteractions } from "./split-interactions"
import { captureApiAuthority } from "../../services/api-state"
import { activeProjectDirectory } from "../../services/project-directory"
import type { SaveBatchProgress } from "../../services/file-workbench"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { randomUUID } from "../../utils/random-id"
import { restoreRightDockFocus } from "../../utils/right-dock-focus"
import type { RightDockPanel, RightDockTab } from "../../store/right-dock"
import {
  type RightDockPanelMeta,
  RIGHT_DOCK_CATALOG,
  TOOL_GROUP_ORDER,
  ALL_RIGHT_DOCK_PANELS,
  FIXED_RIGHT_DOCK_TABS,
  type RightDockProps,
} from "./model"

import { createTabOverflow } from "./tab-overflow"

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
  const [contextMenuTarget, setContextMenuTarget] = createSignal<{ tabID: string; x: number; y: number } | null>(null)
  const [tabSwitcherQuery, setTabSwitcherQuery] = createSignal("")
  let tabSwitcherInputEl: HTMLInputElement | undefined
  const {
    hidden, closeTab, activateOverflowTab, onOverflowMenuCloseAutoFocus, scheduleReflow,
    hiddenTabs, showTabSwitcherButton, filteredSwitcherTabs, tabIcon, tabLabel,
    reflowScheduler, reflowAndRestoreFocus,
  } = createTabOverflow(props, {
    get stripEl() { return stripEl },
    get moreBtnEl() { return moreBtnEl },
    get disposed() { return disposed },
    get focusReturn() { return focusReturn },
    set focusReturn(value) { focusReturn = value },
    get overflowActivation() { return overflowActivation },
    set overflowActivation(value) { overflowActivation = value },
    tabSwitcherQuery, setTabSwitcherQuery,
  })
  const split = createSplitInteractions(props, () => bodyEl, (tabID) => {
    if (disposed || !props.open() || props.active() !== tabID) return
    focusReturn = { origin: document.body, tabID }
    scheduleReflow()
  })

  const SAVE_RESULT_DISMISS_MS = 4000
  const directory = createMemo(activeProjectDirectory)
  const saveScope = createMemo(() => ({ directory: directory(), authority: captureApiAuthority() }))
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
    saveScope()
    clearProgressTimer()
    setProgress(undefined)
    setSaving(false)
  })
  createEffect(() => {
    if (!saving() && progress()?.failed && props.dirtyFileCount?.() === 0) setProgress(undefined)
  })
  async function saveAll(trigger?: HTMLElement) {
    if (saving() || !props.onSaveAllDirty) return
    const scope = saveScope()
    const owns = () => !disposed && saveScope() === scope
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
  })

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
