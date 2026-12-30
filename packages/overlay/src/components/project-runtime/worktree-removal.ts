import { boardStore, loadBoard } from "../../store/board"
import { captureApiAuthority, type ApiAuthority } from "../../services/api"
import { localeTag, t } from "../../utils/i18n"
import { AppLog } from "../../utils/log"
import {
  confirmedWorktreeTargets, type managedWorktreeInventory, worktreeFailureSummary, type createWorktreeCleanupHistory,
  parseWorktreeDirtyConflict, parseWorktreeUnmergedConflict, type WorktreeRemovalConfirmation,
  type ProjectWorktreeInfo,
} from "../../services/worktree"
import { showAppDialog } from "../../services/app-dialog"
import { formatErrorDetails } from "../../services/diagnostics"
import { loadMeta } from "../../services/meta"
import { errorMessage } from "./model"

/** Pick the nearest surviving removable worktree row after deleting one or more rows. */
export function selectFallbackWorktreeOccurrenceID(
  items: readonly Pick<ProjectWorktreeInfo, "occurrenceID" | "removable">[],
  removedOccurrenceIDs: ReadonlySet<string>,
): string | undefined {
  let firstRemovedIndex = -1
  for (let i = 0; i < items.length; i++) {
    if (removedOccurrenceIDs.has(items[i]!.occurrenceID)) {
      firstRemovedIndex = i
      break
    }
  }
  if (firstRemovedIndex < 0) return items.find((item) => item.removable)?.occurrenceID
  for (let i = firstRemovedIndex + 1; i < items.length; i++) {
    const candidate = items[i]!
    if (candidate.removable && !removedOccurrenceIDs.has(candidate.occurrenceID)) return candidate.occurrenceID
  }
  for (let i = firstRemovedIndex - 1; i >= 0; i--) {
    const candidate = items[i]!
    if (candidate.removable && !removedOccurrenceIDs.has(candidate.occurrenceID)) return candidate.occurrenceID
  }
  return undefined
}

function shouldRestoreLostWorktreeFocus(): boolean {
  const active = document.activeElement
  return !active || active === document.body || active === document.documentElement || !active.isConnected
}

