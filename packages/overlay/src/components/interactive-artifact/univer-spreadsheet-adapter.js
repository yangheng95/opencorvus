import {
  BooleanNumber,
  CellValueType,
  HorizontalAlign,
  IUndoRedoService,
  LifecycleService,
  LifecycleStages,
  LocaleType,
  ThemeService,
  mergeLocales,
} from "@univerjs/core"
import { IContextMenuService, UniverSheetsCorePreset } from "@univerjs/preset-sheets-core"
import enUS from "@univerjs/preset-sheets-core/locales/en-US"
import zhCN from "@univerjs/preset-sheets-core/locales/zh-CN"
import "@univerjs/preset-sheets-core/lib/index.css"
import { createUniver } from "@univerjs/presets"
import { artifactSpreadsheetExports } from "../../services/artifact-spreadsheet-export"
import {
  computeSpreadsheetInitialColumnData,
  parseSpreadsheetCellAddress,
} from "../../services/artifact-spreadsheet-layout"

function cellValueType(value) {
  if (typeof value === "number") return CellValueType.NUMBER
  if (typeof value === "boolean") return CellValueType.BOOLEAN
  if (typeof value === "string") return CellValueType.STRING
  return undefined
}

function cellStyle(cell) {
  if (!cell.style && !cell.numberFormat) return undefined
  return {
    bl: cell.style?.bold ? BooleanNumber.TRUE : undefined,
    it: cell.style?.italic ? BooleanNumber.TRUE : undefined,
    cl: cell.style?.color ? { rgb: cell.style.color } : undefined,
    bg: cell.style?.background ? { rgb: cell.style.background } : undefined,
    ht:
      cell.style?.align === "left"
        ? HorizontalAlign.LEFT
        : cell.style?.align === "center"
          ? HorizontalAlign.CENTER
          : cell.style?.align === "right"
            ? HorizontalAlign.RIGHT
            : undefined,
    n: cell.numberFormat ? { pattern: cell.numberFormat } : undefined,
  }
}

function workbookSnapshot(payload, locale) {
  return {
    id: `interactive-artifact-${payload.title}`,
    name: payload.title,
    appVersion: "1.0.0",
    locale,
    styles: {},
    sheetOrder: payload.sheets.map((sheet) => sheet.id),
    sheets: Object.fromEntries(
      payload.sheets.map((sheet) => {
        const cellData = {}
        for (const cell of sheet.cells) {
          const { row, column } = parseSpreadsheetCellAddress(cell.address)
          const value = cell.formula ? cell.computed : cell.value
          cellData[row] ??= {}
          cellData[row][column] = {
            v: value ?? null,
            t: cellValueType(value),
            f: cell.formula,
            s: cellStyle(cell),
          }
        }
        return [
          sheet.id,
          {
            id: sheet.id,
            name: sheet.name,
            rowCount: sheet.rowCount,
            columnCount: sheet.columnCount,
            columnData: computeSpreadsheetInitialColumnData(sheet),
            cellData,
            freeze: {
              xSplit: sheet.frozenColumns,
              ySplit: sheet.frozenRows,
              startRow: sheet.frozenRows,
              startColumn: sheet.frozenColumns,
            },
          },
        ]
      }),
    ),
  }
}

function spreadsheetLocale(language) {
  return language === "zh-CN" ? LocaleType.ZH_CN : LocaleType.EN_US
}

const activeSpreadsheetHosts = new Set()

function isUniverInternalEditorElement(element) {
  return (
    element.id?.includes("__INTERNAL_EDITOR__") ||
    Boolean(element.closest("[data-u-comp='editor']"))
  )
}

