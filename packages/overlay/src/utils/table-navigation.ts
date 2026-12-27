export type TableCommitAction = "enter" | "escape" | "tab" | "shift_tab"

export interface TableCellKey {
  sourceRecord: string
  column: string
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

/**
 * Compute the nearest-edge vertical scroll offset within the table scroll
 * container so the focused cell clears the sticky header without scrolling
 * surrounding workbench panels.
 */
export function computeScrollRevealTop(input: {
  scrollTop: number
  clientHeight: number
  stickyHeaderHeight: number
  itemTop: number
  itemBottom: number
  padding?: number
}): number {
  const padding = Math.max(0, input.padding ?? 4)
  const header = Math.max(0, input.stickyHeaderHeight)
  const visibleTop = input.scrollTop + header + padding
  const visibleBottom = input.scrollTop + input.clientHeight - padding
  if (input.itemTop < visibleTop) {
    return Math.max(0, Math.floor(input.itemTop - header - padding))
  }
  if (input.itemBottom > visibleBottom) {
    return Math.max(0, Math.ceil(input.itemBottom - input.clientHeight + padding))
  }
  return input.scrollTop
}
