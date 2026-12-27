import { assertUserNavigationCurrent, focusComposerInput } from "./navigation"
import { captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent, apiJson } from "../services/api"
import { t } from "../utils/i18n"
import { appStore } from "../store/app"
import { showAppDialog } from "../services/app-dialog"
import {
  requestWorkspaceSelection, ownsWorkspaceSelection, applyDirectory, deleteProjectState, activeDirectory,
  leaveUnavailableProject, openDirectory, renameProjectRecord, chooseWorkspaceDirectory,
  promoteAnonymousProject, isMissingProjectDirectoryError,
} from "../services/workspace"
import { resetCenterWorkbenchToPrimaryPanel } from "./dock-close"
import { refreshWorkLedgerViews, setComposerIntent } from "./composer-runtime"
import { closeConfigDialog } from "../services/config-dialog-control"
import { projectComposerIntent } from "../services/project-composer-preferences"
import { settingsStore, bumpWorkspaceEpoch } from "../store/settings"
import type { ProjectActionPresentation } from "../components/ProjectLedgerGroup"
import { formatErrorSummary } from "../utils/error-details"
import {
  runPostCommitUiEffect, reportError, formatErrorDetails, reportWarning, reportSuccess,
} from "../services/diagnostics"
import { boardStore, setBoardStore } from "../store/board"
import { projectDirectoryKey } from "../utils/project-directory"
import { clearWorkspaceSearchHistoryForDirectory } from "../services/workspace-search"

export async function selectWorkLedgerProject(directory: string): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.new_chat_missing_directory"))
  // Reserve the same intent as Task/Session navigation before reading the path.
  const admission = await requestWorkspaceSelection(undefined, async () => {
    if (!appStore.connected) return
    try {
      await apiJson(`path?${new URLSearchParams({ directory: projectDirectory })}`, { authority })
    } catch (error) {
      if (isMissingProjectDirectoryError(error, projectDirectory)) {
        throw new Error(`${t("cwd.path_missing")}: ${projectDirectory}`, { cause: error })
      }
      throw error
    }
  })
  if (admission.kind === "unchanged") return
  await closeConfigDialog()
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  const intent = projectComposerIntent(settingsStore.serverUrl, projectDirectory)
  setComposerIntent(intent)
  resetCenterWorkbenchToPrimaryPanel(
    intent.conversationTarget === "mission" ? "mission" : "chat",
    false,
    projectDirectory,
  )
  await applyDirectory(projectDirectory, {
    save: true,
    restoreWorkspace: false,
    selectionEpoch: admission.epoch,
    authority,
  })
  if (!isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(admission.epoch)
  bumpWorkspaceEpoch()
  focusComposerInput(focusOrigin)
}

function isFocusableProjectRemovalTarget(element: HTMLElement | null): element is HTMLElement {
  return Boolean(
    element &&
      element.isConnected &&
      element.getClientRects().length > 0 &&
      !element.matches(':disabled, [aria-disabled="true"]') &&
      !element.closest('[inert], [hidden], [aria-hidden="true"]'),
  )
}

function focusAfterProjectRemoval(options: {
  authority: ReturnType<typeof captureApiAuthority>
  selectionEpoch: number
  wasActiveProject: boolean
  departingButton: HTMLElement | null
  departingSection: HTMLElement | null
  adjacentButton: HTMLElement | null
}): void {
  const tryFocus = (remainingFrames: number) => {
    if (!isApiAuthorityCurrent(options.authority) || !ownsWorkspaceSelection(options.selectionEpoch)) return
    const active = document.activeElement
    const shouldMoveFocus =
      !active ||
      active === document.body ||
      !active.isConnected ||
      active === options.departingButton ||
      Boolean(options.departingSection?.contains(active))
    if (!shouldMoveFocus) return
    const composer = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    const survivingProject = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-ui="project-group-select"]'),
    ).find(
      (candidate) =>
        candidate !== options.departingButton &&
        !options.departingSection?.contains(candidate) &&
        isFocusableProjectRemovalTarget(candidate),
    ) ?? null
    const candidates: Array<HTMLElement | null> = options.wasActiveProject
      ? [composer, options.adjacentButton, survivingProject]
      : [options.adjacentButton, survivingProject, composer]
    for (const candidate of candidates) {
      if (isFocusableProjectRemovalTarget(candidate)) {
        candidate.focus({ preventScroll: true })
        return
      }
    }
    if (remainingFrames > 0) requestAnimationFrame(() => tryFocus(remainingFrames - 1))
  }
  queueMicrotask(() => tryFocus(12))
}

