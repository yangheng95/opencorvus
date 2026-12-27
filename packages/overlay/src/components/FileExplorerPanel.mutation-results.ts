import { dialogOpeningFocusTarget } from "./ui/Dialog"
import { type FileCopyResult, type FileMoveResult, type FileRefreshReceipt } from "../services/file-workbench"
import { type ExplorerSelection, type ExplorerOperationScope } from "./FileExplorerPanel.contract"
import type { createExplorerListing } from "./FileExplorerPanel.listing"
import type { createExplorerTreeSelection } from "./FileExplorerPanel.tree-selection"

export function createMutationResults(
  listing: ReturnType<typeof createExplorerListing>,
  tree: ReturnType<typeof createExplorerTreeSelection>,
) {
  const {
    isPathOrDescendant, parentPath, normalizeExplorerPath, ownsExplorerOperation,
    refreshFileViews, expandedPaths, setExpandedPaths, replacePathPrefix, parentDirectoryPaths,
    selectionFromNode, clearDirectoryCaches, query, active, deferredQuery, selectionFromRow,
  } = listing
  const {
    setSelectedItems, setSelectionAnchorPath, rows, rowElements, focusRow, clearSelection,
  } = tree

  function updateExpandedPathsAfterMove(previousPath: string, nextPath: string): void {
    const normalizedPrevious = normalizeExplorerPath(previousPath)
    const normalizedNext = normalizeExplorerPath(nextPath)
    setExpandedPaths((prev) => {
      const next = new Set<string>()
      for (const path of prev) {
        if (path === normalizedPrevious || isPathOrDescendant(path, normalizedPrevious)) {
          next.add(replacePathPrefix(path, normalizedPrevious, normalizedNext))
        } else {
          next.add(path)
        }
      }
      for (const parent of parentDirectoryPaths(normalizedNext)) next.add(parent)
      return next
    })
  }

  async function applyMoveResults(
    results: FileMoveResult[],
    scope: ExplorerOperationScope,
    ownsOperation: () => boolean,
  ): Promise<FileRefreshReceipt[]> {
    if (!ownsOperation()) return []
    const refreshTargets: string[] = []
    const cacheTargets: string[] = []
    const subtreeTargets: string[] = []
    const nextSelection = new Map<string, ExplorerSelection>()
    for (const result of results) {
      const normalizedPrevious = normalizeExplorerPath(result.previousPath)
      const normalizedNext = normalizeExplorerPath(result.path)
      const previousParent = parentPath(normalizedPrevious)
      const nextParent = parentPath(normalizedNext)
      updateExpandedPathsAfterMove(normalizedPrevious, normalizedNext)
      refreshTargets.push(previousParent, nextParent)
      cacheTargets.push(previousParent, nextParent, normalizedPrevious, normalizedNext)
      subtreeTargets.push(normalizedPrevious)
      const selection = selectionFromNode(result.node)
      nextSelection.set(selection.path, selection)
    }
    clearDirectoryCaches(cacheTargets, subtreeTargets)
    setSelectedItems(nextSelection)
    setSelectionAnchorPath(results.at(-1)?.path ?? "")
    refreshTargets.push(...expandedPaths())
    return refreshFileViews(refreshTargets, scope)
  }

  async function applyCopyResults(
    results: FileCopyResult[],
    scope: ExplorerOperationScope,
    ownsOperation: () => boolean,
  ): Promise<FileRefreshReceipt[]> {
    if (!ownsOperation()) return []
    const refreshTargets: string[] = []
    const cacheTargets: string[] = []
    const nextSelection = new Map<string, ExplorerSelection>()
    const expandedParents = new Set<string>()
    for (const result of results) {
      const normalizedSource = normalizeExplorerPath(result.sourcePath)
      const normalizedNext = normalizeExplorerPath(result.path)
      const sourceParent = parentPath(normalizedSource)
      const nextParent = parentPath(normalizedNext)
      refreshTargets.push(sourceParent)
      cacheTargets.push(sourceParent, nextParent, normalizedNext)
      for (const parent of parentDirectoryPaths(normalizedNext)) expandedParents.add(parent)
      const selection = selectionFromNode(result.node)
      nextSelection.set(selection.path, selection)
    }
    setExpandedPaths((prev) => new Set([...prev, ...expandedParents]))
    clearDirectoryCaches(cacheTargets)
    setSelectedItems(nextSelection)
    setSelectionAnchorPath(results.at(-1)?.path ?? "")
    return refreshFileViews([...refreshTargets, ...expandedParents], scope)
  }

  function capturePathMutationFocus(scope: ExplorerOperationScope) {
    const openingElement = document.activeElement
    const opener = openingElement instanceof HTMLElement ? dialogOpeningFocusTarget(openingElement) : null
    const openingQuery = query().trim()
    let focusTarget = () => opener
    const returnFocusTarget = () =>
      ownsExplorerOperation(scope) && active() && query().trim() === openingQuery ? focusTarget() : null
    return {
      returnFocusTarget,
      onSearchFocusReturn(origin: HTMLElement, target: HTMLInputElement): void {
        if (
          origin !== opener || target !== tree.refs.searchInput || document.activeElement !== target ||
          !returnFocusTarget() || deferredQuery() !== openingQuery
        ) return
        focusTarget = () => target
      },
      restore(path: string, reads: FileRefreshReceipt[], ownsOperation: () => boolean): void {
        if (!ownsOperation() || !active() || query().trim() !== openingQuery || deferredQuery() !== openingQuery) return
        const nextPath = normalizeExplorerPath(path)
        const refreshed = reads.some(
          (read) =>
            read.state.status === "loaded" &&
            (openingQuery
              ? read.target.kind === "search" && read.target.query === openingQuery
              : read.target.kind === "directory" && read.target.path === parentPath(nextPath)),
        )
        if (
          !refreshed ||
          !tree.refs.listElement?.clientWidth ||
          !tree.refs.listElement.clientHeight ||
          tree.refs.listElement.closest('[inert], [hidden], [aria-hidden="true"]')
        )
          return
        const focused = document.activeElement
        if (
          !(focused instanceof HTMLElement) ||
          (focused !== document.body && dialogOpeningFocusTarget(focused) !== focusTarget())
        )
          return
        const row = rows().find((entry) => selectionFromRow(entry).path === nextPath)
        if (row) {
          focusTarget = () => rowElements.get(row.key) ?? null
          focusRow(row, focused)
        } else if (openingQuery && tree.refs.searchInput?.isConnected && !tree.refs.searchInput.disabled) {
          focusTarget = () => tree.refs.searchInput ?? null
          tree.refs.searchInput.focus({ preventScroll: true })
        }
      },
      restoreAfterDelete(candidates: readonly string[], ownsOperation: () => boolean): void {
        if (!ownsOperation() || !active() || query().trim() !== openingQuery || deferredQuery() !== openingQuery) return
        if (
          !tree.refs.listElement?.clientWidth ||
          !tree.refs.listElement.clientHeight ||
          tree.refs.listElement.closest('[inert], [hidden], [aria-hidden="true"]')
        )
          return
        const focused = document.activeElement
        if (
          !(focused instanceof HTMLElement) ||
          (focused !== document.body &&
            dialogOpeningFocusTarget(focused) !== focusTarget() &&
            !tree.refs.listElement.contains(focused))
        )
          return
        const currentRows = rows()
        for (const candidate of candidates) {
          const normalized = normalizeExplorerPath(candidate)
          const row = currentRows.find((entry) => selectionFromRow(entry).path === normalized)
          if (row) {
            focusTarget = () => rowElements.get(row.key) ?? null
            focusRow(row, focused)
            return
          }
        }
        const firstRow = currentRows[0]
        if (firstRow) {
          focusTarget = () => rowElements.get(firstRow.key) ?? null
          focusRow(firstRow, focused)
          return
        }
        if (tree.refs.searchInput?.isConnected && !tree.refs.searchInput.disabled) {
          focusTarget = () => tree.refs.searchInput ?? null
          tree.refs.searchInput.focus({ preventScroll: true })
        }
      },
    }
  }

  function captureDeleteFallbackPaths(targetPaths: readonly string[]): string[] {
    const normalizedTargets = targetPaths.map(normalizeExplorerPath)
    const isDeleted = (candidate: string) =>
      normalizedTargets.some((deleted) => isPathOrDescendant(candidate, deleted))
    const currentRows = rows()
    const firstTargetIndex = currentRows.findIndex((entry) => isDeleted(selectionFromRow(entry).path))
    const candidates: string[] = []
    if (firstTargetIndex >= 0) {
      for (let i = firstTargetIndex + 1; i < currentRows.length; i++) {
        const p = selectionFromRow(currentRows[i]!).path
        if (!isDeleted(p)) {
          candidates.push(p)
          break
        }
      }
      for (let i = firstTargetIndex - 1; i >= 0; i--) {
        const p = selectionFromRow(currentRows[i]!).path
        if (!isDeleted(p)) {
          candidates.push(p)
          break
        }
      }
    }
    for (const target of normalizedTargets) {
      const parent = parentPath(target)
      if (parent && !isDeleted(parent) && !candidates.includes(parent)) candidates.push(parent)
    }
    return candidates
  }

  async function applyDeleteResults(
    deletedPaths: string[],
    scope: ExplorerOperationScope,
    ownsOperation: () => boolean,
  ): Promise<FileRefreshReceipt[]> {
    if (!ownsOperation()) return []
    const parents = deletedPaths.map(parentPath)
    setExpandedPaths((prev) => {
      const next = new Set<string>()
      for (const path of prev) {
        if (!deletedPaths.some((deletedPath) => isPathOrDescendant(path, deletedPath))) next.add(path)
      }
      next.add("")
      return next
    })
    clearSelection()
    clearDirectoryCaches([...parents, ...deletedPaths], deletedPaths)
    return refreshFileViews(parents, scope)
  }

  return { applyMoveResults, applyCopyResults, applyDeleteResults, capturePathMutationFocus, captureDeleteFallbackPaths }
}
