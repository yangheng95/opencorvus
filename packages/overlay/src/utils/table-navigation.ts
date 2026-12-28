export type TableCommitAction = "enter" | "escape" | "tab" | "shift_tab"

export interface TableCellKey {
  sourceRecord: string
  column: string
}

export interface TableAppendRevealPlan {
  query: string
  tableSorting: []
  tablePageIndex: number
}

/**
 * Compute the display-state update required to guarantee a newly appended blank
 * row is visible rather than silently hidden behind an active filter, sort, or
 * earlier page.
 */
export function computeTableAppendRevealState(input: {
  nextRowCount: number
  pageSize: number
}): TableAppendRevealPlan {
  const size = Math.max(1, Math.trunc(input.pageSize))
  const rows = Math.max(1, Math.trunc(input.nextRowCount))
  return {
    query: "",
    tableSorting: [],
    tablePageIndex: Math.floor((rows - 1) / size),
  }
}

/**
 * Resolve the next focus target among currently rendered editable table cells
 * after committing or cancelling an inline cell edit.
 */
export function resolveTablePostCommitTarget(
  cells: readonly TableCellKey[],
  committed: TableCellKey,
  action: TableCommitAction,
): TableCellKey | undefined {
  if (cells.length === 0) return undefined
  const index = cells.findIndex(
    (cell) => cell.sourceRecord === committed.sourceRecord && cell.column === committed.column,
  )
  if (index === -1) return cells[0]
  if (action === "tab") return cells[Math.min(index + 1, cells.length - 1)]
  if (action === "shift_tab") return cells[Math.max(index - 1, 0)]
  return cells[index]
}

/** Nearest edge on either axis, in scroll-container coordinates. */
function revealOffset(offset: number, size: number, start: number, end: number, inset: number, padding: number) {
  const available = Math.max(0, size - inset)
  // When an active cell editor is taller than the visible region beneath the
  // sticky header, anchor its top edge below the header instead of bottom-aligning
  // the cell and shoving its first typed line under the header.
  if (end - start >= available) return Math.max(0, Math.floor(start - inset))
  const gap = Math.max(0, Math.min(padding, (available - (end - start)) / 2))
  if (start < offset + inset + gap) return Math.max(0, Math.floor(start - inset - gap))
  if (end > offset + size - gap) return Math.max(0, Math.ceil(end - size + gap))
  return offset
}

export function computeScrollRevealTop(input: {
  scrollTop: number
  clientHeight: number
  stickyHeaderHeight: number
  itemTop: number
  itemBottom: number
  padding?: number
}): number {
  return revealOffset(input.scrollTop, input.clientHeight, input.itemTop, input.itemBottom,
    Math.max(0, input.stickyHeaderHeight), input.padding ?? 4)
}

export function computeScrollRevealLeft(input: {
  scrollLeft: number
  clientWidth: number
  itemLeft: number
  itemRight: number
  padding?: number
}): number {
  return revealOffset(input.scrollLeft, input.clientWidth, input.itemLeft, input.itemRight, 0, input.padding ?? 4)
}

/**
 * Resolve the horizontal scroll offset to restore when exiting an inline cell
 * editor: Escape/Cancel restores the pre-edit pan before minimal cell reveal
 * runs so compact left-hand identifier columns are not left clipped.
 */
export function resolveTableCancelScrollLeft(input: {
  action: TableCommitAction
  preEditScrollLeft: number | undefined
  currentScrollLeft: number
}): number {
  if (input.action === "escape" && input.preEditScrollLeft !== undefined && Number.isFinite(input.preEditScrollLeft)) {
    return Math.max(0, Math.round(input.preEditScrollLeft))
  }
  return input.currentScrollLeft
}

/**
 * When a compact embedded table pane scrolled down to reach lower controls,
 * paging/sorting/filtering must bring the table reading region (sticky header
 * and first data row) back to the top of the pane without disturbing tall panes
 * that are already positioned at or above the table header.
 */
export function resolveTableAncestorRevealTop(input: {
  outerScrollTop: number
  regionOffsetTop: number
}): number {
  const targetTop = Math.max(0, Math.floor(input.regionOffsetTop))
  return input.outerScrollTop > targetTop ? targetTop : input.outerScrollTop
}