export async function deleteWorkLedgerProject(
  directory: string,
  presentation: ProjectActionPresentation,
): Promise<void> {
  const authority = captureApiAuthority()
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.delete_missing_directory"))
  const wasActiveProject = projectDirectoryKey(activeDirectory()) === projectDirectoryKey(projectDirectory)
  const departingButton = presentation.returnFocusTarget?.() ?? null
  const departingSection = departingButton?.closest<HTMLElement>("section[data-project-directory]") ?? null
  const projectButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-ui="project-group-select"]'))
  const departingIndex = departingButton ? projectButtons.indexOf(departingButton as HTMLButtonElement) : -1
  const adjacentButton =
    departingIndex >= 0
      ? (projectButtons[departingIndex + 1] ?? projectButtons[departingIndex - 1] ?? null)
      : null
  const dialog = await showAppDialog({
    ...presentation,
    title: t("project.delete_title"),
    message: t("project.delete_confirm", { directory: projectDirectory }),
    cancel: true,
    okLabel: t("common.delete"),
    okTone: "danger",
  })
  if (!dialog.confirmed) return
  assertApiAuthorityCurrent(authority)
  const outcome = await deleteProjectState(
    projectDirectory,
    {
      surface: "overlay.work_ledger",
      reason: "Operator deleted the project from Work Ledger",
    },
    authority,
  )
  if (!isApiAuthorityCurrent(authority)) return
  clearWorkspaceSearchHistoryForDirectory(projectDirectory)
  if (outcome.status === "deleted" && outcome.result.directory) {
    clearWorkspaceSearchHistoryForDirectory(outcome.result.directory)
  }
  const diagnosticID =
    outcome.status === "deleted"
      ? `project:delete:${outcome.result.projectID}`
      : `project:delete:already-absent:${projectDirectory}`
  runPostCommitUiEffect({ id: `${diagnosticID}:close`, title: t("committed.project") }, () => {
    void leaveUnavailableProject(projectDirectory)
      .then(() => {
        focusAfterProjectRemoval({
          authority,
          selectionEpoch: boardStore.selectEpoch,
          wasActiveProject,
          departingButton,
          departingSection,
          adjacentButton,
        })
      })
      .catch((error) => {
        reportError({
          id: `${diagnosticID}:directory-free-workspace`,
          title: t("committed.workspace"),
          message: formatErrorSummary(error),
          details: formatErrorDetails(error),
        })
      })
  })
  runPostCommitUiEffect({ id: `${diagnosticID}:refresh`, title: t("committed.project") }, () => {
    refreshWorkLedgerViews()
  })
  runPostCommitUiEffect({ id: `${diagnosticID}:notification`, title: t("committed.project") }, () => {
    const directory = outcome.status === "deleted" ? outcome.result.directory : outcome.directory
    if (outcome.status === "deleted" && outcome.result.status === "committed_with_residue") {
      reportWarning({
        id: diagnosticID,
        title: t("project.delete_cleanup_pending_title"),
        message: t("project.delete_cleanup_pending", {
          directory,
          reason: outcome.result.residue.map((item) => `${item.path}: ${item.message}`).join("; "),
        }),
      })
      return
    }
    reportSuccess({
      id: diagnosticID,
      title: t("project.delete_success_title"),
      message: t("project.delete_success", { directory }),
    })
  })
}