export function createWorktreeRemoval(input: {
  dir: () => string
  ownsProject: (authority: ApiAuthority, directory: string, selectionEpoch: number) => boolean
  openRuntimePanel: () => void
  worktreeDirectory: () => string
  gitMetadataFresh: () => boolean
  gitReadFailure: () => { cause: unknown } | null
  worktreeRead: () => { failure?: { cause: unknown } }
  ownsWorktreeOperation: (directory: string, authority: ApiAuthority, selectionEpoch: number) => boolean
  bulkDeleteBusyFor: (directory: string) => boolean
  setDeleting: (directories: string[], deleting: boolean) => void
  deletingWorktrees: () => ReadonlySet<string>
  setOperationError: (error: { message: string; details?: string } | null) => void
  setWorktrees: (update: (items: ProjectWorktreeInfo[]) => ProjectWorktreeInfo[]) => void
  cleanup: ReturnType<typeof createWorktreeCleanupHistory>
  inventory: () => ReturnType<typeof managedWorktreeInventory>
  canDeleteAll: () => boolean
  syncWorktrees: (options: { requireFresh: boolean; authority: ApiAuthority; selectionEpoch: number }) => Promise<void>
  worktreeRefresh: () => Promise<void> | undefined
  bulkDeleteOperationDirectory: () => string
  setBulkDeleteOperationDirectory: (directory: string) => void
  returnFocusTarget?: () => HTMLElement | undefined
  restoreWorktreeFocus?: (target: {
    projectDirectory: string
    occurrenceID?: string
    bulk?: boolean
    postDelete?: boolean
    authority: ApiAuthority
    selectionEpoch: number
  }) => void
}) {
  const {
    dir, ownsProject, openRuntimePanel, worktreeDirectory, gitMetadataFresh, gitReadFailure, worktreeRead,
    ownsWorktreeOperation, bulkDeleteBusyFor, setDeleting, deletingWorktrees, setOperationError, setWorktrees,
    cleanup, inventory, canDeleteAll, syncWorktrees,
    bulkDeleteOperationDirectory, setBulkDeleteOperationDirectory, returnFocusTarget, restoreWorktreeFocus,
  } = input

  async function verifyConfirmedRemoval(
    targets: readonly ProjectWorktreeInfo[], directory: string, authority: ApiAuthority, selectionEpoch: number,
  ): Promise<boolean> {
    const owns = () => ownsWorktreeOperation(directory, authority, selectionEpoch)
    if (!owns()) return false
    try {
      // Join the scoped metadata read, including a successor that superseded it while waiting.
      const awaitMetadata = async () => {
        while (owns() && !gitMetadataFresh()) {
          await loadMeta(directory, authority, { joinPending: true })
          if (!boardStore.vcsLoading) break
        }
      }
      await awaitMetadata()
      if (!owns()) return false
      await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
      while (owns()) {
        const refresh = input.worktreeRefresh()
        if (refresh) await refresh
        else if (!boardStore.vcsLoading) break
        else await awaitMetadata()
      }
      if (!owns()) return false
      if (!gitMetadataFresh() || worktreeRead().failure) {
        throw worktreeRead().failure?.cause ?? gitReadFailure()?.cause ?? new Error("Git metadata unavailable")
      }
      const state = confirmedWorktreeTargets(targets, inventory().visible)
      if (state === "ready") return true
      setOperationError({ message: t(state === "locked" ? "worktree.in_use" : "worktree.refresh") })
    } catch (cause) {
      if (!owns()) return false
      setOperationError({ message: t("worktree.read_failed"), details: formatErrorDetails(cause) })
    }
    openRuntimePanel()
    return false
  }

  async function removeWorktree(item: ProjectWorktreeInfo, event: MouseEvent): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    event.stopPropagation()
    const projectDirectory = worktreeDirectory() || dir().trim()
    if (
      !gitMetadataFresh() ||
      !item.removable ||
      deletingWorktrees().has(item.directory) ||
      bulkDeleteBusyFor(projectDirectory)
    )
      return
    if (!projectDirectory) return
    const fallbackOccurrenceID = selectFallbackWorktreeOccurrenceID(
      inventory().visible,
      new Set([item.occurrenceID]),
    )
    const confirmed = await showAppDialog({
      title: t("worktree.delete"),
      message: t("worktree.delete_confirm", { path: item.directory }),
      cancel: true,
      okLabel: t("common.delete"),
      okTone: "danger",
      returnFocusTarget: () => (ownsProject(authority, projectDirectory, selectionEpoch) ? returnFocusTarget?.() ?? null : null),
    })
    if (!confirmed.confirmed) {
      restoreWorktreeFocus?.({ projectDirectory, occurrenceID: item.occurrenceID, authority, selectionEpoch })
      return
    }
    if (shouldRestoreLostWorktreeFocus()) {
      restoreWorktreeFocus?.({
        projectDirectory,
        occurrenceID: fallbackOccurrenceID,
        postDelete: true,
        authority,
        selectionEpoch,
      })
    }
    if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
    if (deletingWorktrees().has(item.directory) || bulkDeleteBusyFor(projectDirectory)) return
    setDeleting([item.directory], true)
    setOperationError(null)
    try {
      try {
        if (!await verifyConfirmedRemoval([item], projectDirectory, authority, selectionEpoch) ||
          !ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        const confirmation: WorktreeRemovalConfirmation = {}
        let warning = false
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            warning = await cleanup.remove(projectDirectory, item, authority, undefined, confirmation)
            break
          } catch (err) {
            if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
            const dirtyConflict = parseWorktreeDirtyConflict(err)
            if (dirtyConflict && dirtyConflict.dirtyDigest !== confirmation.forceDirtyDigest) {
              const previewPaths = dirtyConflict.dirtyPaths.slice(0, 8).join("\n")
              const detailLines = [
                t("vcs.dirty"),
                dirtyConflict.directory,
                previewPaths ? `${previewPaths}${dirtyConflict.truncated ? "\n…" : ""}` : "",
              ].filter(Boolean)
              const forceConfirm = await showAppDialog({
                title: t("worktree.delete"),
                kind: "warning",
                message: detailLines.join("\n\n"),
                cancel: true,
                okLabel: t("common.delete"),
                okTone: "danger",
                returnFocusTarget: () =>
                  ownsProject(authority, projectDirectory, selectionEpoch) ? returnFocusTarget?.() ?? null : null,
              })
              if (!forceConfirm.confirmed || !ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) {
                restoreWorktreeFocus?.({ projectDirectory, occurrenceID: item.occurrenceID, authority, selectionEpoch })
                return
              }
              confirmation.forceDirtyDigest = dirtyConflict.dirtyDigest
              continue
            }
            const unmergedConflict = parseWorktreeUnmergedConflict(err)
            if (unmergedConflict && unmergedConflict.forceUnmergedDigest !== confirmation.forceUnmergedDigest) {
              const forceConfirm = await showAppDialog({
                title: t("worktree.delete"),
                kind: "warning",
                message: `${unmergedConflict.branch} -> ${unmergedConflict.primaryBranch}\n\n${unmergedConflict.message || unmergedConflict.directory}`,
                cancel: true,
                okLabel: t("common.delete"),
                okTone: "danger",
                returnFocusTarget: () =>
                  ownsProject(authority, projectDirectory, selectionEpoch) ? returnFocusTarget?.() ?? null : null,
              })
              if (!forceConfirm.confirmed || !ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) {
                restoreWorktreeFocus?.({ projectDirectory, occurrenceID: item.occurrenceID, authority, selectionEpoch })
                return
              }
              confirmation.forceUnmergedDigest = unmergedConflict.forceUnmergedDigest
              continue
            }
            throw err
          }
        }
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        if (warning) openRuntimePanel()
        setWorktrees((current) => current.filter((candidate) => candidate.occurrenceID !== item.occurrenceID))
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        const message = worktreeFailureSummary(err, item.directory)
        setOperationError({
          message: t("worktree.delete_failed", { error: message }),
          details: [item.directory, formatErrorDetails(err)].join("\n"),
        })
        openRuntimePanel()
        AppLog.error("ui", "Failed to delete project worktree", { directory: item.directory, error: errorMessage(err) })
        return
      }
      try {
        await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        await loadBoard({ requireFresh: true, authority })
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        if (shouldRestoreLostWorktreeFocus()) {
          restoreWorktreeFocus?.({
            projectDirectory,
            occurrenceID: fallbackOccurrenceID,
            postDelete: true,
            authority,
            selectionEpoch,
          })
        }
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        setOperationError({
          message: t("worktree.delete_reload_failed", { error: t("worktree.read_failed") }),
          details: formatErrorDetails(err),
        })
        openRuntimePanel()
        AppLog.error("ui", "Failed to reload project worktree state after delete", {
          directory: item.directory,
          error: errorMessage(err),
        })
      }
    } finally {
      if (ownsProject(authority, projectDirectory, selectionEpoch)) setDeleting([item.directory], false)
    }
  }

  async function deleteAllWorktrees(event: MouseEvent): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    event.stopPropagation()
    const { removable: targets, lockedCount } = inventory()
    const projectDirectory = worktreeDirectory() || dir().trim()
    if (!gitMetadataFresh() || !targets.length || !projectDirectory || !canDeleteAll()) return
    const isSingle = targets.length === 1
    const title = isSingle ? t("worktree.delete") : t("worktree.delete_all")
    const message = isSingle
      ? lockedCount > 0
        ? t("worktree.delete_confirm_with_locked", {
            path: targets[0]!.directory,
            lockedCount: lockedCount.toLocaleString(localeTag()),
          })
        : t("worktree.delete_confirm", { path: targets[0]!.directory })
      : lockedCount > 0
        ? t("worktree.delete_all_confirm_with_locked", {
            count: targets.length.toLocaleString(localeTag()),
            lockedCount: lockedCount.toLocaleString(localeTag()),
          })
        : t("worktree.delete_all_confirm", { count: targets.length.toLocaleString(localeTag()) })
    const confirmed = await showAppDialog({
      title,
      message,
      cancel: true,
      okLabel: t("common.delete"),
      okTone: "danger",
      returnFocusTarget: () => (ownsProject(authority, projectDirectory, selectionEpoch) ? returnFocusTarget?.() ?? null : null),
    })
    if (!confirmed.confirmed) {
      restoreWorktreeFocus?.({ projectDirectory, bulk: true, authority, selectionEpoch })
      return
    }
    if (shouldRestoreLostWorktreeFocus()) {
      restoreWorktreeFocus?.({
        projectDirectory,
        bulk: true,
        postDelete: true,
        authority,
        selectionEpoch,
      })
    }
    if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
    const directories = targets.map((item) => item.directory)
    if (bulkDeleteBusyFor(projectDirectory) || directories.some((directory) => deletingWorktrees().has(directory))) return
    setBulkDeleteOperationDirectory(projectDirectory)
    setDeleting(directories, true)
    setOperationError(null)
    try {
      try {
        const owns = () => ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)
        if (!await verifyConfirmedRemoval(targets, projectDirectory, authority, selectionEpoch) || !owns()) return
        const warning = await cleanup.remove(projectDirectory, targets, authority, owns)
        if (warning && owns()) openRuntimePanel()
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        const message = worktreeFailureSummary(err)
        let details = formatErrorDetails(err)
        try {
          await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
        } catch (syncErr) {
          if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
          details += "\n\n" + formatErrorDetails(syncErr)
          AppLog.error("ui", "Failed to reload project worktrees after cleanup failure", {
            directories,
            error: errorMessage(syncErr),
          })
        }
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        setOperationError({ message: t("worktree.delete_all_failed", { error: message }), details })
        openRuntimePanel()
        AppLog.error("ui", "Failed to delete all removable project worktrees", { directories, error: errorMessage(err) })
        return
      }
      try {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        setWorktrees((current) =>
          current.filter((candidate) => !targets.some((target) => target.occurrenceID === candidate.occurrenceID)),
        )
        await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        await loadBoard({ requireFresh: true, authority })
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        if (shouldRestoreLostWorktreeFocus()) {
          restoreWorktreeFocus?.({
            projectDirectory,
            bulk: true,
            postDelete: true,
            authority,
            selectionEpoch,
          })
        }
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        setOperationError({
          message: t("worktree.delete_all_reload_failed", { error: t("worktree.read_failed") }),
          details: formatErrorDetails(err),
        })
        openRuntimePanel()
        AppLog.error("ui", "Failed to reload project worktree state after cleanup", {
          directories,
          error: errorMessage(err),
        })
      }
    } finally {
      if (ownsProject(authority, projectDirectory, selectionEpoch)) setDeleting(directories, false)
      if (
        ownsProject(authority, projectDirectory, selectionEpoch) &&
        bulkDeleteOperationDirectory() === projectDirectory
      )
        setBulkDeleteOperationDirectory("")
    }
  }

  return { removeWorktree, deleteAllWorktrees }
}
