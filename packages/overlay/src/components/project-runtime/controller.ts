import { createEffect, onCleanup, untrack } from "solid-js"
import { boardStore } from "../../store/board"
import { captureApiAuthority } from "../../services/api"
import { appStore } from "../../store/app"
import { invalidateVcsBranches, loadMeta } from "../../services/meta"
import { projectDirectoryKey } from "../../utils/project-directory"
import { subscribeWorkLedgerChanges } from "../../services/sse"
import { settingsStore } from "../../store/settings"
import { rightDockOpen } from "../../store/right-dock"
import {
  RUNTIME_PANEL_IDLE_WARM_DELAY_MS,
  RUNTIME_PROJECTION_FRESH_MS,
  type ProjectRuntimeStatusPanelProps,
} from "./model"
import { createRuntimeOperations } from "./runtime-operations"

export function createProjectRuntimeStatusPanelController(props: ProjectRuntimeStatusPanelProps) {
  const {
    runtimeState, freshness, isDisposed, ownsProject, panelWarm, setPanelWarm, pendingFileMetadata,
    setPendingFileMetadata, environment, showingGitMetadata, pendingWorktreeRefresh, metadataCurrent, projections,
    prewarmVcsBranches, branches, matchesWorktreeProject, syncWorktrees, clearWorktreeProjection,
  } = createRuntimeOperations(props)
  const {
    dir, setLocalMenuOpen, gitBusy, runtimePanelOpen, worktrees, worktreeDirectory, worktreeRead, pathReadFailure,
    gitReadFailure, metadataBusy, lastVcs, gitMetadataFresh, canReadWorktrees, closeRuntimePanel, closeBranchMenu,
  } = runtimeState

  createEffect(() => {
    if (!props.anchorVisible) closeRuntimePanel()
  })

  createEffect(() => {
    if (runtimePanelOpen()) return
    setLocalMenuOpen(false)
    closeBranchMenu()
  })

  createEffect((wasOpen: boolean) => {
    const open = rightDockOpen()
    if (open && !wasOpen) closeRuntimePanel()
    return open
  }, rightDockOpen())

  createEffect(() => {
    const directory = dir().trim()
    captureApiAuthority().revision
    boardStore.selectEpoch
    if (!props.anchorVisible || !appStore.connected || !directory || panelWarm()) return
    const timer = window.setTimeout(() => {
      if (!isDisposed() && props.anchorVisible && appStore.connected && dir().trim() === directory) {
        setPanelWarm(true)
      }
    }, RUNTIME_PANEL_IDLE_WARM_DELAY_MS)
    onCleanup(() => window.clearTimeout(timer))
  })

  createEffect(() => {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    const readable = !!directory && canReadWorktrees()
    const active = runtimePanelOpen() || panelWarm()
    untrack(() => {
      if (!readable) {
        clearWorktreeProjection()
        return
      }
      if (!active) return
      if (
        worktreeDirectory() === directory &&
        !worktreeRead().failure &&
        !worktreeRead().loading &&
        Date.now() - freshness.worktreeLoadedAt < RUNTIME_PROJECTION_FRESH_MS
      ) {
        return
      }
      void syncWorktrees({ authority, selectionEpoch })
    })
  })

  createEffect(() => {
    const directory = dir().trim()
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    if ((!runtimePanelOpen() && !panelWarm()) || !appStore.connected || !directory) return
    untrack(() => {
      prewarmVcsBranches()
      const scopeKey = `${authority.revision}:${selectionEpoch}:${directory}`
      if (
        metadataCurrent() &&
        Boolean(lastVcs()) &&
        !pathReadFailure() &&
        !gitReadFailure() &&
        !pendingFileMetadata() &&
        freshness.metaOpenedKey === scopeKey &&
        Date.now() - freshness.metaOpenedAt < RUNTIME_PROJECTION_FRESH_MS
      ) {
        return
      }
      freshness.metaOpenedKey = scopeKey
      freshness.metaOpenedAt = Date.now()
      void loadMeta(directory, authority, { joinPending: true }).catch(() => undefined)
    })
  })

  createEffect(() => {
    if ((!runtimePanelOpen() && !panelWarm()) || !gitMetadataFresh()) return
    lastVcs()?.branch
    lastVcs()?.commit
    untrack(() => prewarmVcsBranches())
  })

  onCleanup(
    subscribeWorkLedgerChanges((event) => {
      if (
        event.type === "work-ledger.connected" ||
        (event.type === "work-ledger.changed" && event.sourceType === "vcs.branch.updated")
      ) {
        invalidateVcsBranches()
        freshness.metaOpenedKey = ""
        freshness.metaOpenedAt = 0
      }
      if (
        event.type === "work-ledger.connected" ||
        (event.type === "work-ledger.changed" && event.sourceType === "project.updated")
      ) {
        const directory = dir().trim()
        const changedDirectory = event.type === "work-ledger.connected" ? directory : event.directory
        if (!changedDirectory) return
        const key = projectDirectoryKey(changedDirectory)
        const matchesActiveProject = !!directory && matchesWorktreeProject(key, directory, worktrees())
        if (matchesActiveProject) freshness.worktreeLoadedAt = 0
        if (!runtimePanelOpen() || !canReadWorktrees()) return
        if (worktreeRead().loading) {
          pendingWorktreeRefresh.add(key)
        } else if (matchesActiveProject) {
          void syncWorktrees()
        }
        return
      }
      if (event.type !== "work-ledger.file-changed" || !appStore.connected) return
      const directory = dir().trim()
      if (
        !directory ||
        projectDirectoryKey(directory) !== projectDirectoryKey(event.directory) ||
        lastVcs()?.initialized === false
      )
        return
      // Invalidate the metadata freshness window even while the popover is closed so the
      // next open always fetches fresh Git counts instead of reusing pre-edit VCS state.
      freshness.metaOpenedKey = ""
      freshness.metaOpenedAt = 0
      if (!showingGitMetadata()) return
      setPendingFileMetadata({
        directory,
        authority: captureApiAuthority(),
        selectionEpoch: boardStore.selectEpoch,
        directoryEpoch: settingsStore.directoryEpoch,
      })
    }),
  )

  createEffect(() => {
    const request = pendingFileMetadata()
    if (!request) return
    if (
      !showingGitMetadata() ||
      !appStore.connected ||
      request.directoryEpoch !== settingsStore.directoryEpoch ||
      !ownsProject(request.authority, request.directory, request.selectionEpoch)
    ) {
      setPendingFileMetadata(undefined)
      return
    }
    if (metadataBusy() || gitBusy()) return
    setPendingFileMetadata(undefined)
    untrack(() => void loadMeta(request.directory, request.authority).catch(() => undefined))
  })

  return {
    ...runtimeState, ...branches, ...environment, ...projections,
  }
}
