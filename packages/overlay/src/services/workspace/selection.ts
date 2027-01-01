import type { VcsInfo } from "@opencorvus-ai/sdk"
import { batch } from "solid-js"
import { saveSettings, settingsStore, setSettingsStore } from "../../store/settings"
import { boardStore, setBoardStore, type BoardSource } from "../../store/board"
import {
  closeFileEditor, openFileTabs, reconcileFileTabsForProject, prepareFileEditorClose, fileEditorReserved,
  FileEditorAdmissionError, type FileEditorCloseHandle,
} from "../file-workbench"
import {
  clearRightDockPersistenceSuspension,
  reconcileRightDockForContextChange,
  rightDockTabs,
  suspendRightDockPersistence,
} from "../../store/right-dock"
import { appStore, setAppStore } from "../../store/app"
import { projectDirectoryKey } from "../../utils/project-directory"
import { AppLog } from "../../utils/log"
import { t } from "../../utils/i18n"
import {
  apiJson, configure as configureApi, captureApiAuthority, assertApiAuthorityCurrent,
  isApiAuthorityCurrent, type ApiAuthority,
} from "../api"
import { showAppDialog } from "../app-dialog"
import { terminalCommandSnapshot, terminalPaneTitle } from "../pty"
import { confirmRunningTerminalClose } from "../terminal-close-confirm"
import { shouldTerminateTerminalOnRetire } from "../../utils/terminal-quote"
import { checkConnection } from "../connection"
import { reloadProjectScope } from "../config"
import { stopSSE } from "../sse"
import { refreshProjectMemory } from "../project-memory"
import { activeProjectDirectory } from "../project-directory"
import { initializeProjectDirectoryGit } from "../project-git"
import { retireConnectionProjections } from "../connection-projection"
import {
  activeDirectory, clearProjectScopeData, clearSelectedWorkItem, enterDirectoryFreeWorkspace,
  ownsWorkspaceSelection,
} from "./scope"
import { restoreDraftComposerModel } from "../composer-model"

// ── applyDirectory ──

export interface ApplyDirectoryOptions {
  authority?: ApiAuthority
  /** Explicit caller cancellation; ordinary wall-clock time does not cancel project mutations. */
  signal?: AbortSignal
  /** Shared selection intent that must still own boardStore.selectEpoch. */
  selectionEpoch: number
  /**
   * When true, `next` is written as the saved directory.
   * When false, the saved directory is cleared.
   * When omitted (null/undefined), the saved directory is unchanged.
   */
  save?: boolean
  /**
   * When false, skip persisting overlay settings after the switch.
   * Defaults to true.
   */
  persist?: boolean
  /**
   * When false, skip restoring the initial workspace after the reload.
   * Defaults to true.
   */
  restoreWorkspace?: boolean
  /**
   * Internal task-selection handoff: selectTask owns the target task hydrate
   * after a cross-directory switch, so it keeps selection lifecycle control.
   * Manual directory switches must leave this unset so stale task ids cannot
   * survive after project projections are cleared.
   */
  preserveSelection?: boolean
  /** Only explicit Project Home navigation owns a new history entry. */
  openProjectHome?: boolean
}

/**
 * Switch the active working directory, update related store fields, and
 * trigger a project-scope reload via the .
 */
export function beginWorkspaceSelection(): number {
  const epoch = boardStore.selectEpoch + 1
  setAppStore("workspaceLocationError", null)
  setBoardStore("selectEpoch", epoch)
  return epoch
}

/**
 * Transfer selection ownership to a non-work-item surface. A stable selected
 * work item remains available when the operator returns, while a partially
 * hydrated selection is cleared so its former owner cannot leave a stuck busy
 * projection behind.
 */
export function supersedePendingWorkspaceSelection(): number {
  if (fileEditorReserved()) return boardStore.selectEpoch
  const pending = boardStore.taskSwitching
  const epoch = beginWorkspaceSelection()
  if (!pending) return epoch
  stopSSE()
  clearSelectedWorkItem()
  return epoch
}

export let workspaceAdmissionSequence = 0

// Leaving a project unmounts its terminal panes before some callers apply the
// new directory. Only the ephemeral split processes are terminated on unmount.
function prepareTerminalDeparture(ownsSelection: () => boolean) {
  const running = () => rightDockTabs().flatMap(tab =>
    tab.panel === "terminal"
      ? terminalCommandSnapshot(tab.id).filter(command => shouldTerminateTerminalOnRetire(command.paneIndex === 0))
      : [],
  )
  const commands = running()
  // A file-save decision can still suspend navigation after the terminal dialog.
  const isCurrent = () => ownsSelection() && running().every(command => commands.includes(command))
  const confirmation = commands.length ? confirmRunningTerminalClose({
    isCurrent,
    targets: commands.map(command => ({
      tabID: command.tabID,
      paneIndex: command.paneIndex,
      title: terminalPaneTitle(command.tabID, command.paneIndex) || t("right_dock.tool.terminal"),
      commands: [command],
    })),
  }) : undefined
  return { isCurrent, confirmation }
}

