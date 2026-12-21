import type { Board, TaskBoard } from "../store/board"
import type { TaskDebugTaskRootIngressesResponse } from "@opencorvus-ai/sdk"
import {
  type WorkLedgerTaskRow,
  type WorkLedgerChatRow,
  type ConversationStopTarget,
  type WorkLedgerMissionRow,
  workLedgerProjectDirectories,
  setWorkLedgerItemPinned,
} from "../services/work-ledger"
import {
  type WorkspaceSettingsDismissal,
  selectTaskWithUILifecycle,
  selectConversationWithUILifecycle,
  openMissionSession,
  assertUserNavigationCurrent,
  focusComposerInput,
  openMissionWithUILifecycle,
} from "./navigation"
import { captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent, apiJson } from "../services/api"
import type { MissionDeletion } from "../services/mission-deletion"
import { t, localeTag } from "../utils/i18n"
import { appStore } from "../store/app"
import { showAppDialog } from "../services/app-dialog"
import {
  requestWorkspaceSelection,
  ownsWorkspaceSelection,
  applyDirectory,
  deleteProjectState,
  activeDirectory,
  leaveUnavailableProject,
  openDirectory,
  renameProjectRecord,
  chooseWorkspaceDirectory,
  promoteAnonymousProject,
  supersedePendingWorkspaceSelection,
  beginWorkspaceSelection,
  resolveGlobalComposerProject,
} from "../services/workspace"
import { resetCenterWorkbenchToPrimaryPanel } from "./dock"
import {
  setMissionLauncherSubmitting,
  refreshWorkLedgerViews,
  setComposerIntent,
  setPrimaryWorkspaceSurface,
} from "./composer-runtime"
import {
  wakeMission,
  type MissionRecord,
  createMissionDraft,
  dispatchMission,
  deleteMission,
  abortMission,
  downloadMissionProjectArchive,
  renameMission,
  setMissionArchived,
} from "../services/mission"
import { closeConfigDialog, openConfigDialog } from "../services/config-dialog-control"
import { projectComposerIntent } from "../services/project-composer-preferences"
import { settingsStore, bumpWorkspaceEpoch } from "../store/settings"
import { type ProjectActionPresentation } from "../components/ProjectLedgerGroup"
import {
  runPostCommitUiEffect,
  reportError,
  formatErrorDetails,
  reportWarning,
  reportSuccess,
} from "../services/diagnostics"
import { boardStore, setBoardStore, type BoardSource } from "../store/board"
import { projectDirectoryKey } from "../utils/project-directory"
import { batch } from "solid-js"
import { setRightDockVisible } from "../store/right-dock"
import { type MissionManualCreateRequest, type MissionCreateRequest } from "../components/MissionCreateDialog"
import { selectTask, cancelTask, downloadTaskProjectArchive, renameTask, setTaskArchived } from "../services/task"
import { reportOverlayRuntimeError } from "./diagnostics"
import { type WorkLedgerRenamePresentation } from "../components/WorkLedger"
import {
  stopConversationSession,
  renameConversationSession,
  setConversationSessionArchived,
} from "../services/conversation-session"
import { type SessionForkIsolation, forkConversationSession } from "../services/session-fork"
import {
  type ComposerDraftRevision,
  clearComposerDraftRevision, reportDraftFailure,
  setComposerDraft,
  workspaceComposerDraftKey,
} from "../services/composer-draft"
import { normalizeDebugDirectory } from "../utils/debug-text"
import { type ProductPillar } from "@opencorvus-ai/transport-protocol"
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
  resetCenterWorkbenchToPrimaryPanel("mission", false, projectDirectory)
  setMissionLauncherSubmitting(true)
  try {
    const result = await wakeMission({
      authority,
      directory: projectDirectory,
      text: t("multica_import.mission_request"),
      model,
      productPillar: "code",
      expertSquadIDs: [],
    })
    if (!isApiAuthorityCurrent(authority)) return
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
  const admission = await requestWorkspaceSelection()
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

export async function deleteWorkLedgerProject(
  directory: string,
  presentation: ProjectActionPresentation,
): Promise<void> {
  const authority = captureApiAuthority()
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.delete_missing_directory"))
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
  const diagnosticID =
    outcome.status === "deleted"
      ? `project:delete:${outcome.result.projectID}`
      : `project:delete:already-absent:${projectDirectory}`
  runPostCommitUiEffect({ id: `${diagnosticID}:close`, title: t("committed.project") }, () => {
    if (activeDirectory().trim() === projectDirectory) {
      void leaveUnavailableProject(projectDirectory).catch((error) => {
        reportError({
          id: `${diagnosticID}:directory-free-workspace`,
          title: t("committed.workspace"),
          message: error instanceof Error ? error.message : String(error),
          details: formatErrorDetails(error),
        })
      })
    }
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

export async function openWorkLedgerMission(
  row: WorkLedgerMissionRow,
  dismissSettings?: WorkspaceSettingsDismissal,
): Promise<void> {
  await openMissionWithUILifecycle(
    {
      missionID: row.missionID,
      sessionID: row.sessionID,
      created: false,
      productPillar: row.productPillar,
      title: row.title,
    },
    row.directory,
    dismissSettings,
  )
}

export function openMissionBoard(): void {
  supersedePendingWorkspaceSelection()
  batch(() => {
    setRightDockVisible(false)
    setPrimaryWorkspaceSurface("mission-board")
  })
  queueMicrotask(() => document.getElementById("missionBoardTitle")?.focus())
}

export function missionBoardProjectDirectories(): string[] {
  const currentDirectory = activeDirectory().trim()
  return [...new Set([...(currentDirectory ? [currentDirectory] : []), ...workLedgerProjectDirectories()])]
}

export async function createMissionBoardDraft(input: MissionManualCreateRequest): Promise<MissionRecord> {
  const authority = captureApiAuthority()
  const created = await createMissionDraft({ ...input, authority })
  assertApiAuthorityCurrent(authority)
  refreshWorkLedgerViews({ sessionID: created.sessionID })
  return created
}

export async function createMissionBoardWithAI(input: MissionCreateRequest): Promise<void> {
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection()
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") return
  const selectionEpoch = admission.epoch
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Mission action superseded", "AbortError")
  resetCenterWorkbenchToPrimaryPanel("mission", false, input.directory)
  const result = await wakeMission({
    authority,
    directory: input.directory,
    text: input.request,
    productPillar: input.productPillar,
    expertSquadIDs: input.expertSquadIDs,
    requestID: input.requestID,
  })
  refreshWorkLedgerViews()
  assertUserNavigationCurrent(selectionEpoch)
  if (!isApiAuthorityCurrent(authority)) return
  await openMissionSession(result, input.directory, selectionEpoch, authority)
  assertUserNavigationCurrent(selectionEpoch)
}

export async function dispatchMissionBoardDraft(mission: MissionRecord): Promise<void> {
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection()
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") return
  const selectionEpoch = admission.epoch
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Mission action superseded", "AbortError")
  resetCenterWorkbenchToPrimaryPanel("mission", false, mission.directory)
  const result = await dispatchMission({ missionID: mission.missionID, directory: mission.directory, authority })
  if (!isApiAuthorityCurrent(authority)) return
  refreshWorkLedgerViews()
  assertUserNavigationCurrent(selectionEpoch)
  await openMissionSession(result, mission.directory, selectionEpoch, authority)
  assertUserNavigationCurrent(selectionEpoch)
}

export async function confirmDeleteMissionBoardMission(
  mission: MissionDeletion,
  opener: HTMLButtonElement | undefined,
  signal: AbortSignal,
): Promise<boolean> {
  const confirmation = await showAppDialog({
    signal,
    title: t("mission_board.delete.title"),
    message: t("mission_board.delete.confirm", { title: mission.title || mission.missionID }),
    cancel: true,
    okLabel: t("common.delete"),
    okTone: "danger",
    returnFocusTarget: () => opener ?? null,
  })
  return confirmation.confirmed
}

export async function deleteMissionBoardMission(mission: MissionDeletion): Promise<boolean> {
  const { authority } = mission
  assertApiAuthorityCurrent(authority)
  const deleted = await deleteMission(
    { missionID: mission.missionID, directory: mission.directory, authority },
    {
      surface: "overlay.work_ledger",
      reason: "Operator permanently deleted the Mission from Mission Board",
    },
  )
  if (!isApiAuthorityCurrent(authority)) return deleted
  if (!deleted) throw new Error(t("mission_board.delete.failed"))

  if (boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === mission.sessionID) {
    runPostCommitUiEffect(
      { id: `mission:delete-selection:${mission.missionID}`, title: t("committed.mission") },
      () => {
        void selectTask("", { selectionEpoch: beginWorkspaceSelection() }).catch((error) =>
          reportOverlayRuntimeError("mission-board.delete-selection", error),
        )
      },
    )
  }
  refreshWorkLedgerViews()
  reportSuccess({
    id: `mission:delete:${mission.missionID}`,
    title: t("mission_board.delete.succeeded"),
    message: mission.title || mission.missionID,
  })
  return true
}

export async function abortWorkLedgerMission(row: WorkLedgerMissionRow): Promise<void> {
  const authority = captureApiAuthority()
  const ok = await abortMission(
    { missionID: row.missionID, directory: row.directory, authority },
    {
      surface: "overlay.work_ledger",
      reason: "Operator aborted the Mission from Work Ledger",
    },
  )
  if (!isApiAuthorityCurrent(authority)) return
  if (!ok) throw new Error(t("mission.error.action.abort"))
  refreshWorkLedgerViews()
}

export async function downloadWorkLedgerMission(row: WorkLedgerMissionRow): Promise<void> {
  const authority = captureApiAuthority()
  const ok = await downloadMissionProjectArchive({ missionID: row.missionID, directory: row.directory })
  if (!isApiAuthorityCurrent(authority)) return
  if (!ok) throw new Error(t("work_ledger.action.mission_download_failed"))
  reportSuccess({
    id: `mission:download-project:${row.missionID}`,
    title: t("work_ledger.action.mission_download_started"),
    message: row.title || row.missionID,
  })
}

export async function renameWorkLedgerMission(
  row: WorkLedgerMissionRow,
  presentation?: WorkLedgerRenamePresentation,
): Promise<void> {
  const authority = captureApiAuthority()
  await showAppDialog({
    ...presentation,
    title: t("work_ledger.action.rename_mission"),
    input: true,
    inputLabel: t("work_ledger.action.rename_placeholder"),
    inputPlaceholder: t("work_ledger.action.rename_placeholder"),
    inputValue: row.title || row.missionID,
    inputMaxLength: 200,
    inputRequired: true,
    inputRequiredMessage: t("dialog.input_required"),
    cancel: true,
    okLabel: t("common.ok"),
    onConfirm: async (value) => {
      const title = String(value || "").trim()
      if (title === (row.title || "").trim()) return
      assertApiAuthorityCurrent(authority)
      await renameMission({ missionID: row.missionID, directory: row.directory, authority }, title)
      if (!isApiAuthorityCurrent(authority)) return
      runPostCommitUiEffect(
        { id: `mission:rename:${row.missionID}`, title: t("work_ledger.action.rename_mission") },
        () => refreshWorkLedgerViews({ sessionID: row.sessionID }),
      )
    },
  })
}

export async function archiveWorkLedgerMission(row: WorkLedgerMissionRow): Promise<void> {
  const authority = captureApiAuthority()
  await setMissionArchived(
    { missionID: row.missionID, sessionID: row.sessionID, directory: row.directory, authority },
    true,
    {
      surface: "overlay.work_ledger",
      reason: "Operator archived the Mission from Work Ledger",
    },
  )
  if (!isApiAuthorityCurrent(authority)) return
  if (boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === row.sessionID) {
    void selectTask("", { selectionEpoch: beginWorkspaceSelection() }).catch((error) => {
      runPostCommitUiEffect(
        { id: `mission:archive-selection-cleanup:${row.missionID}`, title: t("committed.archive_mission") },
        () =>
          reportWarning({
            id: `mission:archive-selection-cleanup:${row.missionID}`,
            title: t("common.error"),
            message: error instanceof Error ? error.message : String(error),
            details: formatErrorDetails(error),
          }),
      )
    })
  }
  runPostCommitUiEffect({ id: `mission:archive-refresh:${row.missionID}`, title: t("committed.archive_mission") }, () =>
    refreshWorkLedgerViews(),
  )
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
  const hasExplicitBoundary = Boolean(options.messageID || options.throughMessageID)
  const forked = await forkConversationSession({
    sessionID: row.sessionID,
    directory: row.directory,
    authority,
    ...(options.messageID ? { messageID: options.messageID } : {}),
    ...(options.throughMessageID ? { throughMessageID: options.throughMessageID } : {}),
    ...(options.isolation ? { isolation: options.isolation } : {}),
    ...(!hasExplicitBoundary && row.status === "active" ? { settledOnly: true } : {}),
  })
  if (!isApiAuthorityCurrent(authority)) return
  if (options.sourceDraft) {
    void clearComposerDraftRevision(options.sourceDraft).catch(reportDraftFailure)
  }
  const initialDraft = options.initialDraft?.trim()
  if (initialDraft) {
    setComposerDraft(workspaceComposerDraftKey("", forked.id, forked.directory), initialDraft)
  }
  await selectConversationWithUILifecycle(forked.id, forked.directory, row.experience)
  if (!isApiAuthorityCurrent(authority)) return
  refreshWorkLedgerViews()
  if (initialDraft) {
    queueMicrotask(() => {
      if (document.querySelector(".dialog")) return
      const target = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
      if (
        target?.isConnected &&
        !target.disabled &&
        target.getClientRects().length &&
        !target.closest('[inert], [hidden], [aria-hidden="true"]')
      ) {
        target.focus({ preventScroll: true })
        try {
          const length = target.value.length
          target.setSelectionRange(length, length)
        } catch {
          /* detached native input */
        }
      }
    })
  } else {
    focusComposerInput(focusOrigin)
  }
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
  await setConversationSessionArchived(
    { sessionID: row.sessionID, directory: row.directory, experience: row.experience, authority },
    true,
  )
  if (!isApiAuthorityCurrent(authority)) return
  if (boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === row.sessionID) {
    void selectTask("", { selectionEpoch: beginWorkspaceSelection() }).catch((error) => {
      runPostCommitUiEffect(
        { id: `chat:archive-selection-cleanup:${row.sessionID}`, title: t("committed.archive_chat") },
        () =>
          reportWarning({
            id: `chat:archive-selection-cleanup:${row.sessionID}`,
            title: t("common.error"),
            message: error instanceof Error ? error.message : String(error),
            details: formatErrorDetails(error),
          }),
      )
    })
  }
  runPostCommitUiEffect({ id: `chat:archive-refresh:${row.sessionID}`, title: t("committed.archive_chat") }, () =>
    refreshWorkLedgerViews({ sessionID: row.sessionID, conversationExperience: row.experience }),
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
