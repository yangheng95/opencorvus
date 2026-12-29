import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { localeTag, t } from "../../utils/i18n"
import { type IconName } from "../ui/Icon"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { restoreRightDockFocus } from "../../utils/right-dock-focus"
import type { RightDockTab } from "../../store/right-dock"
import { rightDockPanelMeta, type RightDockProps } from "./model"

export function createTabOverflow(props: RightDockProps, bindings: {
  readonly stripEl: HTMLDivElement
  readonly moreBtnEl: HTMLButtonElement
  readonly disposed: boolean
  focusReturn?: { origin: Element; tabID?: string }
  overflowActivation?: { origin: Element; tabID: string }
  tabSwitcherQuery: () => string
  setTabSwitcherQuery: (value: string) => void
}) {
  const [hidden, setHidden] = createSignal<Set<string>>(new Set())
  function reflow(): void {
    const strip = bindings.stripEl
    const moreBtn = bindings.moreBtnEl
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
    // `.right-dock-tab-strip` sets `min-width: var(--right-dock-active-width)`, so
    // its computed `minWidth` resolves the scaled active tab token even before
    // Kobalte commits `[data-selected]` on the newly activated tab shell.
    const tokenActiveMinWidth = Number.parseFloat(stripStyle.minWidth) || 136
    const activeMinWidth = activeEl
      ? Math.max(regularMinWidth, tokenActiveMinWidth, Number.parseFloat(getComputedStyle(activeEl).minWidth) || 0)
      : Math.max(regularMinWidth, tokenActiveMinWidth)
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
    const stripClipped = hidden().size === 0 && strip.scrollWidth > strip.clientWidth + 1
    if (!stripClipped && allTabsMinimumWidth <= fullStripWidth) {
      commitHidden(new Set<string>())
      return
    }

    const budget = Math.floor(effectiveAvail) - (moreShown ? 0 : Math.ceil(overflowControlWidth))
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
    const request = bindings.focusReturn
    bindings.focusReturn = undefined
    if (!request || bindings.disposed || !props.open()) return
    if (request.tabID !== undefined && (props.active() !== request.tabID || props.overflowMenuOpen())) return
    if (!bindings.stripEl?.isConnected) return
    const dock = bindings.stripEl.closest<HTMLElement>("#rightDock")
    if (dock) restoreRightDockFocus(dock, request.origin)
  }
  const reflowScheduler = createAnimationFrameScheduler(reflowAndRestoreFocus)
  const scheduleReflow = reflowScheduler.schedule
  async function closeTab(tabID: string): Promise<void> {
    const origin = document.activeElement
    const closed = await props.onClose(tabID)
    if (!closed || bindings.disposed || !props.open() || props.tabs().some((tab) => tab.id === tabID) || !origin) return
    bindings.focusReturn = { origin }
    scheduleReflow()
  }

  function activateOverflowTab(tabID: string): void {
    const origin = bindings.moreBtnEl.ownerDocument.activeElement
    props.onSelect(tabID)
    const activation = origin && props.open() && props.active() === tabID ? { origin, tabID } : undefined
    bindings.overflowActivation = activation
    props.onOverflowMenuOpenChange(false)
    if (!activation) return

    bindings.focusReturn = activation
    queueMicrotask(() => {
      if (bindings.focusReturn !== activation) return
      reflowScheduler.cancel()
      reflowAndRestoreFocus()
    })
  }

  function onOverflowMenuCloseAutoFocus(event: Event): void {
    const activation = bindings.overflowActivation
    bindings.overflowActivation = undefined
    if (!activation || !props.open() || props.active() !== activation.tabID) return
    event.preventDefault()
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

  createEffect(() => {
    const currentTabs = props.tabs()
    for (const tab of currentTabs) {
      props.badgeForTab?.(tab)
    }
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

  if (typeof MutationObserver !== "undefined") {
    const mo = new MutationObserver(() => scheduleReflow())
    createEffect(() => {
      if (bindings.stripEl) {
        mo.observe(bindings.stripEl, {
          subtree: true,
          attributes: true,
          attributeFilter: ["data-selected", "data-has-text"],
        })
      }
    })
    onCleanup(() => mo.disconnect())
  }

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => scheduleReflow())
    createEffect(() => {
      if (bindings.stripEl) ro.observe(bindings.stripEl)
    })
    onCleanup(() => ro.disconnect())
  }

  const hiddenTabs = () => props.tabs().filter((tab) => hidden().has(tab.id))
  const showTabSwitcherButton = () => hiddenTabs().length > 0 || props.tabs().length >= 2
  const filteredSwitcherTabs = createMemo(() => {
    const query = bindings.tabSwitcherQuery().trim().toLowerCase()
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
    if (!props.overflowMenuOpen() && bindings.tabSwitcherQuery()) {
      bindings.setTabSwitcherQuery("")
    }
  })
  onCleanup(reflowScheduler.cancel)
  return {
    hidden, closeTab, activateOverflowTab, onOverflowMenuCloseAutoFocus, scheduleReflow,
    hiddenTabs, showTabSwitcherButton, filteredSwitcherTabs, tabIcon, tabLabel,
    reflowScheduler, reflowAndRestoreFocus,
  }
}