/** This intent belongs to the same admission sequence as ordinary navigation. */
function createDepartureIntent(commit: () => void): () => Promise<FileEditorCloseHandle> {
  if (fileEditorReserved()) throw new FileEditorAdmissionError("busy")
  let sequence = workspaceAdmissionSequence
  const previousEpoch = boardStore.selectEpoch
  const authority = captureApiAuthority()
  const isCurrent = () =>
    sequence === workspaceAdmissionSequence && ownsWorkspaceSelection(previousEpoch) && isApiAuthorityCurrent(authority)
  return async () => {
    if (!isCurrent()) throw new FileEditorAdmissionError("superseded")
    sequence = ++workspaceAdmissionSequence
    const departure = prepareTerminalDeparture(isCurrent)
    if (departure.confirmation && await departure.confirmation !== "confirmed") {
      throw new FileEditorAdmissionError("cancelled")
    }
    if (!departure.isCurrent()) throw new FileEditorAdmissionError("superseded")
    const prepared = await prepareFileEditorClose({ isCurrent: departure.isCurrent, commit })
    if (prepared.status !== "ready") throw new FileEditorAdmissionError(prepared.status)
    return prepared.handle
  }
}

export function createWorkspaceDepartureIntent() {
  return createDepartureIntent(() => {
    retireConnectionProjections(true)
    enterDirectoryFreeWorkspace("", beginWorkspaceSelection())
  })
}

export type WorkspaceAdmission = { kind: "unchanged" } | { kind: "admitted"; epoch: number; retainedProjectFiles?: true }

type WorkspaceSelectionTarget = BoardSource | "project-launch" | { kind: "project"; directory: string }

let lastAdmittedWorkspaceSelection: { epoch: number; target?: WorkspaceSelectionTarget } | null = null

/** Keep the current workspace intact until the remote change has committed. */
export async function commitWorkspaceDeparture<T>(change: () => Promise<T>) {
  const authority = captureApiAuthority()
  const directory = settingsStore.directory.trim()
  let epoch = boardStore.selectEpoch
  const prepare = createDepartureIntent(() => {
    if (directory) suspendRightDockPersistence(directory, authority.revision)
    epoch = beginWorkspaceSelection()
    lastAdmittedWorkspaceSelection = { epoch }
  })
  const close = await prepare()
  try {
    if (!close.isCurrent()) throw new FileEditorAdmissionError("superseded")
    const result = await change()
    if (!close.isCurrent()) throw new FileEditorAdmissionError("superseded")
    close.commit()
    return { epoch, result }
  } finally {
    close.release()
  }
}

function sameWorkspaceBoardSource(left: WorkspaceSelectionTarget | undefined, right: BoardSource): boolean {
  if (!left || left === "project-launch" || left.kind === "project") return false
  if (left.kind !== right.kind || left.id !== right.id) return false
  if (
    projectDirectoryKey(left.directory || activeDirectory()) !==
    projectDirectoryKey(right.directory || activeDirectory())
  ) {
    return false
  }
  if (
    left.kind === "session" &&
    right.kind === "session" &&
    (left.sessionKind !== right.sessionKind || left.experience !== right.experience)
  ) {
    return false
  }
  return true
}

export function isWorkspaceSelectionReady(target: BoardSource): boolean {
  // If a competing navigation to a different target already owns the current
  // selectEpoch (e.g. its async session claim is still in flight before
  // selectedSource updates), the current target is not stably ready — admit a
  // fresh epoch so the user's latest click supersedes the competing switch.
  if (
    lastAdmittedWorkspaceSelection &&
    lastAdmittedWorkspaceSelection.epoch === boardStore.selectEpoch &&
    !sameWorkspaceBoardSource(lastAdmittedWorkspaceSelection.target, target)
  ) {
    return false
  }
  const current = boardStore.selectedSource
  if (!current || current.kind !== target.kind || current.id !== target.id) return false
  if (
    projectDirectoryKey(current.directory || activeDirectory()) !==
    projectDirectoryKey(target.directory || activeDirectory())
  )
    return false
  if (
    current.kind === "session" &&
    target.kind === "session" &&
    (current.sessionKind !== target.sessionKind || current.experience !== target.experience)
  )
    return false
  if (target.kind === "task" && boardStore.taskSelectionError?.taskID === target.id) return false
  if (boardStore.taskSwitching) return true
  return target.kind === "session"
    ? boardStore.board?.kind === "session" && boardStore.board.sessionID === target.id
    : boardStore.board?.task?.id === target.id
}

