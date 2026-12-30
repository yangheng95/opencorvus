import { isFormSubmitShortcut } from "../../utils/keyboard"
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
import { For, Show, createEffect, createMemo, on, type JSX } from "solid-js"
import type { TableCell } from "../../utils/delimited-text-edit"
import {
  computeScrollRevealTop,
  computeTableAppendRevealState,
  resolveTableAncestorRevealTop,
} from "../../utils/table-navigation"
import { observeSelection, type DocumentSelectionController } from "../DocumentSelectionActions"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import type { ArtifactExport } from "../../services/artifact-export"
import {
  buildTableArtifactExports,
  tableArtifactCopyLabel,
  compareArtifactTableBooleans,
  compareArtifactTableDates,
  compareArtifactTableNumbers,
  createArtifactTablePresentation,
  matchesArtifactTableCell,
} from "../../services/artifact-table"
import { artifactTableDisplayState, setArtifactTableDisplayState } from "../../store/conversation-ui"
import { captureApiAuthority } from "../../services/api"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { createClipboardCopy } from "../ui/clipboard-copy"
import { Icon } from "../ui/Icon"
import { SearchField } from "../ui/SearchField"
import { computeTableColumnRoles } from "./table-column-layout"
import { ArtifactFrame } from "./ArtifactFrame"

type TablePayload = Extract<InteractiveArtifactPayload, { renderer: "table@1" }>
type TableRow = TablePayload["rows"][number]

export interface TableEditor {
  readonly active?: TableCell
  readonly ready: boolean
  begin(cell: TableCell): void
  append(): number | undefined
  remove(record: number): Promise<void>
  render(): JSX.Element
}

type TableArtifactProps = {
  payload: TablePayload
  stateKey: string
  exportFiles?: () => ArtifactExport[]
  copyFullTableText?: () => string
  compareCells?: (left: TableRow[string], right: TableRow[string]) => number
  embedded?: boolean
  editor?: TableEditor
  selection?: DocumentSelectionController
}

