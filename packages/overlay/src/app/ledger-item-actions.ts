import { type WorkLedgerTaskRow, type WorkLedgerChatRow, type ConversationStopTarget } from "../services/work-ledger"
import { captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent } from "../services/api"
import { formatLocalizedSessionTitle, isPendingDefaultConversationTitle } from "../utils/session-title"
import { t } from "../utils/i18n"
import { showAppDialog } from "../services/app-dialog"
import { workspaceAdmissionSequence } from "../services/workspace/selection"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { refreshWorkLedgerViews } from "./composer-runtime"
import { runPostCommitUiEffect, reportSuccess } from "../services/diagnostics"
import { boardStore } from "../store/board"
import { cancelTask, downloadTaskProjectArchive, renameTask, setTaskArchived } from "../services/task"
import type { WorkLedgerRenamePresentation } from "../components/WorkLedger"
import {
  stopConversationSession, renameConversationSession, setConversationSessionArchived,
} from "../services/conversation-session"

export async function cancelWorkLedgerTask(row: WorkLedgerTaskRow): Promise<void> {
  if (!row.stopRevision) return
  const authority = captureApiAuthority()
  await cancelTask(
    { taskID: row.id, directory: row.directory, authority },
    {
      surface: "overlay.work_ledger",
      expectedStopRevision: row.stopRevision,
      reason: "Operator cancelled the task from Work Ledger",
    },
  )
  if (!isApiAuthorityCurrent(authority)) return
  refreshWorkLedgerViews()
}

export async function downloadWorkLedgerTask(row: WorkLedgerTaskRow): Promise<void> {
  const authority = captureApiAuthority()
  const result = await downloadTaskProjectArchive({ taskID: row.id, directory: row.directory })
  if (!isApiAuthorityCurrent(authority) || result === "cancelled") return
  reportSuccess({
    id: `task:download-project:${row.id}`,
    title: result === "saved" ? t("work_ledger.action.project_saved") : t("task.download_project_started_title"),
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
  const focusIntent = captureArchiveFocusIntent()
  const receipt = await setTaskArchived({ taskID: row.id, directory: row.directory, authority }, true, {
    surface: "overlay.work_ledger",
    reason: "Operator archived the task from Work Ledger",
  })
  if (!receipt.settled || !isApiAuthorityCurrent(authority)) return
  if (receipt.cleanupEpoch !== undefined) {
    scheduleArchivedComposerFocus(focusIntent, receipt.cleanupEpoch, authority, receipt.admissionSequence)
  }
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

export async function renameWorkLedgerChat(
  row: WorkLedgerChatRow,
  presentation?: WorkLedgerRenamePresentation,
): Promise<void> {
  const authority = captureApiAuthority()
  const displayTitle = formatLocalizedSessionTitle(row.title || row.sessionID, {
    experience: row.experience,
    pendingDefaultTitle: isPendingDefaultConversationTitle(row),
  })
  await showAppDialog({
    ...presentation,
    title: t("work_ledger.action.rename_chat"),
    input: true,
    inputLabel: t("work_ledger.action.rename_placeholder"),
    inputPlaceholder: t("work_ledger.action.rename_placeholder"),
    inputValue: displayTitle,
    inputMaxLength: 200,
    inputRequired: true,
    inputRequiredMessage: t("dialog.input_required"),
    cancel: true,
    okLabel: t("common.ok"),
    onConfirm: async (value) => {
      const title = String(value || "").trim()
      if (title === displayTitle.trim() || title === (row.title || "").trim()) return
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

export type ArchiveFocusIntent = {
  activeBefore: Element | null
  headerTrigger: HTMLElement | null
  focusMayDrop: boolean
}

export function captureArchiveFocusIntent(): ArchiveFocusIntent {
  const activeBefore = document.activeElement
  const originatedInHeader =
    activeBefore instanceof HTMLElement &&
    Boolean(
      activeBefore.closest(
        '.chat-header, .chat-header-title, [data-ui="chat-title-menu"], [data-ui="chat-title-actions"]',
      ) ||
        activeBefore.dataset.ui === "chat-title-archive" ||
        activeBefore.dataset.ui === "chat-title-more",
    )
  const headerTrigger = originatedInHeader
    ? document.querySelector<HTMLElement>('[data-ui="chat-title-more"]')
    : null
  const focusMayDrop =
    !activeBefore ||
    activeBefore === document.body ||
    activeBefore === document.documentElement ||
    originatedInHeader ||
    (activeBefore instanceof HTMLElement && Boolean(activeBefore.closest('[role="menu"]')))
  return { activeBefore, headerTrigger, focusMayDrop }
}

export function scheduleArchivedComposerFocus(
  intent: ArchiveFocusIntent,
  expectedEpoch: number,
  authority: ReturnType<typeof captureApiAuthority>,
  expectedAdmissionSequence?: number,
): void {
  if (!intent.focusMayDrop) return
  const startedAt = Date.now()
  const restoreComposerFocus = () => {
    if (
      !isApiAuthorityCurrent(authority) ||
      boardStore.selectEpoch !== expectedEpoch ||
      (expectedAdmissionSequence !== undefined && workspaceAdmissionSequence !== expectedAdmissionSequence) ||
      boardStore.selectedSource !== null
    ) {
      return
    }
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
      active === intent.headerTrigger ||
      active === intent.activeBefore
    if (!lostOrHeader) return
    const composer = document.querySelector<HTMLTextAreaElement>(
      '#chatTextarea:not(:disabled), #solidChatComposer textarea:not(:disabled), [data-ui="chat-composer-input"]:not(:disabled), [data-ui="work-composer-input"]:not(:disabled)',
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

export async function archiveWorkLedgerChat(row: WorkLedgerChatRow): Promise<void> {
  const authority = captureApiAuthority()
  const focusIntent = captureArchiveFocusIntent()
  const receipt = await setConversationSessionArchived(
    { sessionID: row.sessionID, directory: row.directory, experience: row.experience, authority },
    true,
  )
  if (!receipt.settled || !isApiAuthorityCurrent(authority)) return
  if (receipt.cleanupEpoch !== undefined) {
    scheduleArchivedComposerFocus(focusIntent, receipt.cleanupEpoch, authority, receipt.admissionSequence)
  }
  runPostCommitUiEffect({ id: `chat:archive-refresh:${row.sessionID}`, title: t("committed.archive_chat") }, () =>
    refreshWorkLedgerViews({
      sessionID: row.sessionID,
      conversationExperience: row.experience,
      forkSourceSessionID: row.fork?.sourceSessionID,
    }),
  )
}
