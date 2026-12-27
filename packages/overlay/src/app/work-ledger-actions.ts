import type { TaskDebugTaskRootIngressesResponse } from "@opencorvus-ai/sdk"
import {
  type WorkLedgerTaskRow, type WorkLedgerChatRow, type ConversationStopTarget, type WorkLedgerMissionRow,
  setWorkLedgerItemPinned,
} from "../services/work-ledger"
import {
  type WorkspaceSettingsDismissal, selectTaskWithUILifecycle, selectConversationWithUILifecycle, openMissionSession,
  assertUserNavigationCurrent, focusComposerInput,
} from "./navigation"
import { ApiError, captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent, apiJson } from "../services/api"
import { t, localeTag } from "../utils/i18n"
import { appStore } from "../store/app"
import { showAppDialog } from "../services/app-dialog"
import {
  requestWorkspaceSelection, ownsWorkspaceSelection, applyDirectory, deleteProjectState, activeDirectory,
  leaveUnavailableProject, openDirectory, renameProjectRecord, chooseWorkspaceDirectory, promoteAnonymousProject,
  beginWorkspaceSelection, resolveGlobalComposerProject, isMissingProjectDirectoryError,
} from "../services/workspace"
import { workspaceAdmissionSequence } from "../services/workspace/selection"
import { resetCenterWorkbenchToPrimaryPanel } from "./dock"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { setMissionLauncherSubmitting, refreshWorkLedgerViews, setComposerIntent } from "./composer-runtime"
import { wakeMission } from "../services/mission"
import { closeConfigDialog, openConfigDialog } from "../services/config-dialog-control"
import { projectComposerIntent } from "../services/project-composer-preferences"
import { settingsStore, bumpWorkspaceEpoch } from "../store/settings"
import type { ProjectActionPresentation } from "../components/ProjectLedgerGroup"
import { formatErrorSummary } from "../utils/error-details"
import {
  runPostCommitUiEffect,
  reportError,
  formatErrorDetails,
  reportWarning,
  reportSuccess,
} from "../services/diagnostics"
import { type Board, type TaskBoard, boardStore, setBoardStore, type BoardSource } from "../store/board"
import { projectDirectoryKey } from "../utils/project-directory"
import { clearWorkspaceSearchHistoryForDirectory } from "../services/workspace-search"
import { currentOpenCorvusVariant, selectTask, cancelTask, downloadTaskProjectArchive, renameTask, setTaskArchived } from "../services/task"
import type { WorkLedgerRenamePresentation } from "../components/WorkLedger"
import {
  stopConversationSession,
  renameConversationSession,
  setConversationSessionArchived,
} from "../services/conversation-session"
import {
  type SessionForkIsolation,
  type ForkedSessionResponse,
  forkConversationSession,
  listConversationForks,
} from "../services/session-fork"
import {
  type ComposerDraftRevision,
  clearComposerDraftRevision, reportDraftFailure,
  setComposerDraft,
  workspaceComposerDraftKey,
} from "../services/composer-draft"
import { normalizeDebugDirectory } from "../utils/debug-text"
import type { ProductPillar } from "@opencorvus-ai/transport-protocol"
import {
  type ExpertSquadMarketIndexItem,
  loadExpertSquadMarket,
  installExpertSquadMarketPackage,
  expertSquadPublicMarketURL,
} from "../services/expert-squad"
import { nativeOpen } from "../utils/native"
import {
  requireDebugProjectDirectory,
  buildChatDebugBlob,
  buildTaskSelectionErrorDebugBlob,
  buildTaskDebugBlob,
  writeDebugClipboard,
} from "../utils/debug-info"
import { optionalConversationSourceDirectory } from "../services/conversation"
import { loadPersistedChatDebugProjection } from "../services/session-debug"
import { taskScopedPath } from "../services/task-path"
import { cardTreeStore } from "../store/card-tree"
import { renameWorkLedgerMission, archiveWorkLedgerMission } from "./ledger-missions"

export {
  openWorkLedgerMission, openConversationsSurface, openMissionBoard, missionBoardProjectDirectories, createMissionBoardDraft,
  createMissionBoardWithAI, dispatchMissionBoardDraft, confirmDeleteMissionBoardMission, deleteMissionBoardMission,
  abortWorkLedgerMission, downloadWorkLedgerMission, renameWorkLedgerMission, archiveWorkLedgerMission,
} from "./ledger-missions"

