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

export function mountUniverSpreadsheet(host, payload, language, darkMode, snapshot, initialSheetId) {
  const locale = spreadsheetLocale(language)
  const data = snapshot === undefined ? workbookSnapshot(payload, locale) : JSON.parse(snapshot)
  let userActivated = false
  const activateByPointer = () => {
    userActivated = true
  }
  const guardPassiveFocus = (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || target === host) return
    const isInternalEditor =
      target.isContentEditable ||
      target.id?.includes("__INTERNAL_EDITOR__") ||
      Boolean(target.closest("[data-u-comp='editor']"))
    if (!userActivated && isInternalEditor) {
      const previous = event.relatedTarget
      target.blur()
      if (previous instanceof HTMLElement && previous.isConnected && !host.contains(previous)) {
        previous.focus({ preventScroll: true })
      }
    }
  }
  const releaseFocusScope = (event) => {
    const next = event.relatedTarget
    if (!(next instanceof Node) || !host.contains(next)) userActivated = false
  }
  const handleEscape = (event) => {
    if (event.key !== "Escape") return
    const active = document.activeElement
    if (active instanceof HTMLElement && host.contains(active) && active !== host) {
      userActivated = false
      active.blur()
      host.focus({ preventScroll: true })
    }
  }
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
    return {
      ready: async () => {
        if (!payload.editable) await workbook.getWorkbookPermission().setReadOnly()
        const active = document.activeElement
        if (!userActivated && active instanceof HTMLElement && host.contains(active)) {
          active.blur()
        }
      },
      dispose: () => {
        host.removeEventListener("pointerdown", activateByPointer, true)
        host.removeEventListener("focusin", guardPassiveFocus, true)
        host.removeEventListener("focusout", releaseFocusScope, true)
        host.removeEventListener("keydown", handleEscape, true)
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
      setLocale: (language) => univerAPI.setLocale(spreadsheetLocale(language)),
      fitColumns: () => {
        const sheet = workbook.getActiveSheet()
        const range = sheet.getDataRange()
        sheet.autoResizeColumns(range.getColumn(), range.getWidth())
      },
      exportFiles: () => artifactSpreadsheetExports(payload.title, workbook.save()),
    }
  } catch (error) {
    univer.dispose()
    throw error
  }
}
