import {
  BooleanNumber,
  CellValueType,
  HorizontalAlign,
  IUndoRedoService,
  LocaleType,
  ThemeService,
  mergeLocales,
} from "@univerjs/core"
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core"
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

export function mountUniverSpreadsheet(host, payload, language, darkMode, snapshot, initialSheetId, closeLabel = "Close") {
  const locale = spreadsheetLocale(language)
  const data = snapshot === undefined ? workbookSnapshot(payload, locale) : JSON.parse(snapshot)
  const doc = host.ownerDocument
  let currentCloseLabel = closeLabel
  let retired = false
  let initializing = true
  let userActivated = false
  let univer
  const initialFocus = doc.activeElement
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
        if (active instanceof HTMLElement && sidebar.contains(active)) active.blur()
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
        if (active instanceof HTMLElement && node.contains(active)) active.blur()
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
    element.isContentEditable ||
    element.id?.includes("__INTERNAL_EDITOR__") ||
    Boolean(element.closest("[data-u-comp='editor']"))
  // Another sheet may use an identical internal editor ID. Only this host owns its descendants.
  const activate = () => {
    userActivated = true
    snapshotAncestorScroll()
  }
  const handleKeydownActivate = (event) => {
    userActivated = true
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
    if (!isUniverInternalEditor(target)) return
    if (!initializing || userActivated) {
      preserveAncestorScrollOnInternalFocus(event)
      return
    }
    const passiveSnapshot = savedAncestorScroll ?? captureAncestorScroll()
    const previous = event.relatedTarget ?? initialFocus
    target.blur()
    if (previous instanceof HTMLElement && previous.isConnected && previous !== doc.body &&
        !host.contains(previous) && doc.activeElement === doc.body) {
      previous.focus({ preventScroll: true })
    }
    restoreAncestorScroll(passiveSnapshot)
  }
  const releaseFocusScope = (event) => {
    if (!(event.relatedTarget instanceof Node) || !host.contains(event.relatedTarget)) userActivated = false
  }
  const handleEscape = (event) => {
    if (event.key !== "Escape") return
    const active = doc.activeElement
    if (active instanceof HTMLElement && host.contains(active) && active !== host) {
      userActivated = false
      active.blur()
      host.focus({ preventScroll: true })
    }
  }
  const dispose = () => {
    if (retired) return
    retired = true
    clearSavedScroll()
    accessoryObserver?.disconnect()
    host.removeEventListener("pointerdown", activate, true)
    host.removeEventListener("keydown", handleKeydownActivate, true)
    host.removeEventListener("beforeinput", preserveAncestorScrollOnEditorInput, true)
    host.removeEventListener("input", preserveAncestorScrollOnEditorInput, true)
    doc.removeEventListener("wheel", clearSavedScroll, true)
    host.removeEventListener("focusin", guardPassiveFocus, true)
    host.removeEventListener("focusout", releaseFocusScope, true)
    host.removeEventListener("keydown", handleEscape, true)
    univer?.dispose()
  }
  try {
    host.addEventListener("pointerdown", activate, true)
    host.addEventListener("keydown", handleKeydownActivate, true)
    host.addEventListener("beforeinput", preserveAncestorScrollOnEditorInput, true)
    host.addEventListener("input", preserveAncestorScrollOnEditorInput, true)
    doc.addEventListener("wheel", clearSavedScroll, true)
    host.addEventListener("focusin", guardPassiveFocus, true)
    host.addEventListener("focusout", releaseFocusScope, true)
    host.addEventListener("keydown", handleEscape, true)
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
    if (initialSheetId) {
      const targetSheet =
        workbook.getSheetBySheetId?.(initialSheetId) ??
        workbook.getSheets?.().find((sheet) => sheet.getSheetId?.() === initialSheetId)
      if (targetSheet) workbook.setActiveSheet(targetSheet)
    }
    const themeService = univer.__getInjector().get(ThemeService)
    const undoRedoService = univer.__getInjector().get(IUndoRedoService)
    syncAccessorySurfaces()
    accessoryObserver = new MutationObserver(() => syncAccessorySurfaces())
    accessoryObserver.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-expanded", "class"],
    })
    return {
      ready: async () => {
        if (retired) return
        try {
          if (!payload.editable) await workbook.getWorkbookPermission().setReadOnly()
          if (retired) return
          syncAccessorySurfaces()
          initializing = false
        } catch (error) {
          dispose()
          throw error
        }
      },
      dispose,
      undo: () => univerAPI.undo(),
      redo: () => univerAPI.redo(),
      observeHistory: (onChange) => {
        const subscription = undoRedoService.undoRedoStatus$.subscribe(onChange)
        return () => subscription.unsubscribe()
      },
      /** @param {(sheetId: string) => void} onChange */
      observeActiveSheet: (onChange) => {
        const subscription = univerAPI.addEvent(univerAPI.Event.ActiveSheetChanged, (event) => {
          const sheetId = event?.activeSheet?.getSheetId?.()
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
    }
  } catch (error) {
    dispose()
    throw error
  }
}