export async function selectWorkLedgerTask(
  row: WorkLedgerTaskRow,
  dismissSettings?: WorkspaceSettingsDismissal,
): Promise<void> {
  await selectTaskWithUILifecycle(row.id, row.directory, dismissSettings)
}

export async function openWorkLedgerChat(
  row: WorkLedgerChatRow,
  dismissSettings?: WorkspaceSettingsDismissal,
): Promise<void> {
  await selectConversationWithUILifecycle(row.sessionID, row.directory, row.experience, dismissSettings)
}

export async function startWorkLedgerMulticaImport(directory: string): Promise<void> {
  const authority = captureApiAuthority()
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.new_chat_missing_directory"))
  const model = appStore.composerModel.trim()
  const variant = currentOpenCorvusVariant()
  if (!model) {
    await showAppDialog({
      title: t("multica_import.model_required_title"),
      message: t("multica_import.model_required_message"),
      kind: "warning",
    })
    return
  }
  const confirmation = await showAppDialog({
    title: t("multica_import.confirm_title"),
    message: t("multica_import.confirm_message", { directory: projectDirectory }),
    cancel: true,
    okLabel: t("multica_import.confirm_action"),
  })
  if (!confirmation.confirmed) return
  assertApiAuthorityCurrent(authority)
  const admission = await requestWorkspaceSelection()
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") return
  const selectionEpoch = admission.epoch
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Mission action superseded", "AbortError")
  setMissionLauncherSubmitting(true)
  try {
    const result = await wakeMission({
      authority,
      directory: projectDirectory,
      text: t("multica_import.mission_request"),
      model,
      variant,
      productPillar: "code",
      expertSquadIDs: [],
    })
    if (!isApiAuthorityCurrent(authority)) return
    assertUserNavigationCurrent(selectionEpoch)
    resetCenterWorkbenchToPrimaryPanel("mission", false, projectDirectory)
    await openMissionSession(result, projectDirectory, selectionEpoch, authority)
    if (!isApiAuthorityCurrent(authority)) return
    refreshWorkLedgerViews()
  } finally {
    if (isApiAuthorityCurrent(authority)) setMissionLauncherSubmitting(false)
  }
}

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

export async function cancelWorkLedgerTask(row: WorkLedgerTaskRow): Promise<void> {
  const authority = captureApiAuthority()
  await cancelTask(
    { taskID: row.id, directory: row.directory, authority },
    {
      surface: "overlay.work_ledger",
      reason: "Operator cancelled the task from Work Ledger",
    },
  )
  if (!isApiAuthorityCurrent(authority)) return
  refreshWorkLedgerViews()
}

export async function downloadWorkLedgerTask(row: WorkLedgerTaskRow): Promise<void> {
  const authority = captureApiAuthority()
  const ok = await downloadTaskProjectArchive({ taskID: row.id, directory: row.directory })
  if (!isApiAuthorityCurrent(authority)) return
  if (!ok) throw new Error(t("task.download_project_failed", { error: row.id }))
  reportSuccess({
    id: `task:download-project:${row.id}`,
    title: t("task.download_project_started_title"),
    message: row.title || row.id,
  })
}

export async function renameWorkLedgerTask(
  row: WorkLedgerTaskRow,
  presentation?: WorkLedgerRenamePresentation,
): Promise<void> {
  const authority = captureApiAuthority()
  await showAppDialog({
    ...presentation,
    title: t("task.rename_button_title"),
    input: true,
    inputLabel: t("task.rename_placeholder"),
    inputPlaceholder: t("task.rename_placeholder"),
    inputValue: row.title || row.id,
    inputMaxLength: 200,
    inputRequired: true,
    inputRequiredMessage: t("dialog.input_required"),
    cancel: true,
    okLabel: t("common.ok"),
    onConfirm: async (value) => {
      const title = String(value || "").trim()
      if (title === (row.title || "").trim()) return
      assertApiAuthorityCurrent(authority)
      const ok = await renameTask({ taskID: row.id, directory: row.directory, authority }, title)
      if (!isApiAuthorityCurrent(authority)) return
      if (!ok) throw new Error(t("task.rename_placeholder"))
      runPostCommitUiEffect({ id: `task:rename:${row.id}`, title: t("task.rename_button_title") }, () =>
        refreshWorkLedgerViews(),
      )
    },
  })
}

