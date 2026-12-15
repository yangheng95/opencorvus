import { createMemo, Show } from "solid-js"
import { INTERACTIVE_TABLE_LIMITS } from "@opencorvus-ai/util/interactive-artifact-limits"
import type { DelimitedTextFormat } from "@opencorvus-ai/util/mime"
import { delimitedArtifactTable, delimitedCellComparator, DelimitedTableLimitError } from "../services/delimited-text-table"
import { localeTag, t } from "../utils/i18n"
import { TableArtifact } from "./interactive-artifact/TableArtifact"
import { Feedback } from "./ui/Feedback"

export function WorkspaceTablePreview(props: {
  title: string
  draft: string
  format: DelimitedTextFormat
  stateKey: string
}) {
  const compare = createMemo(() => delimitedCellComparator(localeTag()))
  const table = createMemo(() => {
    try {
      return delimitedArtifactTable(props.title, props.draft, props.format,
        position => t("artifact.table.column", { position }), INTERACTIVE_TABLE_LIMITS)
    } catch (error) {
      if (!(error instanceof DelimitedTableLimitError)) throw error
      return undefined
    }
  })
  return (
    <div class="file-editor-table-preview">
      <Show when={table()} fallback={
        <Feedback tone="info">
          {t("file_editor.table_limit", {
            rows: INTERACTIVE_TABLE_LIMITS.rows.toLocaleString(localeTag()),
            columns: INTERACTIVE_TABLE_LIMITS.columns.toLocaleString(localeTag()),
          })}
        </Feedback>
      }>
        {payload => <TableArtifact embedded payload={payload()} compareCells={compare()} stateKey={props.stateKey} />}
      </Show>
    </div>
  )
}
