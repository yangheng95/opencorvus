import {
  createSolidTable,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type ColumnDef,
  type PaginationState,
  type SortingState,
} from "@tanstack/solid-table"
import { For, Show, createEffect, createMemo, on } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { artifactExportFilenames, artifactExports, artifactLabelFilename, artifactTableCSV, type ArtifactExport } from "../../services/artifact-export"
import {
  compareArtifactTableBooleans,
  compareArtifactTableDates,
  compareArtifactTableNumbers,
  createArtifactTablePresentation,
} from "../../services/artifact-table"
import { artifactTableDisplayState, setArtifactTableDisplayState } from "../../store/conversation-ui"
import { captureApiAuthority } from "../../services/api"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { SearchField } from "../ui/SearchField"
import { ArtifactFrame } from "./ArtifactFrame"

type TablePayload = Extract<InteractiveArtifactPayload, { renderer: "table@1" }>
type TableRow = TablePayload["rows"][number]

type TableArtifactProps = {
  payload: TablePayload
  stateKey: string
  exportFiles?: () => ArtifactExport[]
  compareCells?: (left: TableRow[string], right: TableRow[string]) => number
  embedded?: boolean
}

export function TableArtifact(props: TableArtifactProps) {
  const authority = captureApiAuthority()
  const display = () => artifactTableDisplayState(props.stateKey, authority)
  const setDisplay = (value: Parameters<typeof setArtifactTableDisplayState>[1]) =>
    setArtifactTableDisplayState(props.stateKey, value, authority)
  const filter = createMemo(() => display()?.query ?? "")
  const setFilter = (query: string) => setDisplay({ query })
  // Select retained fields before projecting immutable library inputs. Updating
  // the page also refreshes this cache entry; it must preserve the identities of
  // unchanged sorting and filtering inputs consumed by the pre-pagination model.
  const retainedSorting = createMemo(() => display()?.tableSorting)
  const pageIndex = createMemo(() => display()?.tablePageIndex ?? 0)
  const sorting = createMemo<SortingState>(() => (retainedSorting() ?? []).map(({ id, desc }) => ({ id, desc })))
  const pagination = createMemo<PaginationState>(() => ({ pageIndex: pageIndex(), pageSize: 50 }))
  const presentation = createMemo(() =>
    createArtifactTablePresentation(localeTag(), {
      yes: t("artifact.table.yes"),
      no: t("artifact.table.no"),
    }),
  )
  const search = createMemo(() => ({ query: filter(), presentation: presentation(), columns: props.payload.columns }))
  const columns = createMemo<ColumnDef<TableRow>[]>(() => {
    const current = presentation()
    const comparisons = {
      string: current.compareText,
      number: compareArtifactTableNumbers,
      boolean: compareArtifactTableBooleans,
      date: compareArtifactTableDates,
    }
    return props.payload.columns.map((column) => {
      const compare = props.compareCells ?? comparisons[column.dataType]
      return {
        id: column.id,
        accessorFn: (row) => row[column.id],
        header: column.label,
        cell: (context) => current.formatCell(context.getValue() as TableRow[string], column.dataType),
        sortDescFirst: false,
        sortingFn: (left, right, columnID) => compare(left.getValue(columnID), right.getValue(columnID)),
        sortUndefined: props.compareCells || column.dataType === "string" ? 1 : false,
      } satisfies ColumnDef<TableRow>
    })
  })
  const table = createSolidTable({
    get data() {
      return props.payload.rows
    },
    get columns() {
      return columns()
    },
    state: {
      get sorting() {
        return sorting()
      },
      get pagination() {
        return pagination()
      },
      get globalFilter() {
        const criteria = search()
        return criteria.query.trim() ? criteria : undefined
      },
    },
    onSortingChange: (updater) => setDisplay({
      tableSorting: typeof updater === "function" ? updater(sorting()) : updater,
    }),
    onPaginationChange: (updater) => setDisplay({
      tablePageIndex: (typeof updater === "function" ? updater(pagination()) : updater).pageIndex,
    }),
    // Register the whole-row predicate once; every declared column contributes
    // through matchesRow, including an empty or boolean first column.
    getColumnCanGlobalFilter: (column) => column.id === props.payload.columns[0]?.id,
    globalFilterFn: (row, _columnID, criteria: ReturnType<typeof search>) =>
      criteria.presentation.matchesRow(criteria.query, row.original, criteria.columns),
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    autoResetPageIndex: false,
  })
  // Mount restores the retained page within the native model's page count. Changes
  // to data, filtering, sorting or locale start the resulting view on page one.
  createEffect(on(() => table.getPrePaginationRowModel(), (_model, previous) => {
    table.setPageIndex(previous ? 0 : Math.min(pagination().pageIndex, Math.max(0, table.getPageCount() - 1)))
  }))

  const hasView = () => !!filter().trim() || sorting().length > 0
  const files = (): ArtifactExport[] => {
    const original = props.exportFiles ? props.exportFiles() : artifactExports(props.payload)
    if (!hasView()) return original
    const exports: ArtifactExport[] = [
      ...original,
      {
        filename: `${artifactLabelFilename(props.payload.title)} - ${t("artifact.table.current_results")}.csv`,
        mime: "text/csv;charset=utf-8",
        text: artifactTableCSV(props.payload, table.getPrePaginationRowModel().rows.map((row) => row.original)),
      },
    ]
    const filenames = artifactExportFilenames(exports.map((file) => file.filename))
    return exports.map((file, index) => ({ ...file, filename: filenames[index]! }))
  }

  const body = (
    <>
      <div class="msg-artifact-table__toolbar">
        <SearchField
          clearable
          value={filter()}
          placeholder={t("artifact.table.search")}
          size="sm"
          onValueChange={setFilter}
        />
        <span>
          {t("artifact.table.rows", {
            visible: table.getFilteredRowModel().rows.length,
            total: props.payload.rows.length,
          })}
        </span>
        <Button
          variant="ghost"
          size="sm"
          tone="neutral"
          disabled={!filter() && sorting().length === 0 && pageIndex() === 0}
          aria-label={t("artifact.table.reset_view_hint")}
          onClick={() => setDisplay({
            query: "", tableSorting: [], tablePageIndex: 0,
          })}
        >
          {t("artifact.table.reset_view")}
        </Button>
        <Show when={hasView()}>
          <p class="msg-artifact-table__download-note">
            {t(props.embedded ? "artifact.table.download_scope" : "artifact.table.view_download_scope")}
          </p>
        </Show>
      </div>
      <div
        class="msg-artifact-table__scroll"
        role="region"
        tabIndex={0}
        aria-label={t("artifact.table.reading_region", { title: props.payload.title })}
      >
        <table class="msg-artifact-table">
          <thead>
            <For each={table.getHeaderGroups()}>
              {(group) => (
                <tr>
                  <For each={group.headers}>
                    {(header) => (
                      <th
                        scope="col"
                        aria-sort={
                          header.column.getIsSorted() === "asc"
                            ? "ascending"
                            : header.column.getIsSorted() === "desc"
                              ? "descending"
                              : "none"
                        }
                      >
                        <Button
                          variant="ghost"
                          size="sm"
                          tone="neutral"
                          class="msg-artifact-table__sort"
                          onClick={header.column.getToggleSortingHandler()}
                          data-column-id={header.column.id}
                        >
                          <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                          <span aria-hidden="true">
                            {header.column.getIsSorted() === "asc"
                              ? "↑"
                              : header.column.getIsSorted() === "desc"
                                ? "↓"
                                : "↕"}
                          </span>
                        </Button>
                      </th>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </thead>
          <tbody>
            <For
              each={table.getRowModel().rows}
              fallback={
                <tr>
                  <td colspan={props.payload.columns.length}>{t("artifact.table.empty")}</td>
                </tr>
              }
            >
              {(row) => (
                <tr>
                  <For each={row.getVisibleCells()}>
                    {(cell) => <td>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
      <div class="msg-artifact-table__pagination">
        <Button
          variant="ghost"
          size="sm"
          tone="neutral"
          disabled={!table.getCanPreviousPage()}
          onClick={() => table.previousPage()}
        >
          {t("artifact.table.previous")}
        </Button>
        <span>
          {table.getState().pagination.pageIndex + 1} / {Math.max(table.getPageCount(), 1)}
        </span>
        <Button
          variant="ghost"
          size="sm"
          tone="neutral"
          disabled={!table.getCanNextPage()}
          onClick={() => table.nextPage()}
        >
          {t("artifact.table.next")}
        </Button>
      </div>
    </>
  )

  return (
    <Show when={props.embedded} fallback={
      <ArtifactFrame payload={props.payload} title={props.payload.title} kind="Table" exportFiles={files}>
        {body}
      </ArtifactFrame>
    }>
      {body}
    </Show>
  )
}
