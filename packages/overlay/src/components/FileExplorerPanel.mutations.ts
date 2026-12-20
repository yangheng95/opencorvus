import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { dialogOpeningFocusTarget } from "./ui/Dialog"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { showAppDialog } from "../services/app-dialog"
import {
  copyFileItem, fileEditorReserved, FileEditorAdmissionError, createFileItem, deleteFileItem, moveFileItem,
  openFileEditor, requestFileExplorerFolder, uploadDroppedFiles, type FileCopyResult,
  type FileDeleteResult, type FileMoveResult, type FileNode, type FileRefreshReceipt,
} from "../services/file-workbench"
import { isWindowsPath, normalizeProjectFilePath, projectFileLocation } from "../utils/server-path"
import { localeTag, t } from "../utils/i18n"
import {
  type ExplorerFeedback, type ExplorerSelection, type ExplorerDropStatus, type FileMutationOperation,
  type ExplorerOperationScope, type ExplorerValidation, EXPLORER_SELECTION_MIME, type FileMutationKind,
  type ExplorerOutcome,
} from "./FileExplorerPanel.contract"
import { dragHasFiles, dataTransferFiles } from "./FileExplorerPanel.entries"
import { explorerDirectoryDisplayPath, fileErrorSummary } from "./FileExplorerPanel.feedback"
import type { createExplorerListing } from "./FileExplorerPanel.listing"
import type { createExplorerTreeSelection } from "./FileExplorerPanel.tree-selection"

