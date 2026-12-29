import type { SessionDeleteResult } from "@opencorvus-ai/sdk"
import { t } from "../utils/i18n"
import { batch } from "solid-js"
import { clearBoard, setBoardStore, setSelectedSource, boardStore, type BoardSource } from "../store/board"
import type { ConversationStopTarget } from "./work-ledger"
import { messageStore, settleConfirmedStop, abortChatRequest } from "../store/messages"
import {
  conversationSessionStore,
  setConversationStore,
  beginSessionAction,
  type ConversationExperience,
  type ConversationSessionInfo,
} from "../store/conversation-session"
import { retireConversationSource, resetConversationProjection } from "./conversation"
import { stopSSE } from "./sse"
import { resetSelectedLiveCursor } from "./selected-stream-cursor"
import { settleArchiveState, requestDeletion, type ArchiveDeletionOptions } from "./archive-state"
import {
  apiJson,
  serverSettledRequest,
  captureApiAuthority,
  isApiAuthorityCurrent,
  assertApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { workspaceAdmissionSequence } from "./workspace/selection"
import { AppLog } from "../utils/log"
import { formatErrorDetails } from "./diagnostics"
import { restoreDraftComposerModel } from "./composer-model"
import { settingsStore } from "../store/settings"
import { projectDirectoryKey } from "../utils/project-directory"
import {
  assertConfirmedConversationArchive,
  canonicalSessionPath,
  claimConversationSessionForSelection,
  conversationSessionPath,
  isStandaloneConversationTarget,
  readConversationSession,
  setSessionRow,
  type ConversationSessionActionTarget,
  type ConversationSessionResponse,
} from "./conversation-session.selection"

function removeSessionRow(sessionID: string): void {
  setConversationStore("sessions", (current) => current.filter((session) => session.id !== sessionID))
}

function reconcileSessionAfterCommit(sessionID: string, operation: "archive" | "delete" | "restore", run: () => void) {
  try {
    run()
  } catch (error) {
    AppLog.error("conversation-session", t("committed.refresh"), {
      sessionID,
      operation,
      error: formatErrorDetails(error),
      diagnosticID: `conversation-session:${operation}-projection-reconcile-failed:${sessionID}`,
      diagnosticTitle: error instanceof Error ? error.message : String(error),
      diagnosticMessage: error instanceof Error ? error.message : String(error),
      diagnosticDetails: formatErrorDetails(error),
    })
  }
}

export function isConversationSource(source: BoardSource | null = boardStore.selectedSource): boolean {
  return source?.kind === "session" && source.sessionKind === "conversation"
}

export async function renameConversationSession(
  target: ConversationSessionActionTarget,
  title: string,
): Promise<boolean> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const id = target.sessionID.trim()
  const trimmed = title.trim()
  if (!id || !target.directory.trim() || !trimmed || trimmed.length > 200) {
    throw new Error("renameConversationSession: sessionID, directory, and 1-200 character title are required")
  }
  const { owns, finish } = beginSessionAction(target, authority)
  const cached = conversationSessionStore.sessions.find((item) => item.id === id)
  const standalone = isStandaloneConversationTarget(target, cached, boardStore.selectedSource)
  try {
    const response: ConversationSessionResponse = standalone
      ? {
          session: await apiJson<ConversationSessionInfo>(canonicalSessionPath(target), {
            authority,
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: trimmed }),
          }),
        }
      : await apiJson<ConversationSessionResponse>(conversationSessionPath(target), {
          authority,
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: trimmed }),
        })
    if (!owns()) return true
    setSessionRow(response.session)
    if (isConversationSource() && boardStore.selectedSource?.id === id && boardStore.board) {
      setBoardStore("board", "title", response.session.title || trimmed)
    }
    return true
  } catch (error) {
    if (owns()) console.error("[conversation-session] rename failed", { sessionID: id, error })
    throw error
  } finally {
    finish()
  }
}