export function TableArtifact(props: TableArtifactProps) {
  const authority = captureApiAuthority()
  const columnRoles = createMemo(() =>
    computeTableColumnRoles(
      props.payload.columns.map((column) => column.id),
      props.payload.rows,
    ),
  )
  const display = () => artifactTableDisplayState(props.stateKey, authority)
  const setDisplay = (value: Parameters<typeof setArtifactTableDisplayState>[1]) =>
    setArtifactTableDisplayState(props.stateKey, value, authority)
  const filter = createMemo(() => display()?.query ?? "")
  const setFilter = (query: string) => setDisplay({ query, tablePageIndex: 0 })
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
      tablePageIndex: 0,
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
  // User queries reset the page above. Draft edits only clamp a vanished page.
  createEffect(on(() => table.getPrePaginationRowModel(), (_model, previous) => {
    const last = Math.max(0, table.getPageCount() - 1)
    const next = previous && !props.selection ? 0 : Math.min(pageIndex(), last)
    if (next !== pageIndex()) table.setPageIndex(next)
  }))

  const editor = () => props.embedded ? props.editor : undefined
  const editing = () => !!editor()?.active
  let region!: HTMLDivElement
  createEffect(on([filter, sorting, pageIndex], (_current, previous) => {
    if (!previous || editing()) return
    queueMicrotask(() => {
      if (!region || editing()) return
      region.scrollTop = 0
      const outer = region.closest<HTMLElement>(".file-editor-table-preview")
      if (!outer || outer.scrollHeight <= outer.clientHeight) return
      const regionOffsetTop =
        region.getBoundingClientRect().top - outer.getBoundingClientRect().top + outer.scrollTop
      const nextOuterTop = resolveTableAncestorRevealTop({
        outerScrollTop: outer.scrollTop,
        regionOffsetTop,
      })
      if (nextOuterTop !== outer.scrollTop) {
        outer.scrollTop = nextOuterTop
      }
    })
  }))
  createEffect(() => {
    const selection = props.selection
    if (!selection || editing()) return
    table.getRowModel()
    const name = props.payload.title
    observeSelection(region, region, selection, (range, text) => {
      const cell = (node: Node) => (node instanceof Element ? node : node.parentElement)
        ?.closest<HTMLElement>("td[data-source-record]")
      const first = cell(range.startContainer)
      if (!first || cell(range.endContainer) !== first) return
      return { kind: "delimited", name, text, sourceRecord: Number(first.dataset.sourceRecord), column: Number(first.dataset.column) }
    })
  })

  const hasView = () => !!filter().trim() || sorting().length > 0
  const files = (): ArtifactExport[] =>
    buildTableArtifactExports({
      payload: props.payload,
      customExportFiles: props.exportFiles,
      currentRows: hasView() ? table.getPrePaginationRowModel().rows.map((row) => row.original) : undefined,
      currentResultsLabel: t("artifact.table.current_results"),
    })
  const embeddedCopyActionLabel = () =>
    tableArtifactCopyLabel(hasView(), t("artifact.table.copy_original")) ?? t("common.copy")
  const embeddedCopy = createClipboardCopy({
    text: () => {
      if (props.copyFullTableText) return props.copyFullTableText()
      const first = files()[0]
      return first && "text" in first ? first.text : ""
    },
    label: embeddedCopyActionLabel,
    diagnosticID: "table-artifact-copy-full",
  })

  let searchInputRef: HTMLInputElement | undefined
  const body = (
    <>
      <div class="msg-artifact-table__toolbar">
        <SearchField
          clearable
          disabled={editing()}
          inputRef={(el) => {
            searchInputRef = el
          }}
          value={filter()}
          placeholder={t("artifact.table.search")}
          ariaLabel={t("artifact.table.search_hint")}
          size="sm"
          onValueChange={setFilter}
        />
        <span class="msg-artifact-table__count">
          {t(props.payload.rows.length === 1 ? "artifact.table.rows_one" : "artifact.table.rows", {
            visible: table.getFilteredRowModel().rows.length.toLocaleString(localeTag()),
            total: props.payload.rows.length.toLocaleString(localeTag()),
          })}
        </span>
        <div class="msg-artifact-table__toolbar-actions">
          <Show when={props.embedded}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              data-ui="table-copy-full"
              disabled={editing()}
              aria-disabled={editing() || embeddedCopy.pending() || undefined}
              aria-busy={embeddedCopy.pending() || undefined}
              title={embeddedCopy.label()}
              aria-label={embeddedCopy.label()}
              onClick={() => void embeddedCopy.copy()}
            >
              <Icon name={embeddedCopy.copied() ? "check" : "copy"} size="compact" />
              <span>{embeddedCopy.copied() ? t("common.copied") : embeddedCopyActionLabel()}</span>
            </Button>
          </Show>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            disabled={editing() || (!filter() && sorting().length === 0 && pageIndex() === 0)}
            aria-label={t("artifact.table.reset_view_hint")}
            onClick={(event) => {
              const hadFocus = document.activeElement === event.currentTarget
              setDisplay({
                query: "", tableSorting: [], tablePageIndex: 0,
              })
              if (hadFocus && searchInputRef?.isConnected && !searchInputRef.disabled) {
                searchInputRef.focus({ preventScroll: true })
              }
            }}
          >
            {t("artifact.table.reset_view")}
          </Button>
          <Show when={editor()}>
            <Button
              type="button"
              variant="outline"
              tone="neutral"
              size="sm"
              data-ui="table-add-row"
              disabled={!editor()?.ready}
              onClick={() => {
                const currentEditor = editor()
                if (!currentEditor?.ready) return
                const appendedRecord = currentEditor.append()
                if (appendedRecord === undefined) return
                setDisplay(
                  computeTableAppendRevealState({
                    nextRowCount: appendedRecord,
                    pageSize: pagination().pageSize,
                  }),
                )
                queueMicrotask(() => {
                  const firstColumn = props.payload.columns[0]?.id
                  if (firstColumn && editor()?.ready) {
                    editor()?.begin({ sourceRecord: appendedRecord, column: firstColumn, originalValue: "" })
                  }
                })
              }}
            >
              <Icon name="plus" size="compact" />
              <span>{t("table_edit.add")}</span>
            </Button>
          </Show>
        </div>
      </div>
      <div
        ref={region}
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
                        data-col-role={columnRoles()[header.column.id]}
                        aria-sort={
                          header.column.getIsSorted() === "asc"
                            ? "ascending"
                            : header.column.getIsSorted() === "desc"
                              ? "descending"
                              : "none"
                        }
                      >
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          tone="neutral"
                          class="msg-artifact-table__sort"
                          disabled={editing()}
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
                  <Show when={editor()}><th scope="col" class="msg-artifact-table__action-col" aria-label={t("table_edit.record")} /></Show>
                </tr>
              )}
            </For>
          </thead>
          <tbody>
            <For
              each={table.getRowModel().rows}
              fallback={
                <tr class="msg-artifact-table__empty-row">
                  <td
                    class="msg-artifact-table__empty-cell"
                    colspan={props.payload.columns.length + (editor() ? 1 : 0)}
                  >
                    <div class="msg-artifact-table__empty-message" role="status">
                      {t("artifact.table.empty")}
                    </div>
                  </td>
                </tr>
              }
            >
              {(row) => (
                <tr>
                  <For each={row.getVisibleCells()}>
                    {(cell) => {
                      const sourceRecord = row.index + 1
                      const column = cell.column.id
                      const rawValue = cell.getValue() as TableRow[string]
                      const rawText = String(rawValue ?? "")
                      const columnSpec = props.payload.columns.find((entry) => entry.id === column)
                      const filterMatched = () => {
                        const query = filter().trim()
                        if (!query) return false
                        const formatted = columnSpec
                          ? presentation().formatCell(rawValue, columnSpec.dataType)
                          : rawText
                        return matchesArtifactTableCell(query, rawValue, formatted)
                      }
                      const begin = () => editor()?.begin({ sourceRecord, column, originalValue: rawText })
                      return <td data-ui={props.selection ? "table-cell" : undefined}
                        data-source-record={props.selection ? sourceRecord : undefined}
                        data-column-id={props.selection ? column : undefined}
                        data-column={props.selection ? cell.column.getIndex() + 1 : undefined}
                        data-col-role={columnRoles()[column]}
                        tabIndex={editor() ? 0 : undefined}
                        onFocus={(event) => {
                          if (event.target !== event.currentTarget) return
                          const cellEl = event.currentTarget
                          const region = cellEl.closest<HTMLElement>('[role="region"]')
                          if (!region?.isConnected || region.clientHeight <= 0) return
                          const regionRect = region.getBoundingClientRect()
                          const cellRect = cellEl.getBoundingClientRect()
                          const headerRect = region.querySelector("thead")?.getBoundingClientRect()
                          const nextScrollTop = computeScrollRevealTop({
                            scrollTop: region.scrollTop,
                            clientHeight: region.clientHeight,
                            stickyHeaderHeight: headerRect?.height ?? 0,
                            itemTop: region.scrollTop + (cellRect.top - regionRect.top),
                            itemBottom: region.scrollTop + (cellRect.bottom - regionRect.top),
                          })
                          if (nextScrollTop !== region.scrollTop) {
                            region.scrollTop = nextScrollTop
                          }
                        }}
                        onDblClick={event => {
                          const target = event.target as HTMLElement | null
                          if (target === event.currentTarget || target?.classList.contains("msg-artifact-table__cell-clamp")) {
                            begin()
                          }
                        }}
                        onKeyDown={event => {
                          if (event.target === event.currentTarget && editor()?.ready && !event.defaultPrevented && isFormSubmitShortcut(event, false)) {
                            event.preventDefault()
                            begin()
                          }
                        }}>
                        <Show when={editor()?.active?.sourceRecord === sourceRecord && editor()?.active?.column === column}
                          fallback={
                            props.embedded ? (
                              <div
                                class="msg-artifact-table__cell-clamp"
                                data-filter-match={filterMatched() ? "true" : undefined}
                                title={rawText}
                              >
                                {flexRender(cell.column.columnDef.cell, cell.getContext())}
                              </div>
                            ) : (
                              flexRender(cell.column.columnDef.cell, cell.getContext())
                            )
                          }>
                          {editor()?.render()}
                        </Show>
                      </td>
                    }}
                  </For>
                  <Show when={editor()}>
                    <td class="msg-artifact-table__remove">
                      <Button type="button" variant="ghost" tone="danger" size="icon" data-ui="table-delete-row"
                        disabled={!editor()?.ready}
                        aria-label={t("table_edit.remove", { record: (row.index + 1).toLocaleString(localeTag()) })}
                        title={t("table_edit.remove", { record: (row.index + 1).toLocaleString(localeTag()) })}
                        onClick={() => void editor()?.remove(row.index + 1)}>
                        <Icon name="delete" size="compact" />
                      </Button>
                    </td>
                  </Show>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
      <Show when={editor() || hasView()}>
        <div class="msg-artifact-table__footer-notes">
          <Show when={editor()}>
            <p class="msg-artifact-table__download-note" data-ui="table-formula-hint">
              {t(editing() ? "table_edit.keys" : "table_edit.start")} {t("table_edit.formula")}
            </p>
          </Show>
          <Show when={hasView()}>
            <p class="msg-artifact-table__download-note">
              {t(props.embedded ? "artifact.table.download_scope" : "artifact.table.view_download_scope")}
            </p>
          </Show>
        </div>
      </Show>
      <Show when={table.getPageCount() > 1}>
        <div class="msg-artifact-table__pagination">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          disabled={editing()}
          aria-disabled={!table.getCanPreviousPage() || undefined}
          onClick={(event) => {
            if (!editing() && table.getCanPreviousPage()) {
              const trigger = event.currentTarget
              table.previousPage()
              if (region) region.scrollTop = 0
              queueMicrotask(() => {
                if (trigger.isConnected) trigger.scrollIntoView({ block: "nearest", inline: "nearest" })
              })
            }
          }}
        >
          {t("artifact.table.previous")}
        </Button>
        <span>
          {(table.getState().pagination.pageIndex + 1).toLocaleString(localeTag())} / {Math.max(table.getPageCount(), 1).toLocaleString(localeTag())}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          disabled={editing()}
          aria-disabled={!table.getCanNextPage() || undefined}
          onClick={(event) => {
            if (!editing() && table.getCanNextPage()) {
              const trigger = event.currentTarget
              table.nextPage()
              if (region) region.scrollTop = 0
              queueMicrotask(() => {
                if (trigger.isConnected) trigger.scrollIntoView({ block: "nearest", inline: "nearest" })
              })
            }
          }}
        >
          {t("artifact.table.next")}
        </Button>
      </div>
      </Show>
    </>
  )

  return (
    <Show when={props.embedded} fallback={
      <ArtifactFrame
        payload={props.payload}
        title={props.payload.title}
        kind="Table"
        exportFiles={files}
        copyLabel={tableArtifactCopyLabel(hasView(), t("artifact.table.copy_original"))}
      >
        {body}
      </ArtifactFrame>
    }>
      {body}
    </Show>
  )
}
