import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { showAppDialog } from "../services/app-dialog"
import {
  approveDestructiveDeleteTabs, copyFileItem, deleteFileItem, dirtyOpenFileTabsMatchingTargets,
  FileMutationUnconfirmedError, type FileCopyResult, type FileDeleteResult,
} from "../services/file-workbench"
import { normalizeProjectFilePath } from "../utils/server-path"
import { localeTag, t } from "../utils/i18n"
import type {
  ExplorerSelection, ExplorerOperationScope, ExplorerOutcome, ExplorerValidation, FileMutationOperation,
} from "./FileExplorerPanel.contract"
import { fileErrorSummary } from "./FileExplorerPanel.feedback"
import type { createExplorerListing } from "./FileExplorerPanel.listing"
import type { createMutationResults } from "./FileExplorerPanel.mutation-results"

interface CopyDeleteActions {
  runMutation(
    kind: "copy" | "delete",
    scope: ExplorerOperationScope,
    fn: (isCurrent: () => boolean, outcome: ExplorerOutcome) => Promise<void>,
    onSearchFocusReturn?: FileMutationOperation["onSearchFocusReturn"],
  ): Promise<void>
  setMutationValidation(reason: ExplorerValidation): void
  topLevelActionSelections(items: ExplorerSelection[]): ExplorerSelection[]
  describeBatchTransfer(action: "copy", targets: ExplorerSelection[], count: number): { message: string; details?: string }
  canPlaceSelectionsInDirectory(targets: ExplorerSelection[], directory: string): boolean
  recordOperationFailure(outcome: ExplorerOutcome, failure: ExplorerOutcome["failures"][number]): void
}

export function createExplorerCopyDelete(
  listing: ReturnType<typeof createExplorerListing>,
  results: ReturnType<typeof createMutationResults>,
  actions: CopyDeleteActions,
) {
  const {
    currentOperationScope, joinExplorerPath, parentPath, copyNameSuggestion, clearDirectoryCaches, refreshFileViews,
    validateTransferDestination, isPathOrDescendant, normalizeExplorerPath,
  } = listing
  const { applyCopyResults, applyDeleteResults, capturePathMutationFocus, captureDeleteFallbackPaths } = results
  const {
    runMutation, setMutationValidation, topLevelActionSelections, describeBatchTransfer,
    canPlaceSelectionsInDirectory, recordOperationFailure,
  } = actions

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
          try {
            receipt = await copyFileItem(item.path, destination, scope)
          } catch (error) {
            if (error instanceof FileMutationUnconfirmedError && ownsOperation()) {
              const refreshDirs = Array.from(new Set([parentPath(item.path), parentPath(destination)]))
              clearDirectoryCaches(refreshDirs)
              void refreshFileViews(refreshDirs, scope)
            }
            throw error
          }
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
    await runMutation("copy", scope, async (ownsOperation, outcome) => {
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
      if (!result.confirmed || !ownsOperation()) return
      const targetDirInput = String(result.value || "")
      if (!targetDirInput.trim()) {
        setMutationValidation("name")
        return
      }
      const targetDir = normalizeExplorerPath(targetDirInput)
      if (!canPlaceSelectionsInDirectory(targets, targetDir)) {
        setMutationValidation("copy-target")
        return
      }
      const copied: FileCopyResult[] = []
      outcome.completed = copied
      outcome.target = targetDir
      const unconfirmedCopyDirs = new Set<string>()
      for (const item of targets) {
        if (!ownsOperation()) return
        const nextPath = joinExplorerPath(targetDir, item.name)
        try {
          copied.push(await copyFileItem(item.path, nextPath, scope))
        } catch (error) {
          recordOperationFailure(outcome, { phase: "member", path: item.path, error })
          if (error instanceof FileMutationUnconfirmedError) {
            unconfirmedCopyDirs.add(parentPath(item.path))
            unconfirmedCopyDirs.add(targetDir)
          }
          break
        }
      }
      const lastCompleted = copied.at(-1)
      if (lastCompleted) {
        outcome.refresh = await applyCopyResults(copied, scope, ownsOperation)
        focus.restore(lastCompleted.path, outcome.refresh, ownsOperation)
      } else if (unconfirmedCopyDirs.size > 0 && ownsOperation()) {
        const refreshDirs = Array.from(unconfirmedCopyDirs)
        clearDirectoryCaches(refreshDirs)
        outcome.refresh = await refreshFileViews(refreshDirs, scope)
      }
    }, focus.onSearchFocusReturn)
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
    const targets = topLevelActionSelections(items)
    const focus = capturePathMutationFocus(scope)
    const fallbackPaths = captureDeleteFallbackPaths(targets.map((item) => item.path))
    await runMutation("delete", scope, async (ownsOperation, outcome) => {
      const dirtyTabs = dirtyOpenFileTabsMatchingTargets(targets, scope.directory)
      const hasDirty = dirtyTabs.length > 0
      const formattedCount = new Intl.NumberFormat(localeTag()).format(items.length)
      const formattedDirtyCount = new Intl.NumberFormat(localeTag()).format(dirtyTabs.length)
      const message =
        items.length === 1
          ? hasDirty
            ? t("explorer.delete_dirty_message", { path: filePathLabel(items[0]?.path ?? "") })
            : t("explorer.delete_message", { path: filePathLabel(items[0]?.path ?? "") })
          : hasDirty
            ? t("explorer.delete_many_dirty_message", { count: formattedCount, dirtyCount: formattedDirtyCount })
            : t("explorer.delete_many_message", { count: formattedCount })
      const result = await showAppDialog({
        kind: "file-delete",
        title: t("explorer.delete"),
        message,
        okLabel: hasDirty ? t("explorer.confirm_delete_discard") : t("explorer.confirm_delete"),
        okTone: "danger",
        cancel: true,
        returnFocusTarget: focus.returnFocusTarget,
      })
      if (!result.confirmed || !ownsOperation()) return
      const releaseDeleteApproval =
        dirtyTabs.length > 0
          ? approveDestructiveDeleteTabs(
              dirtyTabs.map((tab) => tab.id),
              scope.authority,
            )
          : undefined
      const deleted: FileDeleteResult[] = []
      const unconfirmedDeleteParents = new Set<string>()
      outcome.completed = deleted
      try {
        for (const item of targets) {
          if (!ownsOperation()) return
          try {
            deleted.push(await deleteFileItem(item, scope))
          } catch (error) {
            recordOperationFailure(outcome, { phase: "member", path: item.path, error })
            if (error instanceof FileMutationUnconfirmedError) {
              unconfirmedDeleteParents.add(parentPath(item.path))
            }
            break
          }
        }
      } finally {
        releaseDeleteApproval?.()
      }
      if (deleted.length > 0) {
        outcome.refresh = await applyDeleteResults(
          deleted.map((entry) => normalizeExplorerPath(entry.path)),
          scope,
          ownsOperation,
        )
        focus.restoreAfterDelete(fallbackPaths, ownsOperation)
      } else if (unconfirmedDeleteParents.size > 0 && ownsOperation()) {
        const refreshDirs = Array.from(unconfirmedDeleteParents)
        clearDirectoryCaches(refreshDirs)
        outcome.refresh = await refreshFileViews(refreshDirs, scope)
      }
    }, focus.onSearchFocusReturn)
  }

  return { copyItems, confirmDeleteItems }
}