/** Admit a user navigation before either its file owner or workspace changes. */
export function requestWorkspaceSelection(
  target?: WorkspaceSelectionTarget,
  preflight?: () => Promise<void>,
): Promise<WorkspaceAdmission> {
  return admitWorkspaceSelection(target, { preflight })
}

export async function admitWorkspaceSelection(
  target?: WorkspaceSelectionTarget,
  observer?: { preflight?: () => Promise<void>; requested?: (sequence: number) => void; committed?: (epoch: number) => void },
): Promise<WorkspaceAdmission> {
  if (fileEditorReserved()) throw new FileEditorAdmissionError("busy")
  const sequence = ++workspaceAdmissionSequence
  observer?.requested?.(sequence)
  if (target && target !== "project-launch" && target.kind !== "project" && isWorkspaceSelectionReady(target)) {
    return { kind: "unchanged" }
  }
  const launcher = target === "project-launch" && !boardStore.selectedSource && !boardStore.taskSwitching
  const targetDirectory = launcher
    ? activeDirectory().trim()
    : target && target !== "project-launch"
      ? (target.directory || "").trim()
      : ""
  const previousEpoch = boardStore.selectEpoch
  const authority = captureApiAuthority()
  const isCurrent = () => sequence === workspaceAdmissionSequence &&
    ownsWorkspaceSelection(previousEpoch) && isApiAuthorityCurrent(authority)
  if (observer?.preflight) {
    try {
      await observer.preflight()
    } catch (error) {
      if (isCurrent()) throw error
    }
    if (!isCurrent()) throw new DOMException("Workspace selection superseded", "AbortError")
  }
  const currentDir = settingsStore.directory.trim()
  const switchingProject = Boolean(
    currentDir &&
    (!targetDirectory || projectDirectoryKey(currentDir) !== projectDirectoryKey(targetDirectory)),
  )
  const departure = switchingProject && target !== "project-launch" ? prepareTerminalDeparture(isCurrent) : undefined
  if (departure?.confirmation && await departure.confirmation !== "confirmed") {
    throw new DOMException("Workspace selection cancelled or superseded", "AbortError")
  }
  const canCommit = departure?.isCurrent ?? isCurrent
  if (!canCommit()) throw new DOMException("Workspace selection superseded", "AbortError")
  // Suspend departing project dock persistence BEFORE reconcileFileTabsForProject
  // closes open editors so intermediate teardown never overwrites the saved dock (R6-11).
  if (switchingProject) {
    suspendRightDockPersistence(currentDir, authority.revision)
  }
  let epoch = previousEpoch
  let accepted = false
  try {
    accepted = targetDirectory
      ? await reconcileFileTabsForProject(targetDirectory, {
          isCurrent: canCommit,
          commit: () => {
            epoch = beginWorkspaceSelection()
            lastAdmittedWorkspaceSelection = { epoch, target }
            observer?.committed?.(epoch)
          },
        })
      : await closeFileEditor({
          isCurrent: canCommit,
          commit: () => {
            epoch = beginWorkspaceSelection()
            lastAdmittedWorkspaceSelection = { epoch, target }
            observer?.committed?.(epoch)
          },
        })
  } catch (error) {
    if (switchingProject) clearRightDockPersistenceSuspension()
    throw error
  }
  if (!accepted) {
    if (switchingProject) clearRightDockPersistenceSuspension()
    throw new DOMException("Workspace selection cancelled or superseded", "AbortError")
  }
  const retainedProjectFiles = Boolean(targetDirectory) && (launcher || openFileTabs().length > 0)
  return retainedProjectFiles ? { kind: "admitted", epoch, retainedProjectFiles: true } : { kind: "admitted", epoch }
}

// An accepted directory may still owe persistence or a scoped reload.
let pendingHydrationEpoch: number | undefined