export function mountUniverSpreadsheet(host, payload, language, darkMode, snapshot, initialSheetId, closeLabel = "Close") {
  const locale = spreadsheetLocale(language)
  const data = snapshot === undefined ? workbookSnapshot(payload, locale) : JSON.parse(snapshot)
  const doc = host.ownerDocument
  let currentCloseLabel = closeLabel
  let retired = false
  let initializing = true
  let userActivated = false
  let univer
  let contextMenuService
  const initialFocus = doc.activeElement
  let lastOutsideFocus =
    initialFocus instanceof HTMLElement &&
    initialFocus !== doc.body &&
    !host.contains(initialFocus) &&
    !isUniverInternalEditorElement(initialFocus)
      ? initialFocus
      : null
  let keyboardNavPending = false
  let keyboardNavFrame = 0
  let portalFocusActive = false
  let lastHostTrigger = null
  let pendingPortalRestoreTarget = null
  let portalRestoreObserver = null
  const cancelPendingPortalRestore = () => {
    pendingPortalRestoreTarget = null
    portalRestoreObserver?.disconnect()
    portalRestoreObserver = null
  }
  const isUniverPortalElement = (element) => {
    if (!(element instanceof HTMLElement) || host.contains(element)) return false
    const portal = element.closest(
      "[data-u-comp], [class*='univer-'], [data-radix-popper-content-wrapper], [role='menu'], [role='listbox']",
    )
    // Univer also puts its theme class on <html>. Only popup descendants
    // of the body can belong to the editor's external focus scope.
    return portal !== null && portal !== doc.body && doc.body.contains(portal)
  }
  const flushPendingPortalRestore = () => {
    if (retired || !pendingPortalRestoreTarget) return
    const current = doc.activeElement
    if (current && current !== doc.body && current !== doc.documentElement && current.isConnected) {
      if (!isUniverPortalElement(current)) cancelPendingPortalRestore()
      return
    }
    const target = pendingPortalRestoreTarget
    cancelPendingPortalRestore()
    userActivated = true
    activeSpreadsheetHosts.add(host)
    if (target.isConnected) target.focus({ preventScroll: true })
  }
  const armPortalCloseRestore = (restoreTarget) => {
    cancelPendingPortalRestore()
    pendingPortalRestoreTarget = restoreTarget
    portalRestoreObserver = new MutationObserver(() => flushPendingPortalRestore())
    portalRestoreObserver.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state", "style", "class"],
    })
    queueMicrotask(flushPendingPortalRestore)
    window.requestAnimationFrame(() => {
      flushPendingPortalRestore()
      window.requestAnimationFrame(flushPendingPortalRestore)
    })
  }
  const isExternalElement = (element) =>
    element instanceof HTMLElement &&
    element !== doc.body &&
    element !== doc.documentElement &&
    !host.contains(element) &&
    !isUniverInternalEditorElement(element)
  let onEditingFocusLost
  const deactivate = () => {
    const wasActive = userActivated
    cancelPendingPortalRestore()
    userActivated = false
    portalFocusActive = false
    activeSpreadsheetHosts.delete(host)
    if (wasActive) onEditingFocusLost?.()
  }
  const trackOutsideFocus = (event) => {
    const target = event.target
    if (retired || !(target instanceof HTMLElement)) return
    if (host.contains(target)) {
      portalFocusActive = false
      if (target !== host && !isUniverInternalEditor(target)) {
        lastHostTrigger = target
      }
      return
    }
    if ((userActivated || activeSpreadsheetHosts.has(host)) && isUniverPortalElement(target)) {
      portalFocusActive = true
      return
    }
    if (!isExternalElement(target)) return
    deactivate()
    lastOutsideFocus = target
  }
  const handleOutsidePointerDown = (event) => {
    const target = event.target
    if (retired || !(target instanceof HTMLElement)) return
    if (host.contains(target) || isUniverInternalEditor(target)) return
    // Keep Univer popups/dropdowns attached to document.body interactive while editing.
    if (isUniverPortalElement(target)) return
    deactivate()
  }
  const trackKeyboardNavigation = (event) => {
    if (retired || event.key !== "Tab") return
    keyboardNavPending = true
    if (keyboardNavFrame) window.cancelAnimationFrame(keyboardNavFrame)
    keyboardNavFrame = window.requestAnimationFrame(() => {
      keyboardNavFrame = 0
      keyboardNavPending = false
    })
  }
  const restoreOutsideFocus = (candidate) => {
    const target =
      candidate instanceof HTMLElement &&
      candidate.isConnected &&
      candidate !== doc.body &&
      !host.contains(candidate) &&
      !isUniverInternalEditorElement(candidate)
        ? candidate
        : lastOutsideFocus && lastOutsideFocus.isConnected && !host.contains(lastOutsideFocus)
          ? lastOutsideFocus
          : initialFocus
    const active = doc.activeElement
    if (
      target instanceof HTMLElement &&
      target.isConnected &&
      target !== doc.body &&
      !host.contains(target) &&
      !isUniverInternalEditorElement(target) &&
      (active === doc.body ||
        (active instanceof HTMLElement && (host.contains(active) || isUniverInternalEditorElement(active))))
    ) {
      target.focus({ preventScroll: true })
    }
  }
  let accessoryObserver
  let savedAncestorScroll = null
  let scrollRestoreFrame = 0
  const captureAncestorScroll = () => {
    const entries = []
    let current = host.parentElement
    while (current) {
      if (
        current.scrollTop !== 0 ||
        current.scrollLeft !== 0 ||
        current.scrollHeight > current.clientHeight ||
        current.scrollWidth > current.clientWidth
      ) {
        entries.push({ element: current, scrollTop: current.scrollTop, scrollLeft: current.scrollLeft })
      }
      current = current.parentElement
    }
    return entries
  }
  const restoreAncestorScroll = (entries) => {
    if (!entries?.length) return
    for (const entry of entries) {
      if (!entry.element.isConnected) continue
      if (entry.element.scrollTop !== entry.scrollTop) entry.element.scrollTop = entry.scrollTop
      if (entry.element.scrollLeft !== entry.scrollLeft) entry.element.scrollLeft = entry.scrollLeft
    }
  }
  const clearSavedScroll = () => {
    savedAncestorScroll = null
    if (scrollRestoreFrame) {
      window.cancelAnimationFrame(scrollRestoreFrame)
      scrollRestoreFrame = 0
    }
  }
  const snapshotAncestorScroll = () => {
    if (retired) return
    savedAncestorScroll = captureAncestorScroll()
  }
  const scheduleAncestorScrollRestore = (snapshot) => {
    if (retired || !snapshot?.length) return
    restoreAncestorScroll(snapshot)
    if (scrollRestoreFrame) window.cancelAnimationFrame(scrollRestoreFrame)
    scrollRestoreFrame = window.requestAnimationFrame(() => {
      scrollRestoreFrame = 0
      if (retired || savedAncestorScroll !== snapshot) return
      restoreAncestorScroll(snapshot)
      savedAncestorScroll = null
    })
  }
  const preserveAncestorScrollOnInternalFocus = (event) => {
    const target = event.target
    if (retired || !(target instanceof HTMLElement) || target === host) return
    if (!isUniverInternalEditor(target)) return
    const snapshot = savedAncestorScroll
    if (!snapshot?.length) return
    scheduleAncestorScrollRestore(snapshot)
  }
  const preserveAncestorScrollOnEditorInput = (event) => {
    const target = event.target
    if (retired || !(target instanceof HTMLElement) || target === host) return
    if (!isUniverInternalEditor(target)) return
    const snapshot = savedAncestorScroll
    if (!snapshot?.length) return
    scheduleAncestorScrollRestore(snapshot)
  }
  const syncAccessorySurfaces = () => {
    if (retired) return
    for (const sidebar of host.querySelectorAll("[data-u-comp='sidebar']")) {
      if (!(sidebar instanceof HTMLElement)) continue
      const closed = sidebar.getAttribute("aria-expanded") !== "true"
      if (closed) {
        if (!sidebar.inert) sidebar.inert = true
        if (sidebar.getAttribute("aria-hidden") !== "true") sidebar.setAttribute("aria-hidden", "true")
        const active = host.ownerDocument.activeElement
        if (active instanceof HTMLElement && sidebar.contains(active)) {
          active.blur()
          if (!userActivated) restoreOutsideFocus(null)
        }
      } else {
        if (sidebar.inert) sidebar.inert = false
        if (sidebar.getAttribute("aria-hidden") === "true") sidebar.removeAttribute("aria-hidden")
      }
    }
    for (const node of host.querySelectorAll(".univer-hidden, [data-oc-hidden-accessory='true']")) {
      if (!(node instanceof HTMLElement)) continue
      if (node.matches("[data-u-comp='sidebar']")) continue
      const hidden = node.classList.contains("univer-hidden")
      for (const button of node.querySelectorAll("button")) {
        if (
          button.dataset.ocProgressClose === "true" ||
          (!button.getAttribute("aria-label")?.trim() && !button.textContent?.trim())
        ) {
          button.dataset.ocProgressClose = "true"
          if (button.getAttribute("aria-label") !== currentCloseLabel) {
            button.setAttribute("aria-label", currentCloseLabel)
          }
        }
      }
      if (hidden) {
        if (node.dataset.ocHiddenAccessory !== "true") node.dataset.ocHiddenAccessory = "true"
        if (!node.inert) node.inert = true
        if (node.getAttribute("aria-hidden") !== "true") node.setAttribute("aria-hidden", "true")
        const active = host.ownerDocument.activeElement
        if (active instanceof HTMLElement && node.contains(active)) {
          active.blur()
          if (!userActivated) restoreOutsideFocus(null)
        }
      } else {
        if (node.dataset.ocHiddenAccessory === "true") delete node.dataset.ocHiddenAccessory
        if (node.inert) node.inert = false
        if (node.getAttribute("aria-hidden") === "true") node.removeAttribute("aria-hidden")
      }
    }
    for (const button of host.querySelectorAll("button[data-oc-progress-close='true']")) {
      if (button.getAttribute("aria-label") !== currentCloseLabel) {
        button.setAttribute("aria-label", currentCloseLabel)
      }
    }
  }
  const isUniverInternalEditor = (element) =>
    (host.contains(element) && element.isContentEditable) || isUniverInternalEditorElement(element)
  // Another sheet may use an identical internal editor ID. Track active spreadsheet hosts globally
  // because Univer may portal its hidden internal editor directly onto document.body before layout mounts.
  const activate = (event) => {
    userActivated = true
    activeSpreadsheetHosts.add(host)
    if (event?.target instanceof HTMLElement && host.contains(event.target)) {
      const trigger = event.target.closest("button, [role='button'], input, [tabindex]")
      if (trigger instanceof HTMLElement && trigger !== host && host.contains(trigger) && !isUniverInternalEditor(trigger)) {
        lastHostTrigger = trigger
      }
    }
    snapshotAncestorScroll()
  }
  const handleKeydownActivate = (event) => {
    userActivated = true
    activeSpreadsheetHosts.add(host)
    if (!savedAncestorScroll?.length) snapshotAncestorScroll()
    const target = event.target
    if (
      event.key !== "Escape" &&
      target instanceof HTMLElement &&
      target !== host &&
      isUniverInternalEditor(target) &&
      savedAncestorScroll?.length
    ) {
      const snapshot = savedAncestorScroll
      queueMicrotask(() => {
        if (!retired && savedAncestorScroll === snapshot) scheduleAncestorScrollRestore(snapshot)
      })
    }
  }
  const guardPassiveFocus = (event) => {
    const target = event.target
    if (retired || !(target instanceof HTMLElement) || target === host) return
    const insideHost = host.contains(target)
    const internalEditor = isUniverInternalEditor(target)
    if (!insideHost && !internalEditor) return
    if (insideHost && userActivated) {
      if (internalEditor) preserveAncestorScrollOnInternalFocus(event)
      return
    }
    if (!insideHost && activeSpreadsheetHosts.size > 0) return
    if (insideHost && keyboardNavPending) {
      userActivated = true
      activeSpreadsheetHosts.add(host)
      return
    }
    const passiveSnapshot = savedAncestorScroll ?? captureAncestorScroll()
    const previous =
      event.relatedTarget instanceof HTMLElement &&
      event.relatedTarget.isConnected &&
      event.relatedTarget !== doc.body &&
      !host.contains(event.relatedTarget) &&
      !isUniverInternalEditor(event.relatedTarget)
        ? event.relatedTarget
        : null
    target.blur()
    restoreOutsideFocus(previous)
    const recheck = () => {
      if (retired || userActivated || activeSpreadsheetHosts.size > 0) return
      const active = doc.activeElement
      if (
        active === doc.body ||
        (active instanceof HTMLElement && (host.contains(active) || isUniverInternalEditor(active)))
      ) {
        if (active instanceof HTMLElement && active !== doc.body) active.blur()
        restoreOutsideFocus(previous)
      }
    }
    queueMicrotask(recheck)
    window.requestAnimationFrame(recheck)
    restoreAncestorScroll(passiveSnapshot)
  }
  const releaseFocusScope = (event) => {
    const next = event.relatedTarget
    // Transient null/body focusout happens during internal Univer focus transfers
    // (e.g. cell editor -> formula bar -> canvas) and portaled sheet menus.
    // Only deactivate when focus explicitly moves to a real non-Univer external element.
    if (!isExternalElement(next) || isUniverPortalElement(next)) return
    deactivate()
  }
  const dismissTransientMenus = () => {
    try {
      if (contextMenuService?.visible) contextMenuService.hideContextMenu()
    } catch {
      // Best-effort context menu cleanup during teardown or Escape.
    }
  }
  const handleEscape = (event) => {
    if (event.key !== "Escape") return
    if (contextMenuService?.visible) {
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      dismissTransientMenus()
      portalFocusActive = false
      userActivated = true
      activeSpreadsheetHosts.add(host)
      const restoreTarget =
        lastHostTrigger instanceof HTMLElement && lastHostTrigger.isConnected && host.contains(lastHostTrigger)
          ? lastHostTrigger
          : host
      if (restoreTarget.isConnected) restoreTarget.focus({ preventScroll: true })
      return
    }
    const active = doc.activeElement
    const hasPortalOrDismissedFocus =
      portalFocusActive ||
      (active instanceof HTMLElement &&
        isUniverPortalElement(active) &&
        (userActivated || activeSpreadsheetHosts.has(host))) ||
      ((userActivated || activeSpreadsheetHosts.has(host)) &&
        (!active || active === doc.body || active === doc.documentElement) &&
        lastHostTrigger instanceof HTMLElement &&
        lastHostTrigger.isConnected)
    if (hasPortalOrDismissedFocus) {
      portalFocusActive = false
      const restoreTarget =
        lastHostTrigger instanceof HTMLElement && lastHostTrigger.isConnected && host.contains(lastHostTrigger)
          ? lastHostTrigger
          : host
      armPortalCloseRestore(restoreTarget)
      return
    }
    if (
      active instanceof HTMLElement &&
      ((host.contains(active) && active !== host) || (userActivated && isUniverInternalEditor(active)))
    ) {
      userActivated = false
      activeSpreadsheetHosts.delete(host)
      active.blur()
      host.focus({ preventScroll: true })
    }
  }
  const handlePortalFocusOut = (event) => {
    if (retired || !pendingPortalRestoreTarget) return
    if (!event.relatedTarget || event.relatedTarget === doc.body || event.relatedTarget === doc.documentElement) {
      queueMicrotask(flushPendingPortalRestore)
    }
  }
  let hostResizeObserver
  let stripResizeObserver
  let observedStrip
  let revealFrameA = 0
  let revealFrameB = 0
  let lastObservedHostWidth = -1
  let lastObservedStripWidth = -1
  const findSheetTabStrip = () => host.querySelector('footer [data-u-comp="slide-tab-bar"]')
  const findSheetArrowButtons = () => {
    const arrowGroup = host.querySelector("footer > section > div:first-child > div:nth-child(3)")
    if (!(arrowGroup instanceof HTMLElement)) return null
    const buttons = Array.from(arrowGroup.querySelectorAll("button"))
    if (buttons.length < 2) return null
    return { arrowGroup, left: buttons[0], right: buttons[1] }
  }
  const syncSheetArrowState = () => {
    if (retired || !host.isConnected) return
    const strip = findSheetTabStrip()
    const arrows = findSheetArrowButtons()
    if (!(strip instanceof HTMLElement) || !arrows) return
    const maxScroll = Math.max(0, strip.scrollWidth - strip.clientWidth)
    const atStart = maxScroll <= 1 || strip.scrollLeft <= 1
    const atEnd = maxScroll <= 1 || strip.scrollLeft >= maxScroll - 1
    arrows.left.disabled = atStart
    arrows.right.disabled = atEnd
    arrows.left.setAttribute("aria-disabled", atStart ? "true" : "false")
    arrows.right.setAttribute("aria-disabled", atEnd ? "true" : "false")
  }
  const revealActiveSheetTab = () => {
    if (retired || !host.isConnected) return
    const strip = findSheetTabStrip()
    if (!(strip instanceof HTMLElement)) return
    const activeTab = strip.querySelector('[data-u-comp="slide-tab-item"][aria-selected="true"]')
    if (!(activeTab instanceof HTMLElement)) return
    const stripRect = strip.getBoundingClientRect()
    const tabRect = activeTab.getBoundingClientRect()
    if (stripRect.width <= 0 || tabRect.width <= 0) return
    const maxScroll = Math.max(0, strip.scrollWidth - strip.clientWidth)
    if (maxScroll <= 0) {
      syncSheetArrowState()
      return
    }
    const margin = 4
    let nextScroll = strip.scrollLeft
    if (tabRect.left < stripRect.left + margin) {
      nextScroll = strip.scrollLeft - (stripRect.left + margin - tabRect.left)
    } else if (tabRect.right > stripRect.right - margin) {
      if (tabRect.width >= stripRect.width - margin * 2) {
        nextScroll = strip.scrollLeft + (tabRect.left - (stripRect.left + margin))
      } else {
        nextScroll = strip.scrollLeft + (tabRect.right - (stripRect.right - margin))
      }
    }
    const clamped = Math.max(0, Math.min(maxScroll, Math.round(nextScroll)))
    if (Math.abs(clamped - strip.scrollLeft) >= 1) {
      strip.scrollLeft = clamped
      strip.dispatchEvent(new Event("scroll"))
    }
    syncSheetArrowState()
  }
  const scheduleRevealActiveSheetTab = () => {
    if (retired) return
    if (revealFrameA) window.cancelAnimationFrame(revealFrameA)
    if (revealFrameB) window.cancelAnimationFrame(revealFrameB)
    revealFrameA = window.requestAnimationFrame(() => {
      revealFrameA = 0
      revealFrameB = window.requestAnimationFrame(() => {
        revealFrameB = 0
        revealActiveSheetTab()
      })
    })
  }
  const handleStripScroll = () => {
    syncSheetArrowState()
  }
  const ensureStripObserver = () => {
    if (retired || !host.isConnected) return
    const strip = findSheetTabStrip()
    if (!(strip instanceof HTMLElement) || strip === observedStrip) return
    if (observedStrip instanceof HTMLElement) {
      observedStrip.removeEventListener("scroll", handleStripScroll)
    }
    stripResizeObserver?.disconnect()
    observedStrip = strip
    lastObservedStripWidth = -1
    strip.addEventListener("scroll", handleStripScroll, { passive: true })
    stripResizeObserver = new ResizeObserver(([entry]) => {
      const width = Math.round(entry?.contentRect.width ?? 0)
      if (width <= 0 || width === lastObservedStripWidth) return
      lastObservedStripWidth = width
      scheduleRevealActiveSheetTab()
    })
    stripResizeObserver.observe(strip)
    scheduleRevealActiveSheetTab()
  }
  const handleSheetArrowClick = (event) => {
    const target = event.target instanceof Element ? event.target.closest("button") : null
    if (!(target instanceof HTMLButtonElement)) return
    const arrows = findSheetArrowButtons()
    if (!arrows || !arrows.arrowGroup.contains(target)) return
    const direction = arrows.left === target ? -1 : arrows.right === target ? 1 : 0
    if (direction === 0) return
    // Single-owner paging: intercept capture-phase clicks so Univer's internal
    // scrollbar state never conflicts with DOM scrollLeft or reverses at bounds.
    event.preventDefault()
    event.stopImmediatePropagation()
    const strip = findSheetTabStrip()
    if (!(strip instanceof HTMLElement)) return
    const before = strip.scrollLeft
    const maxScroll = Math.max(0, strip.scrollWidth - strip.clientWidth)
    if (maxScroll <= 0) {
      syncSheetArrowState()
      return
    }
    const step = Math.max(48, Math.floor(strip.clientWidth * 0.75))
    const next =
      direction > 0 ? Math.min(maxScroll, Math.round(before + step)) : Math.max(0, Math.round(before - step))
    if (Math.abs(next - before) >= 1) {
      strip.scrollLeft = next
      strip.dispatchEvent(new Event("scroll"))
    }
    syncSheetArrowState()
  }
  const dispose = () => {
    if (retired) return
    retired = true
    cancelPendingPortalRestore()
    if (keyboardNavFrame) {
      window.cancelAnimationFrame(keyboardNavFrame)
      keyboardNavFrame = 0
    }
    if (revealFrameA) {
      window.cancelAnimationFrame(revealFrameA)
      revealFrameA = 0
    }
    if (revealFrameB) {
      window.cancelAnimationFrame(revealFrameB)
      revealFrameB = 0
    }
    activeSpreadsheetHosts.delete(host)
    clearSavedScroll()
    accessoryObserver?.disconnect()
    hostResizeObserver?.disconnect()
    stripResizeObserver?.disconnect()
    if (observedStrip instanceof HTMLElement) {
      observedStrip.removeEventListener("scroll", handleStripScroll)
    }
    observedStrip = undefined
    lifecycleSub?.unsubscribe()
    lifecycleSub = undefined
    resolveLifecycleWait?.()
    resolveLifecycleWait = undefined
    delete host.dataset.initializing
    host.removeEventListener("click", guardInitializingInteraction, true)
    host.removeEventListener("pointerdown", guardInitializingInteraction, true)
    host.removeEventListener("click", handleSheetArrowClick, true)
    host.removeEventListener("pointerdown", activate, true)
    host.removeEventListener("keydown", handleKeydownActivate, true)
    host.removeEventListener("beforeinput", preserveAncestorScrollOnEditorInput, true)
    host.removeEventListener("input", preserveAncestorScrollOnEditorInput, true)
    doc.removeEventListener("wheel", clearSavedScroll, true)
    doc.removeEventListener("pointerdown", handleOutsidePointerDown, true)
    doc.removeEventListener("focusin", trackOutsideFocus, true)
    doc.removeEventListener("focusout", handlePortalFocusOut, true)
    doc.removeEventListener("keydown", trackKeyboardNavigation, true)
    doc.removeEventListener("focusin", guardPassiveFocus, true)
    host.removeEventListener("focusout", releaseFocusScope, true)
    doc.removeEventListener("keydown", handleEscape, true)
    dismissTransientMenus()
    univer?.dispose()
  }
  let lifecycleSub
  let resolveLifecycleWait
  const guardInitializingInteraction = (event) => {
    if (!initializing) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  try {
    host.dataset.initializing = "true"
    host.addEventListener("click", guardInitializingInteraction, true)
    host.addEventListener("pointerdown", guardInitializingInteraction, true)
    host.addEventListener("click", handleSheetArrowClick, true)
    host.addEventListener("pointerdown", activate, true)
    host.addEventListener("keydown", handleKeydownActivate, true)
    host.addEventListener("beforeinput", preserveAncestorScrollOnEditorInput, true)
    host.addEventListener("input", preserveAncestorScrollOnEditorInput, true)
    doc.addEventListener("wheel", clearSavedScroll, true)
    doc.addEventListener("pointerdown", handleOutsidePointerDown, true)
    doc.addEventListener("focusin", trackOutsideFocus, true)
    doc.addEventListener("focusout", handlePortalFocusOut, true)
    doc.addEventListener("keydown", trackKeyboardNavigation, true)
    doc.addEventListener("focusin", guardPassiveFocus, true)
    host.addEventListener("focusout", releaseFocusScope, true)
    doc.addEventListener("keydown", handleEscape, true)
    const runtime = createUniver({
      locale,
      darkMode,
      locales: {
        [LocaleType.EN_US]: mergeLocales(enUS),
        [LocaleType.ZH_CN]: mergeLocales(zhCN),
      },
      presets: [
        UniverSheetsCorePreset({
          container: host,
          header: true,
          toolbar: false,
          formulaBar: true,
          footer: {
            sheetBar: true,
            statisticBar: true,
            zoomSlider: true,
            addSheetButtonConfig: { show: payload.editable },
          },
          disableAutoFocus: true,
        }),
      ],
    })
    univer = runtime.univer
    const { univerAPI } = runtime
    const workbook = univerAPI.createWorkbook(data)
    // Pointer exit can be followed immediately by export or unmount. They
    // must all wait for the same edit, including the formula result.
    let committing
    const commitEditing = () => {
      if (committing && !workbook.isCellEditing()) return committing
      const current = workbook.endEditingAsync(true)
        .then(() => {
          if (!retired) return univerAPI.getFormula().onCalculationResultApplied()
        })
        .finally(() => {
          if (committing === current) committing = undefined
        })
      committing = current
      return current
    }
    if (initialSheetId) {
      const targetSheet =
        workbook.getSheetBySheetId?.(initialSheetId) ??
        workbook.getSheets?.().find((sheet) => sheet.getSheetId?.() === initialSheetId)
      if (targetSheet) workbook.setActiveSheet(targetSheet)
    }
    const themeService = univer.__getInjector().get(ThemeService)
    const undoRedoService = univer.__getInjector().get(IUndoRedoService)
    const lifecycleService = univer.__getInjector().get(LifecycleService)
    try {
      contextMenuService = univer.__getInjector().get(IContextMenuService)
    } catch {
      contextMenuService = undefined
    }
    const waitForRenderedStage = () => {
      if (retired || lifecycleService.stage >= LifecycleStages.Rendered) {
        return Promise.resolve()
      }
      return new Promise((resolve) => {
        const finish = () => {
          lifecycleSub?.unsubscribe()
          lifecycleSub = undefined
          resolveLifecycleWait = undefined
          resolve()
        }
        resolveLifecycleWait = finish
        lifecycleSub = lifecycleService.subscribeWithPrevious().subscribe((stage) => {
          if (retired || stage >= LifecycleStages.Rendered) finish()
        })
      })
    }
    syncAccessorySurfaces()
    ensureStripObserver()
    accessoryObserver = new MutationObserver((records) => {
      syncAccessorySurfaces()
      ensureStripObserver()
      if (records.some((r) => r.type === "attributes" && r.attributeName === "aria-selected")) {
        scheduleRevealActiveSheetTab()
      }
    })
    accessoryObserver.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-expanded", "aria-selected", "class"],
    })
    hostResizeObserver = new ResizeObserver(([entry]) => {
      const width = Math.round(entry?.contentRect.width ?? 0)
      if (width <= 0 || width === lastObservedHostWidth) return
      lastObservedHostWidth = width
      scheduleRevealActiveSheetTab()
    })
    hostResizeObserver.observe(host)
    return {
      ready: async () => {
        if (retired) return
        try {
          await waitForRenderedStage()
          if (retired) return
          if (!payload.editable) await workbook.getWorkbookPermission().setReadOnly()
          if (retired) return
          syncAccessorySurfaces()
          scheduleRevealActiveSheetTab()
          initializing = false
          delete host.dataset.initializing
        } catch (error) {
          dispose()
          throw error
        }
      },
      dispose,
      dismissTransientMenus,
      undo: () => univerAPI.undo(),
      redo: () => univerAPI.redo(),
      commitEditing,
      observeHistory: (onChange) => {
        const subscription = undoRedoService.undoRedoStatus$.subscribe(onChange)
        return () => subscription.unsubscribe()
      },
      observeMutations: (onChange, onLeave) => {
        const cleanups = []
        if (payload.editable) {
          onEditingFocusLost = () => {
            if (workbook.isCellEditing()) onLeave()
          }
          cleanups.push(() => { onEditingFocusLost = undefined })
        }
        if (univerAPI.Event?.SheetValueChanged) {
          const sub = univerAPI.addEvent(univerAPI.Event.SheetValueChanged, () => onChange())
          if (sub?.dispose) cleanups.push(() => sub.dispose())
        }
        if (univerAPI.Event?.CommandExecuted) {
          const sub = univerAPI.addEvent(univerAPI.Event.CommandExecuted, (event) => {
            const id = typeof event?.id === "string" ? event.id : ""
            if (id.includes("mutation") || id.includes("set-") || id.includes("insert-") || id.includes("remove-") || id.includes("undo") || id.includes("redo")) {
              onChange()
            }
          })
          if (sub?.dispose) cleanups.push(() => sub.dispose())
        }
        return () => {
          for (const stop of cleanups) stop()
        }
      },
      /** @param {(sheetId: string) => void} onChange */
      observeActiveSheet: (onChange) => {
        const subscription = univerAPI.addEvent(univerAPI.Event.ActiveSheetChanged, (event) => {
          const sheetId = event?.activeSheet?.getSheetId?.()
          scheduleRevealActiveSheetTab()
          if (typeof sheetId === "string" && sheetId.length > 0) onChange(sheetId)
        })
        return () => subscription.dispose()
      },
      activeSheetId: () => workbook.getActiveSheet?.()?.getSheetId?.() ?? undefined,
      snapshot: () => JSON.stringify(workbook.save()),
      setDarkMode: (enabled) => themeService.setDarkMode(enabled),
      setLocale: (language, nextCloseLabel) => {
        if (typeof nextCloseLabel === "string" && nextCloseLabel.trim()) currentCloseLabel = nextCloseLabel
        univerAPI.setLocale(spreadsheetLocale(language))
        syncAccessorySurfaces()
      },
      fitColumns: () => {
        const sheet = workbook.getActiveSheet()
        const range = sheet.getDataRange()
        sheet.autoResizeColumns(range.getColumn(), range.getWidth())
      },
      exportFiles: () => artifactSpreadsheetExports(payload.title, workbook.save()),
      activeSheetText: () => {
        const sheetId = workbook.getActiveSheet().getSheetId()
        const { sheets } = workbook.save()
        return artifactSpreadsheetExports(payload.title, { sheets, sheetOrder: [sheetId] })[0].text
      },
    }
  } catch (error) {
    dispose()
    throw error
  }
}