export async function stopConversationSession(target: ConversationStopTarget & { authority?: ApiAuthority }): Promise<boolean> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const id = target.sessionID.trim()
  if (!id || !target.directory.trim()) throw new Error("stopConversationSession: sessionID and directory are required")
  const { owns, finish } = beginSessionAction(target, authority)
  try {
    const request = messageStore.chatRequest
    const body = target.stopKind === "foreground"
      ? { stopKind: target.stopKind, expectedInputMessageID: target.expectedInputMessageID }
      : { stopKind: target.stopKind, expectedUpdatedAt: target.expectedUpdatedAt }
    const accepted = await apiJson<boolean>(conversationSessionPath(target, "/abort"), {
      method: "POST", authority, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    })
    if (accepted !== true) return false
    if (target.stopKind === "foreground") settleConfirmedStop(request, { ...target, sessionID: id })
    return true
  } catch (error) {
    if (owns()) console.error("[conversation-session] stop failed", { sessionID: id, error })
    throw error
  } finally {
    finish()
  }
}

function confirmedDeletion(receipt: SessionDeleteResult, id: string): boolean {
  if (receipt?.ok !== true || receipt.sessionID !== id || receipt.authorizationAuditRetained !== true ||
      !Array.isArray(receipt.residue)) return false
  if (receipt.status === "tombstoned") return receipt.sessionHistoryRetained === true
  if (receipt.sessionHistoryRetained !== false || !receipt.cleanupOperationID?.trim()) return false
  return (receipt.status === "physically_deleted" && receipt.residue.length === 0) ||
    (receipt.status === "physically_deleted_with_residue" && receipt.residue.length > 0)
}

export async function deleteConversationSession(target: ConversationSessionActionTarget & ArchiveDeletionOptions): Promise<SessionDeleteResult> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const id = target.sessionID.trim()
  if (!id || !target.directory.trim()) {
    throw new Error("deleteConversationSession: sessionID and directory are required")
  }
  const { owns, finish } = beginSessionAction(target, authority)
  const selection = captureArchiveSelection({ ...target, kind: "conversation", authority })
  const cached = conversationSessionStore.sessions.find((item) => item.id === id)
  const standalone = isStandaloneConversationTarget(target, cached, boardStore.selectedSource)
  try {
    const receipt = await requestDeletion(standalone ? canonicalSessionPath(target) : conversationSessionPath(target), authority, target)
    if (!confirmedDeletion(receipt, id)) throw new Error(t("archive.delete_unconfirmed"))
    if (!owns()) return receipt
    reconcileSessionAfterCommit(id, "delete", () => {
      const epoch = selection.cleanupEpoch()
      if (epoch !== undefined) retireSelectedConversation(epoch, "delete")
      removeSessionRow(id)
    })
    return receipt
  } catch (error) {
    if (owns()) console.error("[conversation-session] delete failed", { sessionID: id, error })
    throw error
  } finally {
    finish()
  }
}

function retireSelectedConversation(epoch: number, action: "archive" | "delete") {
  abortChatRequest()
  retireConversationSource()
  stopSSE()
  resetSelectedLiveCursor()
  batch(() => {
    clearBoard()
    resetConversationProjection({ scrollIntent: "bottom", cause: `conversation-session-${action}` })
    setSelectedSource(null)
    setBoardStore("selectEpoch", epoch)
    setBoardStore("taskSwitching", false)
    restoreDraftComposerModel()
  })
}

type ArchiveTarget = { directory: string; authority: ApiAuthority } & (
  | { kind: "task"; taskID: string }
  | { kind: "mission"; sessionID: string; missionID?: string; taskIDs?: readonly string[] }
  | { kind: "conversation"; sessionID: string; experience: ConversationExperience }
)