export function createExplorerMutations(
  listing: ReturnType<typeof createExplorerListing>,
  tree: ReturnType<typeof createExplorerTreeSelection>,
) {
  const {
    directory, isPathOrDescendant, parentPath, normalizeExplorerPath, joinExplorerPath,
    currentOperationScope, ownsExplorerOperation, refreshFileViews, expandedPaths, loadGitStatus,
    refreshActiveDirectoryListings, directoryReadPending, directoryErrors, loadDirectory, setExpandedPaths,
    replacePathPrefix, parentDirectoryPaths, selectionFromNode, clearDirectoryCaches, validateEntryName,
    query, active, deferredQuery, selectionFromRow, validateTransferDestination, copyNameSuggestion,
    observeScope,
  } = listing
  const {
    directoryTarget, draggedItems, contextSelectionFor, isSelected, setSingleSelection, setDraggedItems,
    setDropTargetPath, setDropTargetRowPath, setDropStatus, clearExplorerDrag, folderRevealVisible,
    setSelectedItems, setSelectionAnchorPath, selectedItemList, rows, rowElements, focusRow, clearSelection,
  } = tree

  const [uploadOperation, setUploadOperation] = createSignal<{ token: number; directory: string } | null>(null)
  const [uploadFeedback, setUploadFeedback] = createSignal<ExplorerFeedback | null>(null)
  const [mutationOperation, setMutationOperation] = createSignal<FileMutationOperation | null>(null)
  const [mutationFeedback, setMutationFeedback] = createSignal<ExplorerFeedback | null>(null)
  const [copyPath, setCopyPath] = createSignal<{ text: string; relative: boolean }>()
  const pathClipboard = createClipboardCopy({
    text: () => copyPath()?.text ?? "",
    label: () => t(copyPath()?.relative ? "explorer.copy_relative_path" : "explorer.copy_full_path"),
    diagnosticID: "explorer-path",
  })
  const pathCopyFeedback = () => pathClipboard.copied() || pathClipboard.failure()
  const uploading = createMemo(() => uploadOperation()?.directory === directory())
  let uploadOperationSequence = 0
  let mutationOperationSequence = 0
  let uploadInputRef: HTMLInputElement | undefined
  let uploadInputTargetDir = ""
  let uploadInputScope: ExplorerOperationScope | null = null
  let uploadRequest: AbortController | undefined
  const commandBusy = createMemo(() => fileEditorReserved() || mutationOperation()?.directory === directory())
  const refreshingExplorer = createMemo(() => {
    const operation = mutationOperation()
    return operation?.kind === "refresh" && operation.directory === directory()
  })
  const projectCommandsDisabled = () => !directory() || commandBusy()

  createEffect(() => {
    observeScope()
    setMutationOperation(null)
    setMutationFeedback(null)
    setCopyPath(undefined)
    mutationOperationSequence += 1
  })

  createEffect(() => {
    observeScope()
    active()
    uploadInputTargetDir = ""
    uploadInputScope = null
    onCleanup(() => uploadRequest?.abort())
    setUploadOperation(null)
    setUploadFeedback(null)
  })

  function setMutationValidation(reason: ExplorerValidation): void {
    setMutationFeedback({ kind: "validation", reason })
  }

  function topLevelActionSelections(items: ExplorerSelection[]): ExplorerSelection[] {
    const unique = Array.from(new Map(items.map((item) => [item.path, item])).values())
    return unique.filter(
      (item) =>
        !unique.some((candidate) => candidate.path !== item.path && isPathOrDescendant(item.path, candidate.path)),
    )
  }

  function describeBatchTransfer(action: "copy" | "move", targets: ExplorerSelection[], selectedCount: number) {
    const [first] = targets
    const count = new Intl.NumberFormat(localeTag()).format(targets.length)
    const summary = targets.length === 1 && first
      ? t(`explorer.${action}_message`, { path: filePathLabel(first.path) })
      : t(`explorer.${action}_many_message`, { count })
    return {
      message: targets.length < selectedCount ? `${summary}\n${t("explorer.transfer_includes_children")}` : summary,
      details: targets.length > 1 ? targets.map((item) => filePathLabel(item.path)).join("\n") : undefined,
    }
  }

  function contextTargetDirectory(item: ExplorerSelection | null): string {
    if (item?.source === "listing" && directoryTarget(item.path)) return item.path
    if (item?.source === "search" && item.type === "directory") return item.path
    if (item) return parentPath(item.path)
    return ""
  }

  function canPlaceSelectionsInDirectory(targets: ExplorerSelection[], targetDir: string): boolean {
    return !targets.some(
      (item) => item.type === "directory" && (targetDir === item.path || isPathOrDescendant(targetDir, item.path)),
    )
  }

  function dragTargetStatus(event: DragEvent, targetDir: string): ExplorerDropStatus | null {
    if (dragHasFiles(event)) return "upload"
    const items = draggedItems()
    if (items.length === 0 && !Array.from(event.dataTransfer?.types ?? []).includes(EXPLORER_SELECTION_MIME))
      return null
    return canPlaceSelectionsInDirectory(items, targetDir) ? "move" : "invalid"
  }

  function beginExplorerRowDrag(event: DragEvent, item: ExplorerSelection): void {
    if (commandBusy()) {
      event.preventDefault()
      return
    }
    const targets = topLevelActionSelections(contextSelectionFor(item))
    if (!isSelected(item)) setSingleSelection(item)
    const dragTargets = targets.length > 0 ? targets : [item]
    setDraggedItems(dragTargets)
    event.dataTransfer?.setData(EXPLORER_SELECTION_MIME, JSON.stringify(dragTargets.map((entry) => entry.path)))
    event.dataTransfer?.setData("text/plain", dragTargets.map((entry) => entry.path).join("\n"))
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move"
  }

  function updateExplorerDropTarget(event: DragEvent, targetDirInput: string, rowPath?: string): void {
    const targetDir = normalizeExplorerPath(targetDirInput)
    const status = dragTargetStatus(event, targetDir)
    if (!status) return
    event.preventDefault()
    if (event.dataTransfer)
      event.dataTransfer.dropEffect = status === "upload" ? "copy" : status === "move" ? "move" : "none"
    setDropTargetPath(targetDir)
    setDropTargetRowPath(rowPath ? normalizeExplorerPath(rowPath) : null)
    setDropStatus(status)
  }

  async function moveSelectionsToDirectory(
    targets: ExplorerSelection[],
    targetDir: string,
    scope: ExplorerOperationScope,
    focus?: ReturnType<typeof capturePathMutationFocus>,
  ): Promise<void> {
    if (targets.length === 0) {
      setMutationValidation("selection")
      return
    }
    if (!canPlaceSelectionsInDirectory(targets, targetDir)) {
      setMutationValidation("move-target")
      return
    }
    await runMutation("move", scope, async (ownsOperation, outcome) => {
      const moved: FileMoveResult[] = []
      outcome.completed = moved
      outcome.target = targetDir
      for (const item of targets) {
        if (!ownsOperation()) return
        const nextPath = joinExplorerPath(targetDir, item.name)
        if (nextPath === item.path) {
          outcome.alreadyAtDestination = (outcome.alreadyAtDestination ?? 0) + 1
          continue
        }
        try {
          moved.push(await moveFileItem(item, nextPath, scope))
        } catch (error) {
          recordOperationFailure(outcome, { phase: "member", path: item.path, error })
          break
        }
      }
      const lastCompleted = moved.at(-1)
      if (lastCompleted) {
        outcome.refresh = await applyMoveResults(moved, scope, ownsOperation)
        focus?.restore(lastCompleted.path, outcome.refresh, ownsOperation)
      }
    }, focus?.onSearchFocusReturn)
  }

  async function handleExplorerDrop(event: DragEvent, targetDirInput: string): Promise<void> {
    const scope = currentOperationScope()
    if (!scope || !ownsExplorerOperation(scope)) return
    const targetDir = normalizeExplorerPath(targetDirInput)
    const status = dragTargetStatus(event, targetDir)
    if (!status) return
    event.preventDefault()
    event.stopPropagation()
    try {
      if (status === "upload") {
        await uploadFiles(targetDir, dataTransferFiles(event.dataTransfer), scope)
        return
      }
      if (status === "invalid") {
        setMutationValidation("move-target")
        return
      }
      await moveSelectionsToDirectory(draggedItems(), targetDir, scope)
    } finally {
      if (ownsExplorerOperation(scope)) clearExplorerDrag()
    }
  }

  function openExplorerFile(path: string, options?: { split?: boolean }): void {
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    if (!ownsExplorerOperation(scope)) return
    void openFileEditor(path, scope, undefined, options).catch((error) => {
      if (ownsExplorerOperation(scope)) setMutationFeedback({ kind: "failure", operation: "open", error })
    })
  }

  function copyItemPath(item: ExplorerSelection, relative: boolean) {
    const scope = currentOperationScope()
    if (!scope || !ownsExplorerOperation(scope) || pathClipboard.pending()) return
    const location = projectFileLocation({ directory: scope.directory, path: item.path })
    const text = relative ? normalizeExplorerPath(item.path) :
      isWindowsPath(scope.directory) ? location.replaceAll("/", "\\") : location
    const request = { text, relative }
    setCopyPath(request)
    queueMicrotask(() => {
      if (copyPath() === request && ownsExplorerOperation(scope)) void pathClipboard.copy()
    })
  }

  async function runMutation(
    kind: Exclude<FileMutationKind, "">,
    scope: ExplorerOperationScope,
    fn: (isCurrent: () => boolean, outcome: ExplorerOutcome) => Promise<void>,
    onSearchFocusReturn?: FileMutationOperation["onSearchFocusReturn"],
  ): Promise<void> {
    if (commandBusy() || !ownsExplorerOperation(scope)) return
    const token = ++mutationOperationSequence
    setMutationOperation({ token, kind, directory: scope.directory.trim(), onSearchFocusReturn })
    setMutationFeedback(null)
    const ownsMutationOperation = () => mutationOperation()?.token === token && ownsExplorerOperation(scope)
    const outcome: ExplorerOutcome = { kind: "outcome", operation: kind, completed: [], failures: [], refresh: [] }
    try {
      await fn(ownsMutationOperation, outcome)
    } catch (error) {
      recordOperationFailure(outcome, { phase: "operation", error })
    } finally {
      if (ownsMutationOperation()) {
        if (
          outcome.completed.length > 0 || outcome.alreadyAtDestination || outcome.failures.length > 0 || outcome.refresh.length > 0
        ) {
          setMutationFeedback(outcome)
        }
        setMutationOperation(null)
      }
    }
  }

  function recordOperationFailure(outcome: ExplorerOutcome, failure: ExplorerOutcome["failures"][number]): void {
    outcome.failures.push(failure)
  }

  async function refreshVisibleDirectories(): Promise<void> {
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    await runMutation("refresh", scope, async (_ownsOperation, outcome) => {
      const [refresh] = await Promise.all([
        refreshFileViews(["", ...expandedPaths()], scope),
        loadGitStatus(scope),
      ])
      outcome.refresh = refresh
    })
  }

  function retryRootDirectory(): void {
    setMutationFeedback(null)
    const scope = currentOperationScope()
    if (scope) void refreshActiveDirectoryListings(scope)
  }

  function retryReadFromFeedback(button: HTMLButtonElement, retry: () => unknown): void {
    if (document.activeElement === button) tree.refs.searchInput?.focus({ preventScroll: true })
    void retry()
  }

  function retryDirectoryFailure(path: string, button: HTMLButtonElement): void {
    if (directoryReadPending(path)) return
    const reveal = directoryErrors().get(path)?.reveal
    if (!reveal) {
      retryReadFromFeedback(button, path ? () => loadDirectory(path, { force: true }) : retryRootDirectory)
      return
    }
    const scope = currentOperationScope()
    const authority = scope?.authority
    if (!scope || !authority || !ownsExplorerOperation(scope) || !folderRevealVisible()) return
    const origin = document.activeElement === button ? tree.refs.searchInput ?? button : button
    retryReadFromFeedback(button, () => requestFileExplorerFolder({
      ...scope,
      authority,
      path: reveal.target,
      origin,
    }))
  }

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

  async function createEntry(type: "file" | "directory", targetDirInput?: string): Promise<void> {
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const targetDir = normalizeExplorerPath(targetDirInput ?? contextTargetDirectory(selectedItemList()[0] ?? null))
    const focus = type === "directory" ? capturePathMutationFocus(scope) : undefined
    const operation = type === "file" ? "create-file" : "create-directory"
    await runMutation(operation, scope, async (ownsOperation, outcome) => {
      let node: FileNode | undefined
      const result = await showAppDialog({
        kind: `file-${type}-create`,
        title: type === "file" ? t("explorer.new_file") : t("explorer.new_folder"),
        message: t("explorer.create_in", { target: explorerDirectoryDisplayPath(targetDir) }),
        input: true,
        inputLabel: type === "file" ? t("explorer.file_name") : t("explorer.folder_name"),
        inputPlaceholder: type === "file" ? t("explorer.file_name_placeholder") : t("explorer.folder_name_placeholder"),
        inputRequired: true,
        inputRequiredMessage: t("explorer.entry_name_only"),
        validateInput: (value) => validateEntryName(value, scope),
        okLabel: type === "file" ? t("explorer.create_file") : t("explorer.create_folder"),
        cancel: true,
        returnFocusTarget: focus?.returnFocusTarget,
        confirmErrorSummary: (error) => fileErrorSummary(error, operation),
        onConfirm: async (value) => {
          if (!ownsOperation()) return
          node = await createFileItem({
            path: joinExplorerPath(targetDir, value ?? ""),
            type,
            content: type === "file" ? "" : undefined,
          }, scope)
          outcome.completed.push(node)
        },
      })
      if (!result.confirmed || !node || !ownsOperation()) return
      const parent = parentPath(node.path)
      setExpandedPaths((prev) => new Set([...prev, parent]))
      clearDirectoryCaches([parent])
      setSingleSelection(selectionFromNode(node))
      outcome.refresh = await refreshFileViews([parent], scope)
      if (!ownsOperation()) return
      focus?.restore(node.path, outcome.refresh, ownsOperation)
      if (type === "file") {
        try {
          const opened = await openFileEditor(node.path, scope)
          outcome.postOpen = { path: node.path, status: opened ? "opened" : "stopped" }
        } catch (error) {
          outcome.postOpen = { path: node.path, status: "failed", error }
        }
      }
    }, focus?.onSearchFocusReturn)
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
    }
  }

  async function transferItem(operation: "rename" | "move", item: ExplorerSelection | null): Promise<void> {
    if (!item) {
      setMutationValidation("selection")
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    const renaming = operation === "rename"
    await runMutation(operation, scope, async (ownsOperation, outcome) => {
      let receipt: FileMoveResult | undefined
      const result = await showAppDialog({
        kind: `file-${operation}`,
        title: t(`explorer.${operation}`),
        message: t(`explorer.${operation}_message`, { path: filePathLabel(item.path) }),
        input: true,
        inputLabel: t(renaming ? "explorer.new_name" : "explorer.destination_path"),
        inputValue: renaming ? item.name : item.path,
        inputRequired: true,
        inputRequiredMessage: t(renaming ? "explorer.entry_name_only" : "explorer.name_required"),
        validateInput: (value) => {
          if (renaming) return validateEntryName(value, scope)
          const error = validateTransferDestination(value, scope)
          if (error) return error
          if (!normalizeProjectFilePath(value, scope.directory)) return t("explorer.name_required")
        },
        okLabel: t(`explorer.${operation}`),
        cancel: true,
        returnFocusTarget: focus.returnFocusTarget,
        confirmErrorSummary: (error) => fileErrorSummary(error, operation),
        onConfirm: async (value) => {
          if (!ownsOperation()) return
          const input = value ?? ""
          const nextPath = renaming ? joinExplorerPath(parentPath(item.path), input) : input
          const destination = normalizeProjectFilePath(nextPath, scope.directory)
          if (destination === item.path) {
            if (!renaming) {
              outcome.target = parentPath(item.path)
              outcome.alreadyAtDestination = 1
            }
            return
          }
          try {
            receipt = await moveFileItem(item, renaming ? nextPath : destination, scope)
          } catch (error) {
            if (!ownsOperation()) return
            if (!(error instanceof FileEditorAdmissionError) || error.reason !== "cancelled") throw error
            recordOperationFailure(outcome, { phase: "member", path: item.path, error })
            return
          }
          outcome.completed.push(receipt)
        },
      })
      if (!result.confirmed || !receipt || !ownsOperation()) return
      outcome.refresh = await applyMoveResults([receipt], scope, ownsOperation)
      focus.restore(receipt.path, outcome.refresh, ownsOperation)
    }, focus.onSearchFocusReturn)
  }

  async function moveItems(items: ExplorerSelection[]): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    if (items.length === 1) {
      await transferItem("move", items[0] ?? null)
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    const targets = topLevelActionSelections(items)
    const result = await showAppDialog({
      kind: "file-move-many",
      title: t("explorer.move"),
      ...describeBatchTransfer("move", targets, items.length),
      input: true,
      inputLabel: t("explorer.destination_directory"),
      inputPlaceholder: "src",
      inputRequired: true,
      inputRequiredMessage: t("explorer.name_required"),
      validateInput: (value) => validateTransferDestination(value, scope),
      okLabel: t("explorer.move"),
      cancel: true,
      returnFocusTarget: focus.returnFocusTarget,
    })
    if (!result.confirmed) return
    if (!ownsExplorerOperation(scope)) return
    const targetDirInput = String(result.value || "")
    if (!targetDirInput.trim()) {
      setMutationValidation("name")
      return
    }
    const targetDir = normalizeExplorerPath(targetDirInput)
    await moveSelectionsToDirectory(targets, targetDir, scope, focus)
  }

  async function copySelectionsToDirectory(
    targets: ExplorerSelection[],
    targetDir: string,
    scope: ExplorerOperationScope,
    focus: ReturnType<typeof capturePathMutationFocus>,
  ): Promise<void> {
    if (!canPlaceSelectionsInDirectory(targets, targetDir)) {
      setMutationValidation("copy-target")
      return
    }
    await runMutation("copy", scope, async (ownsOperation, outcome) => {
      const copied: FileCopyResult[] = []
      outcome.completed = copied
      outcome.target = targetDir
      for (const item of targets) {
        if (!ownsOperation()) return
        const nextPath = joinExplorerPath(targetDir, item.name)
        try {
          copied.push(await copyFileItem(item.path, nextPath, scope))
        } catch (error) {
          recordOperationFailure(outcome, { phase: "member", path: item.path, error })
          break
        }
      }
      const lastCompleted = copied.at(-1)
      if (lastCompleted) {
        outcome.refresh = await applyCopyResults(copied, scope, ownsOperation)
        focus.restore(lastCompleted.path, outcome.refresh, ownsOperation)
      }
    }, focus.onSearchFocusReturn)
  }

  async function copyItem(item: ExplorerSelection | null): Promise<void> {
    if (!item) {
      setMutationValidation("selection")
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    await runMutation("copy", scope, async (ownsOperation, outcome) => {
      let receipt: FileCopyResult | undefined
      const result = await showAppDialog({
        kind: "file-copy",
        title: t("explorer.copy"),
        message: t("explorer.copy_message", { path: filePathLabel(item.path) }),
        input: true,
        inputLabel: t("explorer.destination_path"),
        inputValue: joinExplorerPath(parentPath(item.path), copyNameSuggestion(item.path)),
        inputRequired: true,
        inputRequiredMessage: t("explorer.name_required"),
        validateInput: (value) => {
          const error = validateTransferDestination(value, scope)
          if (error) return error
          const destination = normalizeProjectFilePath(value, scope.directory)
          if (!destination) return t("explorer.name_required")
          if (item.type === "directory" && isPathOrDescendant(destination, item.path)) return t("explorer.copy_invalid")
        },
        okLabel: t("explorer.copy"),
        cancel: true,
        returnFocusTarget: focus.returnFocusTarget,
        confirmErrorSummary: (error) => fileErrorSummary(error, "copy"),
        onConfirm: async (value) => {
          if (!ownsOperation()) return
          const destination = normalizeProjectFilePath(value ?? "", scope.directory)
          receipt = await copyFileItem(item.path, destination, scope)
          outcome.completed.push(receipt)
        },
      })
      if (!result.confirmed || !receipt || !ownsOperation()) return
      outcome.refresh = await applyCopyResults([receipt], scope, ownsOperation)
      focus.restore(receipt.path, outcome.refresh, ownsOperation)
    }, focus.onSearchFocusReturn)
  }

  async function copyItems(items: ExplorerSelection[]): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    if (items.length === 1) {
      await copyItem(items[0] ?? null)
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const focus = capturePathMutationFocus(scope)
    const targets = topLevelActionSelections(items)
    const result = await showAppDialog({
      kind: "file-copy-many",
      title: t("explorer.copy"),
      ...describeBatchTransfer("copy", targets, items.length),
      input: true,
      inputLabel: t("explorer.destination_directory"),
      inputPlaceholder: "src",
      inputRequired: true,
      inputRequiredMessage: t("explorer.name_required"),
      validateInput: (value) => validateTransferDestination(value, scope),
      okLabel: t("explorer.copy"),
      cancel: true,
      returnFocusTarget: focus.returnFocusTarget,
    })
    if (!result.confirmed) return
    if (!ownsExplorerOperation(scope)) return
    const targetDirInput = String(result.value || "")
    if (!targetDirInput.trim()) {
      setMutationValidation("name")
      return
    }
    const targetDir = normalizeExplorerPath(targetDirInput)
    await copySelectionsToDirectory(targets, targetDir, scope, focus)
  }

  async function deleteItems(items: ExplorerSelection[], capturedScope?: ExplorerOperationScope): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    const scope = capturedScope ?? currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const targets = topLevelActionSelections(items)
    await runMutation("delete", scope, async (ownsOperation, outcome) => {
      const deleted: FileDeleteResult[] = []
      outcome.completed = deleted
      for (const item of targets) {
        if (!ownsOperation()) return
        try {
          deleted.push(await deleteFileItem(item, scope))
        } catch (error) {
          recordOperationFailure(outcome, { phase: "member", path: item.path, error })
          break
        }
      }
      if (deleted.length > 0)
        outcome.refresh = await applyDeleteResults(
          deleted.map((result) => normalizeExplorerPath(result.path)),
          scope,
          ownsOperation,
        )
    })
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

  async function confirmDeleteItems(items: ExplorerSelection[]): Promise<void> {
    if (items.length === 0) {
      setMutationValidation("selection")
      return
    }
    const scope = currentOperationScope()
    if (!scope) {
      setMutationValidation("directory")
      return
    }
    const result = await showAppDialog({
      kind: "file-delete",
      title: t("explorer.delete"),
      message:
        items.length === 1
          ? t("explorer.delete_message", { path: filePathLabel(items[0]?.path ?? "") })
          : t("explorer.delete_many_message", { count: items.length }),
      okLabel: t("explorer.confirm_delete"),
      okTone: "danger",
      cancel: true,
    })
    if (!result.confirmed) return
    if (!ownsExplorerOperation(scope)) return
    await deleteItems(items, scope)
  }

  function openUploadPicker(targetDirInput: string): void {
    const scope = currentOperationScope()
    if (!scope) {
      setUploadFeedback({ kind: "validation", reason: "directory" })
      return
    }
    if (!uploadInputRef) throw new Error("file upload input is not mounted")
    uploadInputTargetDir = normalizeExplorerPath(targetDirInput)
    uploadInputScope = scope
    uploadInputRef.value = ""
    uploadInputRef.click()
  }

  async function uploadFiles(
    targetDirInput: string,
    files: File[],
    capturedScope?: ExplorerOperationScope,
  ): Promise<void> {
    const scope = capturedScope ?? currentOperationScope()
    if (!scope) {
      setUploadFeedback({ kind: "validation", reason: "directory" })
      return
    }
    if (!ownsExplorerOperation(scope) || fileEditorReserved()) return
    const targetDir = normalizeExplorerPath(targetDirInput)
    if (files.length === 0) return
    uploadRequest?.abort()
    const controller = uploadRequest = new AbortController()
    const uploadToken = ++uploadOperationSequence
    const ownsUploadOperation = () => uploadOperation()?.token === uploadToken && ownsExplorerOperation(scope)
    setUploadOperation({ token: uploadToken, directory: scope.directory.trim() })
    setUploadFeedback(null)
    const outcome: ExplorerOutcome = {
      kind: "outcome",
      operation: "upload",
      completed: [],
      target: targetDir,
      failures: [],
      refresh: [],
    }
    try {
      const uploaded = await uploadDroppedFiles(targetDir, files, scope, controller.signal, () => {
        if (!ownsUploadOperation()) throw new DOMException("Upload scope retired", "AbortError")
      })
      outcome.completed = uploaded
      if (!ownsUploadOperation()) return
      setExpandedPaths((prev) => new Set([...prev, targetDir]))
      outcome.refresh = await refreshFileViews([targetDir], scope)
    } catch (error) {
      recordOperationFailure(outcome, { phase: "operation", error })
    } finally {
      if (uploadRequest === controller) uploadRequest = undefined
      if (ownsUploadOperation()) {
        setUploadFeedback(outcome)
        setUploadOperation(null)
      }
    }
  }

  async function handleUploadInputChange(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    const targetDir = uploadInputTargetDir
    const scope = uploadInputScope
    uploadInputTargetDir = ""
    uploadInputScope = null
    input.value = ""
    if (scope) await uploadFiles(targetDir, files, scope)
  }

  function onSearchFocusReturn(origin: HTMLElement, target: HTMLInputElement) {
    mutationOperation()?.onSearchFocusReturn?.(origin, target)
  }

  const refs = {
    get uploadInputRef() { return uploadInputRef },
    set uploadInputRef(value: typeof uploadInputRef) { uploadInputRef = value },
  }

  return {
    uploadFeedback, mutationFeedback, pathClipboard, pathCopyFeedback, uploading, commandBusy,
    refreshingExplorer, projectCommandsDisabled, contextTargetDirectory, beginExplorerRowDrag,
    updateExplorerDropTarget, handleExplorerDrop, openExplorerFile, copyItemPath, refreshVisibleDirectories,
    retryReadFromFeedback, retryDirectoryFailure, createEntry, transferItem, moveItems, copyItems,
    confirmDeleteItems, openUploadPicker, handleUploadInputChange, onSearchFocusReturn, refs,
  }
}
