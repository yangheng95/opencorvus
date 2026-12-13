import { createSignal, Show } from "solid-js"
import type { XlsxSelectionState, XlsxViewer } from "@silurus/ooxml/xlsx"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

type SelectedCell = { address: string } & (
  | { kind: "empty" | "range" | "unavailable" }
  | { kind: "formula" | "value"; text: string }
)

export function readSelectedCell(viewer: XlsxViewer, selection: XlsxSelectionState | null): SelectedCell | undefined {
  if (!selection) return
  const { row, col } = selection.activeCell
  let address = String(row)
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) {
    address = String.fromCharCode(65 + (n - 1) % 26) + address
  }
  const area = selection.areas[0]
  if (selection.areas.length !== 1 || area?.kind !== "cells" || area.left !== area.right || area.top !== area.bottom) {
    return { address, kind: "range" }
  }
  const context = viewer.getSelectionContext({ maxCells: 1 })
  if (context?.kind !== "range" || context.truncated || context.sheetIndex !== viewer.sheetIndex) {
    return { address, kind: "unavailable" }
  }
  const cell = context.cells[0]
  if (!cell) return { address, kind: "empty" }
  if (cell.address.row !== row || cell.address.col !== col) return { address, kind: "unavailable" }
  if (cell.formula) {
    return { address, kind: "formula", text: cell.formula.startsWith("=") ? cell.formula : "=" + cell.formula }
  }
  if (cell.valueType === "empty") return { address, kind: "empty" }
  return { address, kind: "value", text: String(cell.value ?? cell.displayText) }
}

export function SpreadsheetCellBar(props: { cell?: SelectedCell }) {
  const [expanded, setExpanded] = createSignal(false)
  const text = () => props.cell && "text" in props.cell ? props.cell.text : ""
  const formula = () => props.cell?.kind === "formula"
  const copy = createClipboardCopy({
    text,
    label: () => t(formula() ? "file_editor.copy_formula" : "file_editor.copy_value"),
    diagnosticID: "spreadsheet-cell",
  })
  const hint = () => t(props.cell?.kind === "empty" || props.cell?.kind === "value" ? "file_editor.empty_cell"
    : props.cell?.kind === "unavailable" ? "file_editor.cell_unavailable" : "file_editor.select_cell")
  const toggle = () => t(expanded() ? "file_editor.collapse_cell" : "file_editor.expand_cell")
  return (
    <>
      <div class="office-cell" role="group" aria-label={t("file_editor.formula_bar")}>
        <span class="office-cell__address">{props.cell?.address ?? "—"}</span>
        <span class="office-cell__fx" aria-hidden="true">ƒx</span>
        <textarea readOnly spellcheck={false} rows={expanded() ? 4 : 1} wrap={expanded() ? "soft" : "off"}
          value={text()} placeholder={hint()} aria-label={text()
            ? t(formula() ? "file_editor.cell_formula" : "file_editor.cell_value", { address: props.cell?.address })
            : hint()} />
        <Button type="button" variant="ghost" size="icon" tone="neutral"
          aria-expanded={expanded()} title={toggle()} aria-label={toggle()} onClick={() => setExpanded(!expanded())}>
          <Icon name={expanded() ? "chevron-up" : "chevron-down"} size="compact" />
        </Button>
        <Button type="button" variant="ghost" size="icon" tone="neutral" title={copy.label()} aria-label={copy.label()}
          disabled={!text()} aria-disabled={copy.pending() || undefined} aria-busy={copy.pending() || undefined}
          onClick={() => void copy.copy()}>
          <Icon name={copy.copied() ? "check" : "copy"} size="compact" />
        </Button>
      </div>
      <Show when={copy.failure()}>
        {(failure) => <Feedback tone="error" title={t("clipboard.copy_failed")} details={failure().details}>{failure().message}</Feedback>}
      </Show>
    </>
  )
}