export async function applyDirectory(next: string, options: ApplyDirectoryOptions): Promise<boolean> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const owns = () => ownsWorkspaceSelection(options.selectionEpoch) && isApiAuthorityCurrent(authority)
  if (!owns()) return false
  const save = options.save === true ? next : options.save === false ? "" : null
  const projectHome = options.openProjectHome ? next : undefined

  const curDir = settingsStore.directory
  const curSaved = settingsStore.savedDirectory

  if (next === curDir && pendingHydrationEpoch !== settingsStore.directoryEpoch && (save === null || save === curSaved)) {
    if (options.preserveSelection !== true) {
      stopSSE()
      clearSelectedWorkItem(projectHome)
    }
    const clearSavedTask =
      boardStore.selectedSource?.kind !== "task" &&
      Boolean(settingsStore.workspaceTaskID || settingsStore.workspaceDirectory)
    if (clearSavedTask) {
      setSettingsStore({ workspaceTaskID: "", workspaceDirectory: "" })
      if (options.persist !== false) {
        await saveSettings({ fields: ["workspaceTaskID", "workspaceDirectory"] })
        if (!owns()) return false
      }
    }
    // Selecting the same project can retire a startup read or the independent
    // provider request, even after the other scoped readers have completed.
    if (next && appStore.connected && activeProjectDirectory() === next &&
        (appStore.config === null || appStore.providerCatalog === null || appStore.providerLoadIssues.length > 0)) {
      return hydrate()
    }
    console.log("[applyDir] directory unchanged", { next, save, dir: curDir, saved: curSaved })
    return true
  }

  // A global health probe cannot validate a project directory. Once connected,
  // let the scoped reads below report their own failures.
  if (!appStore.connected) {
    let unavailableCause: unknown
    const ok = await checkConnection({
      background: true,
      authority,
      onUnavailable: (_authority, cause) => {
        unavailableCause = cause
        return undefined
      },
    })
    if (!owns()) return false
    if (!ok) {
      console.warn("[applyDir] connection failed, rejecting switch", unavailableCause)
      throw new Error(t("cwd.set_failed"), unavailableCause !== undefined ? { cause: unavailableCause } : undefined)
    }
  }

  // The preference offers initialization on an explicit directory opening;
  // browsing alone never authorizes a repository identity mutation, and
  // selecting an existing Mission/Task/Session must not block on GET /vcs.
  if (settingsStore.initGit && options.preserveSelection !== true) {
    const vcs = await apiJson<VcsInfo>(`vcs?${new URLSearchParams({ directory: next })}`, { signal: options.signal, authority })
    if (!owns()) return false
    if (vcs?.initialized === false) {
      const choice = await showAppDialog({
        title: t("git.init"),
        message: t("git.init_directory_required"),
        cancel: true,
        okLabel: t("git.init"),
      })
      if (!owns()) return false
      if (choice.confirmed) await initializeProjectDirectoryGit(next, { signal: options.signal, authority })
    }
    if (!owns()) return false
  }

  const preserveTask = options.preserveSelection === true && boardStore.selectedSource?.kind === "task"
  console.log("[applyDir] switching", { from: curDir, to: next, save })

  batch(() => {
    stopSSE()
    if (options.preserveSelection !== true) {
      clearSelectedWorkItem(projectHome)
      const dockScope =
        curDir && projectDirectoryKey(curDir) !== projectDirectoryKey(next)
          ? "project-changed"
          : "same-project"
      reconcileRightDockForContextChange({
        scope: dockScope,
        retainProjectFiles: false,
        fromDirectory: curDir,
        toDirectory: next,
      })
    }
    setSettingsStore("directoryEpoch", (n: number) => n + 1)
    setSettingsStore("directory", next)
    if (save !== null) setSettingsStore("savedDirectory", save)
    if (!preserveTask && !boardStore.selectedSource) restoreDraftComposerModel(next)

    // Reactive readers must observe the directory and its API context together.
    configureApi({ directory: next })
    setBoardStore("pendingTasks", [])
    pendingHydrationEpoch = settingsStore.directoryEpoch
    if (!preserveTask) setSettingsStore({ workspaceTaskID: "", workspaceDirectory: "" })
    clearProjectScopeData()
  })

  if (options.persist !== false) {
    // Task hydration owns the restore tuple. Directory admission can only save the project.
    const fields: ("directory" | "workspaceTaskID" | "workspaceDirectory")[] = []
    if (save !== null) fields.push("directory")
    if (!preserveTask) fields.push("workspaceTaskID", "workspaceDirectory")
    if (fields.length) await saveSettings({ fields })
  }

  if (!owns()) return false

  return hydrate()

  async function hydrate() {
    // Capture epoch before entering async phase — if another applyDirectory
    // call supersedes us while we await, our epoch will be stale.
    const epoch = settingsStore.directoryEpoch
    pendingHydrationEpoch = epoch

    console.log("[applyDir] reloading project scope")
    const issues = await reloadProjectScope({ ...options, authority })

    if (epoch !== settingsStore.directoryEpoch || !owns()) {
      console.log("[applyDir] superseded after reload, discarding")
      return false
    }
    void refreshProjectMemory().catch((error) =>
      AppLog.warn("project-memory", "Project MEMORY.MD status refresh failed", { error: String(error) }),
    )
    if (!issues.length) pendingHydrationEpoch = undefined
    console.log("[applyDir] done, tasks=", boardStore.tasks.length)
    return true
  }
}
