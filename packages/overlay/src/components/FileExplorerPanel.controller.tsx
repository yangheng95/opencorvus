import { createEffect, onCleanup } from "solid-js"
import { type CustomItemComponentProps } from "virtua/solid"
import { type FileExplorerPanelProps } from "./FileExplorerPanel.contract"
import { createExplorerListing } from "./FileExplorerPanel.listing"
import { createExplorerTreeSelection } from "./FileExplorerPanel.tree-selection"
import { createExplorerMutations } from "./FileExplorerPanel.mutations"

export function createFileExplorerPanelController(props: FileExplorerPanelProps) {
  const listing = createExplorerListing(props, {
    refreshBlocked: () => mutations.commandBusy() || mutations.uploading(),
    returnFocusFromDirectoryFailure: dismissing => tree.returnFocusFromDirectoryFailure(dismissing),
    reconcileDirectory: (parent, children, replaced) => tree.reconcileDirectory(parent, children, replaced),
  })
  const tree = createExplorerTreeSelection(props, listing, {
    commandBusy: () => mutations.commandBusy(),
    openExplorerFile: (path, options) => mutations.openExplorerFile(path, options),
    onSearchFocusReturn: (origin, target) => mutations.onSearchFocusReturn(origin, target),
  })
  const mutations = createExplorerMutations(listing, tree)

  const {
    query, setQuery, deferredQuery, changedOnly, gitStatusIndex, directoryErrors, directory, projectName,
    parentPath, dirname, selectionFromNode, selectionFromRow, currentOperationScope, ownsExplorerOperation,
    searchResults, refetchSearch, searchHasMore, rootLoading, searchLoading, rootError, searchError,
    directoryReadPending, readRetryPending,
  } = listing
  const {
    settleRowFocus, draggedItems, setDropTargetPath, dropTargetPath, dropTargetRowPath, setDropTargetRowPath,
    dropStatus, setFocusedRowKey, rowElements, registerRowElement, handleRowKeyDown, handleSearchKeyDown,
    searchDirectoryHints, rows, rowByKey, rowKeys, cancelFolderReveal, focusedVirtualRows,
    explorerRowItemSize, visibleDirectoryFailurePaths, selectedItemList, searchSelection, currentFilePath,
    setSingleSelection, isSelected, handleRowClick, prepareContextSelection, contextSelectionFor,
    selectionCountLabel, contextSelectionDetail, deselectOutsideSearchResults, clearExplorerDrag,
    toggleDirectory, collapseAllFolders, activeProjectFilePath, locateActiveFile, toggleChangedOnlyFilter,
    hasExpandedSubfolders,
  } = tree
  const {
    uploadFeedback, mutationFeedback, pathClipboard, pathCopyFeedback, uploading, commandBusy,
    refreshingExplorer, projectCommandsDisabled, contextTargetDirectory, beginExplorerRowDrag,
    updateExplorerDropTarget, handleExplorerDrop, openExplorerFile, copyItemPath, refreshVisibleDirectories,
    retryReadFromFeedback, retryDirectoryFailure, createEntry, transferItem, moveItems, copyItems,
    confirmDeleteItems, openUploadPicker, handleUploadInputChange,
  } = mutations

  function ExplorerVirtualItem(props: CustomItemComponentProps) {
    const setRef = (node: HTMLDivElement) => {
      if (typeof props.ref === "function") props.ref(node)
    }
    createEffect(() => {
      // Virtua hides newly mounted items until their real size is measured.
      // Its style publication, not mounting alone, makes that row focusable.
      props.style
      let cancelled = false
      onCleanup(() => {
        cancelled = true
      })
      queueMicrotask(() => {
        if (!cancelled) settleRowFocus()
      })
    })
    return (
      <div ref={setRef} class="file-explorer-virtual-item" style={props.style}>
        {props.children}
      </div>
    )
  }

  return {
    navigation: {
      query, setQuery, deferredQuery, changedOnly, gitStatusIndex, directoryErrors, uploadFeedback, draggedItems,
      setDropTargetPath, dropTargetPath, dropTargetRowPath, setDropTargetRowPath, dropStatus, mutationFeedback,
      pathClipboard, pathCopyFeedback, directory, projectName, setFocusedRowKey, rowElements, settleRowFocus,
      ExplorerVirtualItem, registerRowElement, handleRowKeyDown, handleSearchKeyDown, parentPath, dirname,
      selectionFromNode, selectionFromRow, uploading,
    },
    listing: {
      currentOperationScope, ownsExplorerOperation, searchResults, refetchSearch, searchHasMore,
      searchDirectoryHints, rows, rowByKey, rowKeys, cancelFolderReveal, focusedVirtualRows, explorerRowItemSize,
      rootLoading, searchLoading, rootError, searchError, directoryReadPending, readRetryPending,
      visibleDirectoryFailurePaths, selectedItemList, searchSelection, currentFilePath, commandBusy,
      refreshingExplorer, projectCommandsDisabled, setSingleSelection, isSelected, handleRowClick,
      prepareContextSelection, contextSelectionFor, selectionCountLabel, contextSelectionDetail,
      deselectOutsideSearchResults,
    },
    operations: {
      contextTargetDirectory, clearExplorerDrag, beginExplorerRowDrag, updateExplorerDropTarget, handleExplorerDrop,
      openExplorerFile, copyItemPath, refreshVisibleDirectories, retryReadFromFeedback, retryDirectoryFailure,
      createEntry, transferItem, moveItems, copyItems, confirmDeleteItems, toggleDirectory, openUploadPicker,
      handleUploadInputChange, collapseAllFolders, activeProjectFilePath, locateActiveFile, toggleChangedOnlyFilter,
      hasExpandedSubfolders,
    },
    refs: {
      get explorerElement() { return tree.refs.explorerElement },
      set explorerElement(value: typeof tree.refs.explorerElement) { tree.refs.explorerElement = value },
      get listElement() { return tree.refs.listElement },
      set listElement(value: typeof tree.refs.listElement) { tree.refs.listElement = value },
      get searchInput() { return tree.refs.searchInput },
      set searchInput(value: typeof tree.refs.searchInput) { tree.refs.searchInput = value },
      get virtualizer() { return tree.refs.virtualizer },
      set virtualizer(value: typeof tree.refs.virtualizer) { tree.refs.virtualizer = value },
      get pendingFocus() { return tree.refs.pendingFocus },
      set pendingFocus(value: typeof tree.refs.pendingFocus) { tree.refs.pendingFocus = value },
      get uploadInputRef() { return mutations.refs.uploadInputRef },
      set uploadInputRef(value: typeof mutations.refs.uploadInputRef) { mutations.refs.uploadInputRef = value },
    }
  }
}

export type FileExplorerPanelController = ReturnType<typeof createFileExplorerPanelController>