export async function archiveWorkLedgerTask(row: WorkLedgerTaskRow): Promise<void> {
  const authority = captureApiAuthority()
  await setTaskArchived({ taskID: row.id, directory: row.directory, authority }, true, {
    surface: "overlay.work_ledger",
    reason: "Operator archived the task from Work Ledger",
  })
  if (!isApiAuthorityCurrent(authority)) return
  runPostCommitUiEffect({ id: `task:archive-refresh:${row.id}`, title: t("committed.archive_task") }, () =>
    refreshWorkLedgerViews(),
  )
}

export async function stopWorkLedgerChat(row: ConversationStopTarget): Promise<void> {
  const authority = captureApiAuthority()
  const ok = await stopConversationSession({ ...row, authority })
  if (!isApiAuthorityCurrent(authority)) return
  if (!ok) throw new Error(t("chat.stop_unconfirmed"))
  refreshWorkLedgerViews({ sessionID: row.sessionID, conversationExperience: row.experience })
}

function forkSelection() {
  return {
    selectEpoch: boardStore.selectEpoch,
    workspaceEpoch: settingsStore.workspaceEpoch,
    admissionSequence: workspaceAdmissionSequence,
  }
}

function sameForkSelection(origin: ReturnType<typeof forkSelection>, current: ReturnType<typeof forkSelection>) {
  // Admission advances as soon as navigation starts, before any editor prompt or preflight completes.
  return origin.selectEpoch === current.selectEpoch && origin.workspaceEpoch === current.workspaceEpoch &&
    origin.admissionSequence === current.admissionSequence
}

export function forkCompletion(
  sessionID: string,
  conversationExperience: WorkLedgerChatRow["experience"],
  origin: ReturnType<typeof forkSelection>,
  current: ReturnType<typeof forkSelection>,
) {
  return {
    change: { sessionID, conversationExperience },
    navigation: sameForkSelection(origin, current) ? "open-fork" : "keep-selection",
  } as const
}

export async function forkWorkLedgerChat(
  row: WorkLedgerChatRow,
  options: {
    isolation?: SessionForkIsolation
    messageID?: string
    throughMessageID?: string
    initialDraft?: string
    sourceDraft?: ComposerDraftRevision
  } = {},
): Promise<void> {
  const authority = captureApiAuthority()
  const focusOrigin = document.activeElement
  const origin = forkSelection()
  const hasExplicitBoundary = Boolean(options.messageID || options.throughMessageID)
  const requestID = crypto.randomUUID()
  let forked: ForkedSessionResponse
  try {
    forked = await forkConversationSession({
      sessionID: row.sessionID,
      directory: row.directory,
      requestID,
      authority,
      ...(options.messageID ? { messageID: options.messageID } : {}),
      ...(options.throughMessageID ? { throughMessageID: options.throughMessageID } : {}),
      ...(options.isolation ? { isolation: options.isolation } : {}),
      ...(!hasExplicitBoundary && row.status === "active" ? { settledOnly: true } : {}),
    })
  } catch (error) {
    if (error instanceof ApiError || !isApiAuthorityCurrent(authority)) throw error
    const existing = await listConversationForks({
      sessionID: row.sessionID,
      directory: row.directory,
      authority,
    }).catch(() => undefined)
    const matched = existing?.find((candidate) => {
      const forkMeta = candidate.metadata?.fork
      return (
        typeof forkMeta === "object" &&
        forkMeta !== null &&
        (forkMeta as { requestID?: unknown }).requestID === requestID
      )
    })
    if (!matched) throw error
    forked = matched
  }
  if (!isApiAuthorityCurrent(authority)) return
  const completion = forkCompletion(forked.id, row.experience, origin, forkSelection())
  refreshWorkLedgerViews(completion.change)
  if (options.sourceDraft) {
    void clearComposerDraftRevision(options.sourceDraft).catch(reportDraftFailure)
  }
  const initialDraft = options.initialDraft?.trim()
  if (initialDraft) {
    setComposerDraft(workspaceComposerDraftKey("", forked.id, forked.directory), initialDraft)
  }
  if (completion.navigation === "keep-selection") return

  const selecting = selectConversationWithUILifecycle(forked.id, forked.directory, row.experience)
  await focusForkedConversationAfterSelect({
    authority,
    forkedID: forked.id,
    selecting,
    focusOrigin,
    initialDraft,
  })
}