/** Snapshot the selection before dispatch, including navigation still in preflight. */
export function captureArchiveSelection(target: ArchiveTarget) {
  const selectionEpoch = boardStore.selectEpoch
  const admissionSequence = workspaceAdmissionSequence
  const directory = projectDirectoryKey(target.directory)
  const id = (target.kind === "task" ? target.taskID : target.sessionID).trim()
  const missionID = target.kind === "mission" ? target.missionID?.trim() : undefined
  const missionTaskIDs = target.kind === "mission" && target.taskIDs?.length ? new Set(target.taskIDs.map((taskID) => taskID.trim()).filter(Boolean)) : undefined
  const savedTask = settingsStore.workspaceTaskID.trim()
  const savedDirectory = projectDirectoryKey(settingsStore.workspaceDirectory)
  const selected = () => {
    const source = boardStore.selectedSource
    if (!source || !source.directory || projectDirectoryKey(source.directory) !== directory) return false
    if (target.kind === "task") return source.kind === "task" && source.id === id
    if (target.kind === "mission") {
      if (source.kind === "session" && source.sessionKind === "mission" && source.id === id) return true
      if (source.kind === "task") {
        if (missionTaskIDs?.has(source.id)) return true
        const task = boardStore.board?.task
        const meta = task?.id === source.id ? (task.metadata as Record<string, unknown> | undefined) : undefined
        const taskMissionID = typeof meta?.mission_id === "string"
          ? meta.mission_id
          : typeof meta?.missionID === "string"
            ? meta.missionID
            : undefined
        if (missionID && taskMissionID === missionID) {
          return true
        }
      }
      return false
    }
    return source.kind === "session" && source.sessionKind === target.kind && source.id === id && source.experience === target.experience
  }
  const wasSelected = selected()
  const occurrenceCurrent = () => isApiAuthorityCurrent(target.authority) &&
    selectionEpoch === boardStore.selectEpoch && admissionSequence === workspaceAdmissionSequence
  return {
    admissionSequence,
    occurrenceCurrent,
    cleanupEpoch: () => wasSelected && occurrenceCurrent() && selected() ? selectionEpoch + 1 : undefined,
    ownsSavedTask: () => target.kind === "task" && occurrenceCurrent() && savedTask === id &&
      savedDirectory === directory && savedTask === settingsStore.workspaceTaskID.trim() &&
      savedDirectory === projectDirectoryKey(settingsStore.workspaceDirectory),
  }
}

export async function setConversationSessionArchived(
  target: ConversationSessionActionTarget,
  archived: boolean,
): Promise<{ settled: boolean; admissionSequence: number; cleanupEpoch?: number }> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const id = target.sessionID.trim()
  if (!id || !target.directory.trim()) {
    throw new Error("setConversationSessionArchived: sessionID and directory are required")
  }
  const { owns, finish } = beginSessionAction(target, authority)
  const selection = captureArchiveSelection({ ...target, kind: "conversation", authority })
  const { admissionSequence } = selection
  const cached = conversationSessionStore.sessions.find((item) => item.id === id)
  const standalone = isStandaloneConversationTarget(target, cached, boardStore.selectedSource)
  let cleanupEpoch: number | undefined
  try {
    const request = {
      authority,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(standalone ? { time: { archived: archived ? Date.now() : null } } : { archived }),
    } satisfies Parameters<typeof apiJson>[1]
    const path = standalone ? canonicalSessionPath(target) : conversationSessionPath(target, "/archive")
    const response = await settleArchiveState({
      authority,
      write: async () => assertConfirmedConversationArchive(
        standalone
          ? { session: await apiJson<ConversationSessionInfo>(path, archived ? serverSettledRequest(request) : request) }
          : await apiJson<ConversationSessionResponse>(path, archived ? serverSettledRequest(request) : request),
        target,
        archived,
        standalone,
      ),
      verify: async () => assertConfirmedConversationArchive(
        standalone
          ? await claimConversationSessionForSelection({ ...target, authority })
          : await readConversationSession({ ...target, authority }),
        target,
        archived,
        standalone,
      ),
    })
    if (!owns()) return { settled: false, admissionSequence }
    reconcileSessionAfterCommit(id, archived ? "archive" : "restore", () => {
      if (!archived) {
        setSessionRow(response.session)
        return
      }
      cleanupEpoch = selection.cleanupEpoch()
      if (cleanupEpoch !== undefined) retireSelectedConversation(cleanupEpoch, "archive")
      removeSessionRow(id)
    })
    return { settled: true, admissionSequence, cleanupEpoch }
  } catch (error) {
    if (owns()) console.error("[conversation-session] archive update failed", { sessionID: id, archived, error })
    throw error
  } finally {
    finish()
  }
}
