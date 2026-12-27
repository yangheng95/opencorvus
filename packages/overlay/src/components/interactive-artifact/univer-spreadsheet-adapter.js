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
  let userActivated = false
  let stoleFocusDuringInit = false
  let lastExternalFocus =
    doc.activeElement instanceof HTMLElement &&
    doc.activeElement !== doc.body &&
    !host.contains(doc.activeElement)
      ? doc.activeElement
      : undefined
  let accessoryObserver
  const syncAccessorySurfaces = () => {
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
  const isUniverPortalEditor = (element) =>
    element.id?.includes("__INTERNAL_EDITOR__") ||
    Boolean(element.closest("[data-u-comp='editor']")) ||
    (element.isContentEditable && element.className === "" && element.parentElement === doc.body)
  const restoreExternalFocus = (fallback) => {
    const candidate =
      fallback instanceof HTMLElement &&
      fallback.isConnected &&
      fallback !== doc.body &&
      !host.contains(fallback) &&
      !isUniverPortalEditor(fallback)
        ? fallback
        : lastExternalFocus instanceof HTMLElement &&
            lastExternalFocus.isConnected &&
            lastExternalFocus !== doc.body &&
            !host.contains(lastExternalFocus)
          ? lastExternalFocus
          : undefined
    if (candidate) candidate.focus({ preventScroll: true })
  }
  const activateByPointer = () => {
    userActivated = true
  }
  const handleDocumentPointerDown = (event) => {
    const target = event.target
    if (target instanceof Node && !host.contains(target)) {
      lastExternalFocus = undefined
    }
  }
  const handleDocumentFocusIn = (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || target === doc.body) return
    if (host.contains(target)) return
    if (!userActivated && isUniverPortalEditor(target)) {
      stoleFocusDuringInit = true
      const previous = event.relatedTarget
      target.blur()
      restoreExternalFocus(previous)
      return
    }
    lastExternalFocus = target
  }
  const guardPassiveFocus = (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || target === host) return
    if (!userActivated && isUniverInternalEditor(target)) {
      stoleFocusDuringInit = true
      const previous = event.relatedTarget
      target.blur()
      restoreExternalFocus(previous)
    }
  }
  const releaseFocusScope = (event) => {
    const next = event.relatedTarget
    if (!(next instanceof Node) || !host.contains(next)) userActivated = false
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
  const cleanupListeners = () => {
    accessoryObserver?.disconnect()
    accessoryObserver = undefined
    doc.removeEventListener("pointerdown", handleDocumentPointerDown, true)
    doc.removeEventListener("focusin", handleDocumentFocusIn, true)
    host.removeEventListener("pointerdown", activateByPointer, true)
    host.removeEventListener("focusin", guardPassiveFocus, true)
    host.removeEventListener("focusout", releaseFocusScope, true)
    host.removeEventListener("keydown", handleEscape, true)
  }
  doc.addEventListener("pointerdown", handleDocumentPointerDown, true)
  doc.addEventListener("focusin", handleDocumentFocusIn, true)
  host.addEventListener("pointerdown", activateByPointer, true)
  host.addEventListener("focusin", guardPassiveFocus, true)
  host.addEventListener("focusout", releaseFocusScope, true)
  host.addEventListener("keydown", handleEscape, true)
  const { univer, univerAPI } = createUniver({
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
  try {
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
        if (!payload.editable) await workbook.getWorkbookPermission().setReadOnly()
        syncAccessorySurfaces()
        const active = doc.activeElement
        if (!userActivated && active instanceof HTMLElement && (host.contains(active) || isUniverPortalEditor(active))) {
          active.blur()
          restoreExternalFocus(undefined)
        } else if (!userActivated && stoleFocusDuringInit && (!active || active === doc.body)) {
          restoreExternalFocus(undefined)
        }
      },
      dispose: () => {
        cleanupListeners()
        univer.dispose()
      },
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
    cleanupListeners()
    univer.dispose()
    throw error
  }
}