export async function openRewoundForkConversation(
  request: {
    parentSessionID: string
    forkedSession: { id: string; directory: string }
  },
  experience: WorkLedgerChatRow["experience"],
): Promise<void> {
  const authority = captureApiAuthority()
  const focusOrigin = document.activeElement
  refreshWorkLedgerViews({ sessionID: request.forkedSession.id, conversationExperience: experience })
  const current = boardStore.selectedSource
  if (current?.kind !== "session" || current.id !== request.parentSessionID) return
  const selecting = selectConversationWithUILifecycle(
    request.forkedSession.id,
    request.forkedSession.directory,
    experience,
  )
  await focusForkedConversationAfterSelect({
    authority,
    forkedID: request.forkedSession.id,
    selecting,
    focusOrigin,
  })
}

async function focusForkedConversationAfterSelect(input: {
  authority: ReturnType<typeof captureApiAuthority>
  forkedID: string
  selecting: Promise<void>
  focusOrigin: Element | null
  initialDraft?: string
}): Promise<void> {
  const { authority, forkedID, selecting, focusOrigin, initialDraft } = input
  const admission = workspaceAdmissionSequence
  try {
    await selecting
  } catch (error) {
    if (!isApiAuthorityCurrent(authority) || admission !== workspaceAdmissionSequence) return
    throw error
  }
  const selected = boardStore.selectedSource
  if (!isApiAuthorityCurrent(authority) || admission !== workspaceAdmissionSequence ||
    selected?.kind !== "session" || selected.id !== forkedID) return

  const owner = forkSelection()
  const startedAt = Date.now()
  const focusWhenReady = () => {
    if (!isApiAuthorityCurrent(authority) || !sameForkSelection(owner, forkSelection()) || hasBlockingModalLayer()) return
    const active = document.activeElement
    if (active && active !== document.body && active !== document.documentElement && active !== focusOrigin) return
    const target = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    if (
      target?.isConnected &&
      !target.disabled &&
      target.getClientRects().length &&
      !target.closest('[inert], [hidden], [aria-hidden="true"]')
    ) {
      target.focus({ preventScroll: true })
      if (!initialDraft) return
      try {
        const length = target.value.length
        target.setSelectionRange(length, length)
      } catch {
        /* detached native input */
      }
      return
    }
    if (initialDraft && Date.now() - startedAt < 3000) window.requestAnimationFrame(focusWhenReady)
  }
  queueMicrotask(focusWhenReady)
}

export async function renameWorkLedgerChat(
  row: WorkLedgerChatRow,
  presentation?: WorkLedgerRenamePresentation,
): Promise<void> {
  const authority = captureApiAuthority()
  await showAppDialog({
    ...presentation,
    title: t("work_ledger.action.rename_chat"),
    input: true,
    inputLabel: t("work_ledger.action.rename_placeholder"),
    inputPlaceholder: t("work_ledger.action.rename_placeholder"),
    inputValue: row.title || row.sessionID,
    inputMaxLength: 200,
    inputRequired: true,
    inputRequiredMessage: t("dialog.input_required"),
    cancel: true,
    okLabel: t("common.ok"),
    onConfirm: async (value) => {
      const title = String(value || "").trim()
      if (title === (row.title || "").trim()) return
      assertApiAuthorityCurrent(authority)
      await renameConversationSession(
        { sessionID: row.sessionID, directory: row.directory, experience: row.experience, authority },
        title,
      )
      if (!isApiAuthorityCurrent(authority)) return
      runPostCommitUiEffect({ id: `chat:rename:${row.sessionID}`, title: t("work_ledger.action.rename_chat") }, () =>
        refreshWorkLedgerViews({ sessionID: row.sessionID, conversationExperience: row.experience }),
      )
    },
  })
}

