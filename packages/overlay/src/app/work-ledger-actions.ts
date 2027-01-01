import type { TaskDebugTaskRootIngressesResponse } from "@opencorvus-ai/sdk"
import {
  type WorkLedgerTaskRow, type WorkLedgerChatRow, type WorkLedgerMissionRow, setWorkLedgerItemPinned,
} from "../services/work-ledger"
import {
  type WorkspaceSettingsDismissal, selectTaskWithUILifecycle, selectConversationWithUILifecycle,
  openMissionSession, assertUserNavigationCurrent,
} from "./navigation"
import { ApiError, captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent, apiJson } from "../services/api"
import { t, localeTag } from "../utils/i18n"
import { appStore } from "../store/app"
import { showAppDialog } from "../services/app-dialog"
import {
  requestWorkspaceSelection, ownsWorkspaceSelection, applyDirectory, activeDirectory,
  resolveGlobalComposerProject,
} from "../services/workspace"
import { workspaceAdmissionSequence } from "../services/workspace/selection"
import { resetCenterWorkbenchToPrimaryPanel } from "./dock"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { setMissionLauncherSubmitting, refreshWorkLedgerViews } from "./composer-runtime"
import { wakeMission } from "../services/mission"
import { openConfigDialog } from "../services/config-dialog-control"
import { settingsStore } from "../store/settings"
import { type Board, type TaskBoard, boardStore, type BoardSource } from "../store/board"
import { MissionModelUnavailableError, resolveMissionModel } from "../services/composer-model"
import {
  type SessionForkIsolation,
  type ForkedSessionResponse,
  forkConversationSession,
  listConversationForks,
  loadTurnForkDraft,
} from "../services/session-fork"
import {
  isConversationForkPendingForSession,
  pendingConversationFork,
  setPendingConversationFork,
} from "../store/conversation-fork"
import { type ComposerDraftRevision, workspaceComposerDraftKey } from "../services/composer-draft"
import { transferForkDraft } from "../services/composer-draft-records"
import { normalizeDebugDirectory } from "../utils/debug-text"
import type { ProductPillar } from "@opencorvus-ai/transport-protocol"
import {
  type ExpertSquadMarketIndexItem, loadExpertSquadMarket, installExpertSquadMarketPackage,
  expertSquadPublicMarketURL,
} from "../services/expert-squad"
import { nativeOpen } from "../utils/native"
import {
  requireDebugProjectDirectory, buildChatDebugBlob, buildTaskSelectionErrorDebugBlob, buildTaskDebugBlob,
  writeDebugClipboard,
} from "../utils/debug-info"
import { optionalConversationSourceDirectory } from "../services/conversation"
import { loadPersistedChatDebugProjection } from "../services/session-debug"
import { taskScopedPath } from "../services/task-path"
import { cardTreeStore } from "../store/card-tree"
import { renameWorkLedgerMission, archiveWorkLedgerMission } from "./ledger-missions"
import {
  renameWorkLedgerTask, archiveWorkLedgerTask, renameWorkLedgerChat, archiveWorkLedgerChat,
} from "./ledger-item-actions"

export {
  deleteWorkLedgerProject, openWorkLedgerProjectDirectory, renameWorkLedgerProject,
  promoteWorkLedgerAnonymousProject,
} from "./ledger-projects"
export { selectWorkLedgerProject } from "./navigation"
export {
  cancelWorkLedgerTask, downloadWorkLedgerTask, renameWorkLedgerTask, archiveWorkLedgerTask,
  stopWorkLedgerChat, renameWorkLedgerChat, archiveWorkLedgerChat,
} from "./ledger-item-actions"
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
  let resolved: Awaited<ReturnType<typeof resolveMissionModel>>
  try {
    resolved = await resolveMissionModel(projectDirectory, authority)
  } catch (error) {
    if (error instanceof MissionModelUnavailableError) {
      assertApiAuthorityCurrent(authority)
      await showAppDialog({
        title: t("multica_import.model_required_title"),
        message: t("multica_import.model_required_message"),
        kind: "warning",
      })
      return
    }
    throw error
  }
  assertApiAuthorityCurrent(authority)
  const confirmation = await showAppDialog({
    title: t("multica_import.confirm_title"),
    message: t("multica_import.confirm_message", { directory: projectDirectory }),
    cancel: true,
    okLabel: t("multica_import.confirm_action"),
  })
  if (!confirmation.confirmed) return
  assertApiAuthorityCurrent(authority)
  const admission = await requestWorkspaceSelection({ kind: "project", directory: projectDirectory })
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") return
  const selectionEpoch = admission.epoch
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Mission action superseded", "AbortError")
  setMissionLauncherSubmitting(true)
  try {
    const result = await wakeMission({
      authority,
      directory: projectDirectory,
      text: `${t("multica_import.sidebar_action")}\n\n${t("multica_import.mission_request")}`,
      model: resolved.model,
      variant: resolved.variant,
      productPillar: "code",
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
  if (isConversationForkPendingForSession(pendingConversationFork(), row.sessionID)) return
  const authority = captureApiAuthority()
  const focusOrigin = document.activeElement
  const origin = forkSelection()
  const hasExplicitBoundary = Boolean(options.messageID || options.throughMessageID)
  const isolation: SessionForkIsolation = options.isolation ?? "shared"
  const requestID = crypto.randomUUID()
  const pending = { sessionID: row.sessionID, isolation }
  setPendingConversationFork(pending)
  let forked: ForkedSessionResponse
  try {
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
    refreshWorkLedgerViews(forkCompletion(forked.id, row.experience, origin, forkSelection()).change)
    let draft: Awaited<ReturnType<typeof loadTurnForkDraft>> = { text: options.initialDraft?.trim() ?? "" }
    let attachmentRestoreFailed = false
    if (options.messageID && !options.throughMessageID) {
      try {
        draft = await loadTurnForkDraft({
          sessionID: row.sessionID,
          messageID: options.messageID,
          directory: row.directory,
          targetDirectory: forked.directory,
          displayedText: draft.text,
          authority,
        })
      } catch {
        attachmentRestoreFailed = true
      }
    }
    if (options.sourceDraft || draft.text || draft.attachments?.length || draft.quotation) {
      await transferForkDraft(
        options.sourceDraft,
        workspaceComposerDraftKey("", forked.id, forked.directory),
        draft.text,
        draft.attachments,
        draft.quotation,
      )
    }
    if (!isApiAuthorityCurrent(authority) || !sameForkSelection(origin, forkSelection())) return

    const selecting = selectConversationWithUILifecycle(forked.id, forked.directory, row.experience)
    await focusForkedConversationAfterSelect({
      authority,
      forkedID: forked.id,
      selecting,
      focusOrigin,
      initialDraft: draft.text,
    })
    if (attachmentRestoreFailed && isApiAuthorityCurrent(authority)) {
      void showAppDialog({
        title: t("fork.error.turn_attachments_title"),
        message: t("fork.error.turn_attachments_failed"),
      })
    }
  } finally {
    if (pendingConversationFork() === pending) setPendingConversationFork(null)
  }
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
    if (Date.now() - startedAt < 3000) window.requestAnimationFrame(focusWhenReady)
  }
  queueMicrotask(focusWhenReady)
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
    const admission = await requestWorkspaceSelection({ kind: "project", directory: requestedDirectory })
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
  if (row.kind === "mission") {
    await archiveWorkLedgerMission(row)
    return
  }
  if (row.kind === "chat") return archiveWorkLedgerChat(row)
  return archiveWorkLedgerTask(row)
}