export async function openWorkLedgerProjectDirectory(directory: string): Promise<void> {
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.open_missing_directory"))
  await openDirectory(projectDirectory)
}

export async function renameWorkLedgerProject(
  directory: string,
  currentName: string,
  presentation: ProjectActionPresentation,
): Promise<void> {
  const authority = captureApiAuthority()
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.rename_missing_directory"))
  await showAppDialog({
    ...presentation,
    title: t("project.rename_title"),
    message: t("project.rename_message", { directory: projectDirectory }),
    input: true,
    inputLabel: t("project.rename_input_label"),
    inputValue: currentName.trim(),
    inputPlaceholder: t("project.rename_input_placeholder"),
    inputRequired: true,
    inputRequiredMessage: t("project.rename_name_required"),
    cancel: true,
    okLabel: t("project.rename_menu_label"),
    onConfirm: async (value) => {
      const name = String(value || "").trim()
      if (name === currentName.trim()) return
      assertApiAuthorityCurrent(authority)
      await renameProjectRecord(projectDirectory, name, authority)
      if (!isApiAuthorityCurrent(authority)) return
      runPostCommitUiEffect({ id: `project:rename:${projectDirectory}`, title: t("project.rename_title") }, () =>
        refreshWorkLedgerViews(),
      )
    },
  })
}

export async function promoteWorkLedgerAnonymousProject(
  directory: string,
  presentation: ProjectActionPresentation,
): Promise<void> {
  const authority = captureApiAuthority()
  const source = directory.trim()
  if (!source) throw new Error(t("project.promote_anonymous_missing_directory"))
  const nameDialog = await showAppDialog({
    ...presentation,
    title: t("project.promote_anonymous_title"),
    message: t("project.promote_anonymous_message"),
    input: true,
    inputLabel: t("project.rename_input_label"),
    inputPlaceholder: t("project.rename_input_placeholder"),
    inputRequired: true,
    inputRequiredMessage: t("project.rename_name_required"),
    cancel: true,
    okLabel: t("common.continue"),
  })
  if (!nameDialog.confirmed) return
  const name = String(nameDialog.value || "").trim()
  if (!name) throw new Error(t("project.rename_name_required"))
  const destinationParent = await chooseWorkspaceDirectory({
    title: t("project.promote_anonymous_parent_title"),
    message: t("project.promote_anonymous_parent_message", { name }),
    okLabel: t("common.continue"),
    presentation,
  })
  if (!destinationParent) return
  assertApiAuthorityCurrent(authority)
  const admission = await requestWorkspaceSelection()
  if (admission.kind === "unchanged") return
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  const owns = () => isApiAuthorityCurrent(authority) && ownsWorkspaceSelection(admission.epoch)
  const selectedDirectory = boardStore.selectedSource?.directory || activeDirectory()
  const switching = projectDirectoryKey(selectedDirectory) === projectDirectoryKey(source)
  // Retire the selected reader before its directory can move. Failed promotion
  // restores the same view through the existing selection-loading lifetime.
  if (switching) setBoardStore("taskSwitching", true)
  try {
    const result = await promoteAnonymousProject(source, destinationParent, name, authority)
    if (!owns()) return
    const applied = await applyDirectory(result.directory, {
      save: true,
      restoreWorkspace: false,
      selectionEpoch: admission.epoch,
      authority,
    })
    if (!applied || !owns()) return
    refreshWorkLedgerViews()
    if (result.cleanupPending) {
      reportWarning({
        id: `project:promote:${result.project.id}:cleanup`,
        title: t("project.promote_anonymous_success_title"),
        message: t("project.promote_anonymous_cleanup_pending"),
      })
    } else {
      reportSuccess({
        id: `project:promote:${result.project.id}`,
        title: t("project.promote_anonymous_success_title"),
        message: t("project.promote_anonymous_success", { directory: result.directory }),
      })
    }
  } finally {
    if (switching && owns()) setBoardStore("taskSwitching", false)
  }
}
