import { BooleanNumber, CellValueType, getOriginCellValue, type IWorkbookData } from "@univerjs/core"
import { artifactCSV, artifactExportFilenames, artifactLabelFilename, assertSpreadsheetExportSize } from "./artifact-export"

/** Serialize the mounted workbook's saved values, including native rich text. */
export function artifactSpreadsheetExports(title: string, snapshot: Pick<IWorkbookData, "sheetOrder" | "sheets">) {
  const files = snapshot.sheetOrder.map((id) => {
    const sheet = snapshot.sheets[id]!
    const cells = sheet.cellData || {}
    const lastRow = Math.max(-1, ...Object.keys(cells).map(Number))
    const lastColumn = Math.max(-1, ...Object.values(cells).flatMap((row) => Object.keys(row).map(Number)))
    assertSpreadsheetExportSize(sheet.name, lastRow + 1, lastColumn + 1)
    const rows = Array.from({ length: lastRow + 1 }, (_, row) =>
      Array.from({ length: lastColumn + 1 }, (_, column) => {
        const cell = cells[row]?.[column]
        const value = getOriginCellValue(cell)
        if (cell?.t === CellValueType.BOOLEAN && typeof value === "number") return value === BooleanNumber.TRUE
        return value ?? cell?.f ?? ""
      }),
    )
    return {
      filename: `${artifactLabelFilename(title)} - ${artifactLabelFilename(sheet.name)}.csv`,
      mime: "text/csv;charset=utf-8",
      text: artifactCSV(rows),
    }
  })
  const filenames = artifactExportFilenames(files.map((file) => file.filename))
  return files.map((file, index) => ({ ...file, filename: filenames[index]! }))
}