export async function archiveWorkLedgerChat(row: WorkLedgerChatRow): Promise<void> {
  const authority = captureApiAuthority()
  const activeBefore = document.activeElement
  const headerTrigger = document.querySelector<HTMLElement>('[data-ui="chat-title-more"]')
  const wasSelected = boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === row.sessionID
  const focusMayDrop =
    !activeBefore ||
    activeBefore === document.body ||
    activeBefore === document.documentElement ||
    (activeBefore instanceof HTMLElement &&
      Boolean(
        activeBefore.closest(
          '.chat-header, .chat-header-title, [data-ui="chat-title-menu"], [data-ui="chat-title-actions"], [role="menu"]',
        ) ||
          activeBefore.dataset.ui === "chat-title-archive" ||
          activeBefore.dataset.ui === "chat-title-more",
      ))
  await setConversationSessionArchived(
    { sessionID: row.sessionID, directory: row.directory, experience: row.experience, authority },
    true,
  )
  if (!isApiAuthorityCurrent(authority)) return
  const scheduleComposerFocus = (expectedEpoch: number) => {
    if (!focusMayDrop) return
    const startedAt = Date.now()
    const restoreComposerFocus = () => {
      if (!isApiAuthorityCurrent(authority) || boardStore.selectEpoch !== expectedEpoch) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      if (hasBlockingModalLayer()) {
        if (Date.now() - startedAt < 1500) window.requestAnimationFrame(restoreComposerFocus)
        return
      }
      const active = document.activeElement
      const lostOrHeader =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        !active.isConnected ||
        active === headerTrigger ||
        active === activeBefore
      if (!lostOrHeader) return
      const composer = document.querySelector<HTMLTextAreaElement>(
        '#chatTextarea:not(:disabled), #solidChatComposer textarea:not(:disabled), [data-ui="chat-composer-input"]:not(:disabled)',
      )
      if (
        composer?.isConnected &&
        !composer.disabled &&
        composer.getClientRects().length &&
        !composer.closest('[inert], [hidden], [aria-hidden="true"]')
      ) {
        composer.focus({ preventScroll: true })
        return
      }
      if (Date.now() - startedAt < 1500) window.requestAnimationFrame(restoreComposerFocus)
    }
    window.requestAnimationFrame(restoreComposerFocus)
  }
  if (boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === row.sessionID) {
    const selectionEpoch = beginWorkspaceSelection()
    void selectTask("", { selectionEpoch })
      .then(() => {
        if (!isApiAuthorityCurrent(authority) || boardStore.selectEpoch !== selectionEpoch) return
        scheduleComposerFocus(selectionEpoch)
      })
      .catch((error) => {
        runPostCommitUiEffect(
          { id: `chat:archive-selection-cleanup:${row.sessionID}`, title: t("committed.archive_chat") },
          () =>
            reportWarning({
              id: `chat:archive-selection-cleanup:${row.sessionID}`,
              title: t("common.error"),
              message: formatErrorSummary(error),
              details: formatErrorDetails(error),
            }),
        )
      })
  } else if (wasSelected && boardStore.selectedSource === null) {
    scheduleComposerFocus(boardStore.selectEpoch)
  }
  runPostCommitUiEffect({ id: `chat:archive-refresh:${row.sessionID}`, title: t("committed.archive_chat") }, () =>
    refreshWorkLedgerViews({
      sessionID: row.sessionID,
      conversationExperience: row.experience,
      forkSourceSessionID: row.fork?.sourceSessionID,
    }),
  )
}

export async function setActiveWorkLedgerItemPinned(
  row: WorkLedgerTaskRow | WorkLedgerMissionRow | WorkLedgerChatRow,
  pinned: boolean,
): Promise<void> {
  const authority = captureApiAuthority()
  await setWorkLedgerItemPinned({ row, pinned, authority })
  if (!isApiAuthorityCurrent(authority)) return
  if (row.kind === "task") refreshWorkLedgerViews({ taskID: row.id })
  else
    refreshWorkLedgerViews({
      sessionID: row.sessionID,
      conversationExperience: row.kind === "chat" ? row.experience : undefined,
    })
}

function assertDebugSelectionCurrent(source: BoardSource): void {
  const current = boardStore.selectedSource
  if (!current || current.kind !== source.kind || current.id !== source.id) {
    throw new Error(`Conversation selection changed while collecting debug information; retry the copy action`)
  }
  const expectedDirectory = normalizeDebugDirectory(source.directory)
  const currentDirectory = normalizeDebugDirectory(current.directory)
  if (expectedDirectory && currentDirectory && expectedDirectory !== currentDirectory) {
    throw new Error(`Conversation directory changed while collecting debug information; retry the copy action`)
  }
}

export async function openExpertSquadMarketForProject(projectDirectory?: string): Promise<void> {
  const requestedDirectory = projectDirectory?.trim() ?? ""
  if (requestedDirectory && requestedDirectory !== activeDirectory().trim()) {
    const admission = await requestWorkspaceSelection()
    if (admission.kind === "unchanged") return
    const applied = await applyDirectory(requestedDirectory, {
      selectionEpoch: admission.epoch,
      save: false,
      persist: false,
      restoreWorkspace: false,
    })
    if (!applied) throw new DOMException("Project navigation superseded", "AbortError")
  } else if (!requestedDirectory && !activeDirectory().trim()) {
    const admission = await requestWorkspaceSelection()
    if (admission.kind === "unchanged") return
    await resolveGlobalComposerProject({ kind: "admitted", selectionEpoch: admission.epoch }).promise
  }
  await openConfigDialog("expert-squad-install")
}

