import type { VcsInfo as ProjectVcsInfo } from "@opencorvus-ai/sdk"
import { createEffect, createSignal, on, onCleanup, untrack } from "solid-js"
import { boardStore } from "../../store/board"
import { captureApiAuthority, type ApiAuthority } from "../../services/api"
import { appStore } from "../../store/app"
import { loadVcsBranches, switchVcsBranch, type VcsBranch } from "../../services/meta"
import { t } from "../../utils/i18n"
import { AppLog } from "../../utils/log"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { closeCommandMenuSurface, openCommandMenuSurface } from "../../services/command-menu-surface"
import { errorMessage } from "./model"

export function createRuntimeBranches(options: {
  dir: () => string
  ownsProject: (authority: ApiAuthority, directory: string, selectionEpoch: number) => boolean
  lastVcs: () => ProjectVcsInfo | null
  gitMetadataFresh: () => boolean
  runtimePanelOpen: () => boolean
  openRuntimePanel: () => void
  closeLocalMenu: () => void
}) {
  const { dir, ownsProject, lastVcs, gitMetadataFresh, runtimePanelOpen, openRuntimePanel } = options
  const [branchMenu, setBranchMenu] = createSignal<{ phase: "reading" | "open"; request: AbortController }>()
  const branchMenuOpen = () => branchMenu()?.phase === "open"
  const branchMenuReading = () => branchMenu()?.phase === "reading"
  const [branchSwitchBusy, setBranchSwitchBusy] = createSignal("")
  const [branchError, setBranchError] = createSignal("")
  const branchMenuOwner = "project-runtime-branch"

  createEffect(() => {
    if (!branchMenuOpen()) void closeCommandMenuSurface(branchMenuOwner)
  })

  createEffect(
    on(
      () => lastVcs()?.branch,
      () => closeBranchMenu(),
      { defer: true },
    ),
  )

  onCleanup(() => {
    closeBranchMenu()
    void closeCommandMenuSurface(branchMenuOwner)
  })

  function closeBranchMenu(): void {
    const current = untrack(branchMenu)
    if (!current) return
    setBranchMenu(undefined)
    current.request.abort()
  }

  function prewarmVcsBranches(): void {
    const directory = dir().trim()
    if (!directory || !appStore.connected || !gitMetadataFresh() || !lastVcs()?.initialized) return
    void loadVcsBranches(directory, captureApiAuthority()).catch(() => undefined)
  }

  async function openBranchMenu(anchor: HTMLElement): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    const ownsMenu = () => runtimePanelOpen() && appStore.connected && ownsProject(authority, directory, selectionEpoch)
    if (branchMenu()) {
      closeBranchMenu()
      return
    }
    if (!directory || !ownsMenu() || !gitMetadataFresh()) return

    options.closeLocalMenu()
    setBranchError("")
    const request = new AbortController()
    const ownsIntent = () => ownsMenu() && branchMenu()?.request === request
    let branches: VcsBranch[] = []
    let failure: string | undefined
    setBranchMenu({ phase: "reading", request })
    try {
      branches = await loadVcsBranches(directory, authority, request.signal)
    } catch (error) {
      if (!ownsIntent()) return
      failure = errorMessage(error)
      setBranchError(failure)
      AppLog.warn("ui", "Failed to load project branches", { directory, error: failure })
    }
    if (!ownsIntent()) return

    const branchActions = new Map<string, VcsBranch>()
    const items = failure
      ? [
          {
            id: "branch-error",
            label: failure,
            icon: "status-failed" as const,
            enabled: false,
          },
          {
            id: "branch-retry",
            label: t("common.retry"),
            icon: "refresh" as const,
          },
        ]
      : branches.length === 0
        ? [
            {
              id: "branch-empty",
              label: t("project_runtime.git_unavailable"),
              icon: "git-branch" as const,
              enabled: false,
            },
          ]
        : branches.map((branch, index) => {
            const id = `branch-${index}`
            branchActions.set(id, branch)
            return {
              id,
              label: branch.name,
              icon: "git-branch" as const,
              checked: branch.current,
              enabled: !branchSwitchBusy(),
            }
          })

    try {
      setBranchMenu({ phase: "open", request })
      await openCommandMenuSurface({
        owner: branchMenuOwner,
        anchor,
        placement: "right-start",
        variant: "compact-list",
        maxHeight: document.documentElement.clientHeight * 0.5,
        groups: [{ items }],
        onDismiss: () => {
          if (ownsIntent()) setBranchMenu(undefined)
        },
        onError: (error) => {
          if (!ownsIntent()) return
          setBranchError(errorMessage(error))
          reportError({
            id: "project-runtime-branch-menu:close",
            title: t("common.error"),
            message: errorMessage(error),
            details: formatErrorDetails(error),
          })
        },
        onAction: (itemID) => {
          if (!ownsMenu()) return
          if (itemID === "branch-retry") {
            void openBranchMenu(anchor)
            return
          }
          const branch = branchActions.get(itemID)
          if (branch) void selectBranch(branch)
        },
      })
    } catch (error) {
      if (!ownsMenu() || request.signal.aborted || (branchMenu() && !ownsIntent())) return
      if (ownsIntent()) closeBranchMenu()
      setBranchError(errorMessage(error))
    }
  }

  async function selectBranch(branch: VcsBranch): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const projectDirectory = dir().trim()
    if (!projectDirectory || !gitMetadataFresh() || branch.current || branchSwitchBusy()) return
    setBranchSwitchBusy(branch.name)
    setBranchError("")
    try {
      await switchVcsBranch(branch.name, projectDirectory, authority)
    } catch (err) {
      if (!ownsProject(authority, projectDirectory, selectionEpoch)) return
      const message = errorMessage(err)
      setBranchError(message)
      openRuntimePanel()
      AppLog.error("ui", "Failed to switch project branch", {
        branch: branch.name,
        directory: projectDirectory,
        error: message,
      })
    } finally {
      if (ownsProject(authority, projectDirectory, selectionEpoch)) setBranchSwitchBusy("")
    }
  }

  function resetBranches() {
    setBranchSwitchBusy("")
    closeBranchMenu()
    setBranchError("")
  }

  return {
    resetBranches,
    prewarmVcsBranches,
    branchMenuOpen,
    branchMenuReading,
    branchError,
    closeBranchMenu,
    openBranchMenu,
  }
}
