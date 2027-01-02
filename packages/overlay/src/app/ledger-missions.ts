import {
  type WorkLedgerMissionRow,
  distinctProjectDirectories,
  workLedgerArchiveLabel,
  workLedgerPresentationStatus,
  workLedgerProject,
  workLedgerProjectDirectories,
  workLedgerSessionExecution,
} from "../services/work-ledger"
import { projectLedgerDisplayName } from "../utils/project-directory"
import { captureArchiveFocusIntent, scheduleArchivedComposerFocus } from "./ledger-item-actions"
import {
  type WorkspaceSettingsDismissal, openMissionSession, assertUserNavigationCurrent, openMissionWithUILifecycle,
  focusReadyComposerForSelection,
} from "./navigation"
import { captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { onAuthChange, sameConnectionIdentity } from "../services/api-state"
import { isUncertainMutationReceipt } from "../services/mutation-receipt"
import { projectDirectoryKey } from "../utils/project-directory"
import { randomUUID } from "../utils/random-id"
import type { MissionDeletion } from "../services/mission-deletion"
import { t } from "../utils/i18n"
import { showAppDialog } from "../services/app-dialog"
import {
  requestWorkspaceSelection, ownsWorkspaceSelection, activeDirectory, supersedePendingWorkspaceSelection,
  beginWorkspaceSelection,
} from "../services/workspace"
import { resetCenterWorkbenchToPrimaryPanel } from "./dock"
import { composerIntent, refreshWorkLedgerViews, setPrimaryWorkspaceSurface } from "./composer-runtime"
import { composerWorkspaceLocation, initialSelectionWorkspaceLocation, pushWorkspaceLocation } from "../services/workspace-location"
import {
  wakeMission,
  createMissionDraft,
  type MissionRecord,
  dispatchMission,
  deleteMission,
  abortMission,
  downloadMissionProjectArchive,
  renameMission,
  setMissionArchived,
} from "../services/mission"
import { runPostCommitUiEffect, formatErrorDetails, reportWarning, reportSuccess } from "../services/diagnostics"
import { formatErrorSummary } from "../utils/error-details"
import { captureArchiveSelection } from "../services/conversation-session"
import { boardStore } from "../store/board"

export class MissionDispatchOpenError extends Error {
  readonly mission: MissionRecord
  readonly openCause: unknown
  constructor(mission: MissionRecord, cause: unknown) {
    super("Mission started, but opening the Mission conversation failed", { cause })
    this.name = "MissionDispatchOpenError"
    this.mission = mission
    this.openCause = cause
  }
}
import { batch } from "solid-js"
import { setRightDockVisible } from "../store/right-dock"
import { rsiDockExpanded, setRsiDockExpanded } from "../store/rsi-dock"
import type { MissionManualCreateRequest, MissionCreateRequest } from "../components/MissionCreateDialog"
import { selectTask } from "../services/task"
import {
  settleMissionDraftModel,
  resolveMissionDraftDispatchModel,
  resolveMissionModel,
} from "../services/composer-model"
import { reportOverlayRuntimeError } from "./diagnostics"
import type { WorkLedgerRenamePresentation } from "../components/WorkLedger"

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

export function openConversationsSurface(): void {
  if (rsiDockExpanded()) setRsiDockExpanded(false)
  setPrimaryWorkspaceSurface("conversation")
  const selected = boardStore.selectedSource
  const location =
    (selected ? initialSelectionWorkspaceLocation(selected) : null) ??
    composerWorkspaceLocation(activeDirectory(), composerIntent())
  pushWorkspaceLocation(location)
}

export function openMissionBoard(): void {
  supersedePendingWorkspaceSelection()
  batch(() => {
    setRightDockVisible(false)
    if (rsiDockExpanded()) setRsiDockExpanded(false)
    setPrimaryWorkspaceSurface("mission-board")
  })
  pushWorkspaceLocation({ kind: "mission-board" })
  queueMicrotask(() => document.getElementById("missionBoardTitle")?.focus())
}

export function missionBoardProjectDirectories(): string[] {
  const currentDirectory = activeDirectory().trim()
  const projects = workLedgerProjectDirectories()
  return currentDirectory ? distinctProjectDirectories([currentDirectory, ...projects]) : projects
}

export async function createMissionBoardDraft(input: MissionManualCreateRequest): Promise<MissionRecord> {
  const authority = captureApiAuthority()
  const resolved = await resolveMissionModel(input.directory, authority).catch(() => undefined)
  assertApiAuthorityCurrent(authority)
  const receipt = await createMissionDraft({ ...input, authority })
  const { created, modelError } = await settleMissionDraftModel(receipt, input.directory, authority, resolved)
  if (!isApiAuthorityCurrent(authority)) return created
  runPostCommitUiEffect({ id: `mission:draft:${created.sessionID}`, title: t("committed.mission") }, () => {
    refreshWorkLedgerViews({ sessionID: created.sessionID })
    if (modelError !== undefined) reportWarning({
      id: `mission:draft-model:${created.sessionID}`,
      title: t("chat.model_config_failed_title"),
      message: formatErrorSummary(modelError),
      details: formatErrorDetails(modelError),
    })
  })
  return created
}

async function admitMissionModel(directory: string, resolve: () => Promise<{ model: string; variant?: string }>) {
  let selection: Awaited<ReturnType<typeof resolve>>
  const admission = await requestWorkspaceSelection({ kind: "project", directory }, async () => {
    selection = await resolve()
  })
  if (admission.kind === "unchanged") return
  return { ...selection, selectionEpoch: admission.epoch }
}

export async function createMissionBoardWithAI(input: MissionCreateRequest): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const admitted = await admitMissionModel(input.directory, () => resolveMissionModel(input.directory, authority))
  assertApiAuthorityCurrent(authority)
  if (!admitted) return
  const { model, variant, selectionEpoch } = admitted
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Mission action superseded", "AbortError")
  const result = await wakeMission({
    model,
    variant,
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
  resetCenterWorkbenchToPrimaryPanel("mission", false, input.directory)
  await openMissionSession(result, input.directory, selectionEpoch, authority)
  assertUserNavigationCurrent(selectionEpoch)
  focusReadyComposerForSelection(selectionEpoch, authority, focusOrigin)
}

// An unconfirmed dispatch survives board remounts and managed server rotations.
const pendingDispatches = new Map<string, { authority: ApiAuthority; input: string; requestID: string }>()
onAuthChange(() => {
  for (const [key, pending] of pendingDispatches) {
    if (!sameConnectionIdentity(pending.authority)) pendingDispatches.delete(key)
  }
})

function dispatchTargetKey(target: Pick<MissionRecord, "directory" | "missionID" | "sessionID">): string {
  return JSON.stringify([projectDirectoryKey(target.directory), target.missionID, target.sessionID])
}

export async function dispatchMissionBoardDraft(mission: MissionRecord): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const { missionID, sessionID, directory, productPillar } = mission
  const prompt = mission.pendingPrompt?.text
  if (!prompt) throw new Error(t("mission_board.dispatch_changed"))
  const key = dispatchTargetKey(mission)
  const admitted = await admitMissionModel(directory, () => resolveMissionDraftDispatchModel({ sessionID, directory, authority }))
  assertApiAuthorityCurrent(authority)
  if (!admitted) return
  const { model, variant, selectionEpoch } = admitted
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Mission action superseded", "AbortError")
  const input = JSON.stringify({ prompt, model, variant })
  const previous = pendingDispatches.get(key)
  const requestID = previous?.input === input ? previous.requestID : randomUUID()
  pendingDispatches.set(key, { authority, input, requestID })
  const retire = () => {
    if (pendingDispatches.get(key)?.requestID === requestID) pendingDispatches.delete(key)
  }
  let result: Awaited<ReturnType<typeof dispatchMission>>
  try {
    result = await dispatchMission({ missionID, directory, authority, expectedRequest: prompt }, model, requestID, variant)
    if (result?.missionID !== missionID || result.sessionID !== sessionID ||
        result.productPillar !== productPillar || result.created !== false) {
      throw new Error(t("mission_board.action_failed"))
    }
  } catch (error) {
    if (!isUncertainMutationReceipt(error)) retire()
    throw error
  }
  retire()
  if (!isApiAuthorityCurrent(authority)) return
  refreshWorkLedgerViews()
  assertUserNavigationCurrent(selectionEpoch)
  resetCenterWorkbenchToPrimaryPanel("mission", false, directory)
  try {
    await openMissionSession(result, directory, selectionEpoch, authority)
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error
    throw new MissionDispatchOpenError(mission, error)
  }
  assertUserNavigationCurrent(selectionEpoch)
  focusReadyComposerForSelection(selectionEpoch, authority, focusOrigin)
}

export async function confirmDeleteMissionBoardMission(
  mission: MissionDeletion,
  opener: HTMLButtonElement | undefined,
  signal: AbortSignal,
): Promise<boolean> {
  const displayTitle = mission.displayTitle || mission.title || mission.missionID
  const description = t("mission_board.delete.confirm", { title: displayTitle })
  const projectName =
    mission.projectLabel ||
    projectLedgerDisplayName({
      directory: mission.directory,
      customName: workLedgerProject(mission.directory)?.title,
      unknownName: "",
      implicitProjectName: t("work_ledger.implicit_project"),
    })
  const projectContext = [projectName, mission.directory].filter(Boolean).join("\n")
  const confirmation = await showAppDialog({
    signal,
    title: t("mission_board.delete.title"),
    message: projectContext ? [description, projectContext].join("\n\n") : description,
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
  const selection = captureArchiveSelection({
    kind: "mission",
    missionID: mission.missionID,
    sessionID: mission.sessionID,
    directory: mission.directory,
    authority,
  })
  const deleted = await deleteMission(
    { missionID: mission.missionID, directory: mission.directory, authority },
    {
      surface: "overlay.work_ledger",
      reason: "Operator permanently deleted the Mission from Mission Board",
    },
  )
  if (!isApiAuthorityCurrent(authority)) return deleted
  if (!deleted) throw new Error(t("mission_board.delete.failed"))
  pendingDispatches.delete(dispatchTargetKey(mission))

  if (selection.cleanupEpoch() !== undefined) {
    runPostCommitUiEffect(
      { id: `mission:delete-selection:${mission.missionID}`, title: t("committed.mission") },
      () => {
        void selectTask("", { selectionEpoch: beginWorkspaceSelection(), authority }).catch((error) =>
          reportOverlayRuntimeError("mission-board.delete-selection", error),
        )
      },
    )
  }
  refreshWorkLedgerViews()
  reportSuccess({
    id: `mission:delete:${mission.missionID}`,
    title: t("mission_board.delete.succeeded"),
    message: mission.displayTitle || mission.title || mission.missionID,
  })
  return true
}

export async function abortWorkLedgerMission(row: WorkLedgerMissionRow): Promise<void> {
  if (!row.stopRevision) return
  const authority = captureApiAuthority()
  const ok = await abortMission(
    { missionID: row.missionID, directory: row.directory, authority },
    {
      surface: "overlay.work_ledger",
      expectedStopRevision: row.stopRevision,
      reason: "Operator aborted the Mission from Work Ledger",
    },
  )
  if (!isApiAuthorityCurrent(authority)) return
  if (!ok) throw new Error(t("mission.error.action.abort"))
  refreshWorkLedgerViews()
}

export async function downloadWorkLedgerMission(row: WorkLedgerMissionRow): Promise<void> {
  const authority = captureApiAuthority()
  const result = await downloadMissionProjectArchive({ missionID: row.missionID, directory: row.directory })
  if (!isApiAuthorityCurrent(authority) || result === "cancelled") return
  reportSuccess({
    id: `mission:download-project:${row.missionID}`,
    title: result === "saved" ? t("work_ledger.action.project_saved") : t("work_ledger.action.mission_download_started"),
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

export async function archiveWorkLedgerMission(
  row: WorkLedgerMissionRow,
  displayTitle?: string,
  returnFocusTarget?: () => HTMLElement | null,
): Promise<boolean> {
  const authority = captureApiAuthority()
  const focusIntent = captureArchiveFocusIntent()
  const latest = workLedgerSessionExecution(row.sessionID)
  const isRunning =
    workLedgerPresentationStatus(row) === "active" ||
    (latest?.kind === "mission" && workLedgerPresentationStatus(latest) === "active")
  if (isRunning) {
    const fallbackTarget =
      focusIntent.headerTrigger?.isConnected
        ? focusIntent.headerTrigger
        : focusIntent.activeBefore instanceof HTMLElement && focusIntent.activeBefore.isConnected
          ? focusIntent.activeBefore
          : null
    const baseTitle = row.title || row.missionID
    const resolvedTitle =
      displayTitle?.trim() ||
      (row.disambiguator?.trim() ? `${baseTitle} (${row.disambiguator.trim()})` : baseTitle)
    const archiveActionLabel = workLedgerArchiveLabel(row)
    const archiveTitle = archiveActionLabel.replace(/[.。]\s*$/, "")
    const projectName = projectLedgerDisplayName({
      directory: row.directory,
      customName: workLedgerProject(row.directory)?.title,
      unknownName: "",
      implicitProjectName: t("work_ledger.implicit_project_row"),
    })
    const projectContext = [projectName, row.directory].filter(Boolean).join("\n")
    const description = t("work_ledger.stop_confirm.message", { title: resolvedTitle })
    const archiveEffect = t("work_ledger.archive_mission_confirm_effect")
    const confirmation = await showAppDialog({
      title: archiveTitle,
      message: [description, archiveEffect, projectContext].filter(Boolean).join("\n\n"),
      cancel: true,
      okLabel: archiveTitle,
      okTone: "danger",
      openingGuard: () => isApiAuthorityCurrent(authority),
      returnFocusTarget: () => {
        const explicit = returnFocusTarget?.()
        if (explicit?.isConnected) return explicit
        return fallbackTarget?.isConnected ? fallbackTarget : null
      },
    })
    if (!confirmation.confirmed || !isApiAuthorityCurrent(authority)) return false
  }
  const selection = captureArchiveSelection({
    kind: "mission", sessionID: row.sessionID, directory: row.directory, authority,
  })
  await setMissionArchived(
    { missionID: row.missionID, sessionID: row.sessionID, directory: row.directory, authority },
    true,
    {
      surface: "overlay.work_ledger",
      reason: "Operator archived the Mission from Work Ledger",
    },
  )
  if (!isApiAuthorityCurrent(authority)) return true
  if (selection.cleanupEpoch() !== undefined) {
    const nextEpoch = beginWorkspaceSelection()
    scheduleArchivedComposerFocus(focusIntent, nextEpoch, authority)
    void selectTask("", { selectionEpoch: nextEpoch, authority }).catch((error) => {
      runPostCommitUiEffect(
        { id: `mission:archive-selection-cleanup:${row.missionID}`, title: t("committed.archive_mission") },
        () =>
          reportWarning({
            id: `mission:archive-selection-cleanup:${row.missionID}`,
            title: t("common.error"),
            message: formatErrorSummary(error),
            details: formatErrorDetails(error),
          }),
      )
    })
  }
  runPostCommitUiEffect({ id: `mission:archive-refresh:${row.missionID}`, title: t("committed.archive_mission") }, () =>
    refreshWorkLedgerViews(),
  )
  return true
}