export async function searchProjectMarketExpertSquads(
  projectDirectory: string,
  query: string,
  productPillar: ProductPillar,
): Promise<readonly ExpertSquadMarketIndexItem[]> {
  const page = await loadExpertSquadMarket(projectDirectory, {
    query: query.trim().slice(0, 500),
    availability: "available",
    productPillar,
    limit: 3,
  })
  return page.entries
}

export function installMissionMarketExpertSquad(projectDirectory: string, item: ExpertSquadMarketIndexItem) {
  return installExpertSquadMarketPackage(projectDirectory, item, "project")
}

export async function openMissionMarketExpertSquad(item: ExpertSquadMarketIndexItem): Promise<void> {
  const opened = await nativeOpen(
    expertSquadPublicMarketURL({ namespace: item.namespace, id: item.id, locale: localeTag() }),
  )
  if (!opened) throw new Error(t("mission_board.create.market_open_unavailable"))
}

export async function copyActiveConversationDebug(ownsAction: () => boolean): Promise<void> {
  if (!ownsAction()) return
  const initialSource = boardStore.selectedSource
  const selectedSource = initialSource ? ({ ...initialSource } as BoardSource) : null
  const taskSelectionError = boardStore.taskSelectionError
  const selectedTaskFailure =
    selectedSource?.kind === "task" && taskSelectionError?.taskID === selectedSource.id ? taskSelectionError : null
  if (!selectedSource) throw new Error("No active Task or Chat")
  selectedSource.directory = requireDebugProjectDirectory(
    String(selectedSource.directory ?? "").trim() ||
      (selectedSource.kind === "session" ? (optionalConversationSourceDirectory(selectedSource) ?? "") : ""),
    t("chat.debug_copy_project_directory_unavailable"),
  )
  assertDebugSelectionCurrent(selectedSource)
  const persistedChat =
    selectedSource.kind === "session"
      ? await loadPersistedChatDebugProjection({
          sessionID: selectedSource.id,
          directory: String(selectedSource.directory),
        })
      : undefined
  if (!ownsAction()) return
  assertDebugSelectionCurrent(selectedSource)
  const taskRootIngressDebug =
    selectedSource.kind === "task"
      ? await apiJson<TaskDebugTaskRootIngressesResponse>(
          taskScopedPath(selectedSource.id, String(selectedSource.directory), "/debug/task-root-ingresses"),
        )
      : undefined
  if (!ownsAction()) return
  assertDebugSelectionCurrent(selectedSource)
  const board = boardStore.board
  function isTaskBoard(value: Board | null): value is TaskBoard {
    return Boolean(value?.task)
  }
  const debugCardTree =
    selectedSource.kind === "session"
      ? ({ cards: { ...cardTreeStore.cards }, order: [...cardTreeStore.order] } as typeof cardTreeStore)
      : cardTreeStore
  const blob =
    selectedSource.kind === "session"
      ? buildChatDebugBlob(board?.kind === "session" ? board : undefined, selectedSource, debugCardTree, persistedChat!)
      : selectedTaskFailure
        ? buildTaskSelectionErrorDebugBlob(selectedTaskFailure, appStore.enginePaths)
        : buildTaskDebugBlob(isTaskBoard(board) ? {
            ...board,
            ...(taskRootIngressDebug?.status === "available" ? { taskRootIngresses: taskRootIngressDebug.entries } : {}),
            ...(taskRootIngressDebug?.status === "unavailable" ? { taskRootIngressDebugError: taskRootIngressDebug.error } : {}),
          } : undefined, selectedSource, appStore.enginePaths)
  if (!blob) {
    throw new Error(selectedSource.kind === "session" ? "No active chat session" : "No active task")
  }
  if (ownsAction()) await writeDebugClipboard(blob)
}

export async function renameActiveWorkLedgerItem(
  row: WorkLedgerTaskRow | WorkLedgerMissionRow | WorkLedgerChatRow,
): Promise<void> {
  if (row.kind === "mission") return renameWorkLedgerMission(row)
  if (row.kind === "chat") return renameWorkLedgerChat(row)
  return renameWorkLedgerTask(row)
}

export async function archiveActiveWorkLedgerItem(
  row: WorkLedgerTaskRow | WorkLedgerMissionRow | WorkLedgerChatRow,
): Promise<void> {
  if (row.kind === "mission") return archiveWorkLedgerMission(row)
  if (row.kind === "chat") return archiveWorkLedgerChat(row)
  return archiveWorkLedgerTask(row)
}
