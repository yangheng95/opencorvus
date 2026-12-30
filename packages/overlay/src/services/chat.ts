import { createSignal } from "solid-js"
import type { PromptAttachment } from "./attachment-reference"
import type { TaskMessageResponse } from "@opencorvus-ai/sdk"
import { t } from "../utils/i18n"
import {
  apiJson,
  captureApiAuthority,
  isApiAuthorityCurrent,
  assertApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import {
  messageStore,
  foregroundStop,
  settleConfirmedStop,
  type ForegroundStopTarget,
  setChatRequest,
  abortChatRequest,
  type ChatAbortTarget,
  type AcceptedSessionInput,
  type ChatRequestState,
} from "../store/messages"
import { type TaskRow, boardStore, loadBoard, loadTasks, activeTaskID, activeSessionID } from "../store/board"
import { appStore, setConnectionStatus } from "../store/app"
import { workspaceMode, beginWorkspaceSelection } from "./workspace"
import { currentOpenCorvusModel, currentOpenCorvusPromptModel, currentOpenCorvusVariant, selectTask, cancelTask } from "./task"
import { waitForPendingComposerModelSelection } from "./composer-model"
import { ingestPersistedConversationMessage } from "./tree-writer"
import { composerSubmission } from "./composer-draft"
import { conversationSourceDirectory } from "./conversation"
import { taskOwningDirectory } from "./task-directory"
import { directoryScopedPath, taskScopedPath } from "./task-path"
import { abortMission } from "./mission"
import { workLedgerSessionExecution } from "./work-ledger"
import { randomUUID } from "../utils/random-id"
import type { SessionInboxLane } from "../store/session-inbox"
import { type SessionSendResult, type PanelMetadata, promptSessionMessage } from "./chat.session"

export { promptSessionMessage, sessionCommandBody, panelSlashCommand } from "./chat.session"

export interface ComposerStopIssue {
  scopeKey: string
  scope: "conversation" | "mission" | "task"
  cause: unknown
  retrying: boolean
  retry: () => void
}

const [composerStopIssueSignal, setComposerStopIssueSignal] = createSignal<ComposerStopIssue | null>(null)

export function composerStopIssue(): ComposerStopIssue | null {
  return composerStopIssueSignal()
}

export function setComposerStopIssue(issue: ComposerStopIssue | null): void {
  setComposerStopIssueSignal(issue)
}

export function clearComposerStopIssue(scopeKey?: string): void {
  const current = composerStopIssueSignal()
  if (!current) return
  if (scopeKey !== undefined && current.scopeKey !== scopeKey) return
  setComposerStopIssueSignal(null)
}

// ── Chat Service ──
// Responsibilities:
// - Manage pending chat metadata
// - Manage the active chat AbortController and its exact remote abort target
// This module owns no render-side effects. Callers drive UI updates through
// reactive Solid stores.

// ── Helpers ──

function classifyPanelMessageTarget(input: {
  selectedTaskID?: string
  boardTaskID?: string
  tasks?: TaskRow[]
}): "create" | "task" | "reload" | "orphan" {
  const selectedTaskID = String(input.selectedTaskID || "").trim()
  if (!selectedTaskID) return "create"
  if (selectedTaskID === String(input.boardTaskID || "").trim()) return "task"
  const tasks = Array.isArray(input.tasks) ? input.tasks : []
  return tasks.some((item) => item?.task?.id === selectedTaskID) ? "reload" : "orphan"
}

async function resolvePanelMessageTaskID(authority: ApiAuthority): Promise<string> {
  assertApiAuthorityCurrent(authority)
  const epoch = boardStore.selectEpoch
  const selectedTaskID = String(activeTaskID() || "").trim()
  if (!selectedTaskID) return ""

  let target = classifyPanelMessageTarget({
    selectedTaskID,
    boardTaskID: boardStore.board?.task?.id,
    tasks: boardStore.tasks,
  })

  if (target === "orphan") {
    await loadTasks({ authority })
    assertApiAuthorityCurrent(authority)
    if (epoch !== boardStore.selectEpoch) throw new DOMException("Chat target selection superseded", "AbortError")
    target = classifyPanelMessageTarget({
      selectedTaskID,
      boardTaskID: boardStore.board?.task?.id,
      tasks: boardStore.tasks,
    })
  }

  if (target === "task") return selectedTaskID

  if (target === "reload") {
    await selectTask(selectedTaskID, { selectionEpoch: beginWorkspaceSelection(), authority })
    assertApiAuthorityCurrent(authority)
    if (activeTaskID() !== selectedTaskID) throw new DOMException("Chat target selection superseded", "AbortError")
    return selectedTaskID
  }

  await selectTask("", { selectionEpoch: beginWorkspaceSelection(), authority })
  return ""
}

// ── Public: canComposeChat ──

/**
 * Returns true when the chat composer should be enabled.
 */
export function canComposeChat(): boolean {
  if (!appStore.connected) return false
  if (activeSessionID()) return true
  // Derive workspace mode from store state.
  // "task" mode: a task is selected.
  // "empty" mode: no task selected, no session-only workspace.
  // Both allow composing. All other modes (e.g. a pure session workspace
  // with no associated task) are not represented in the Solid stores yet.
  const mode = workspaceMode()
  return mode === "empty" || mode === "task"
}

// ── Internal: abortChatTarget ──

/**
 * Send a remote abort/cancel request for a single target.
 */
async function abortChatTargetRemote(target: ChatAbortTarget, authority: ApiAuthority, messageID?: string): Promise<void> {
  assertApiAuthorityCurrent(authority)
  if (target.kind === "task") {
    await cancelTask(
      { authority, taskID: target.taskID, directory: target.directory },
      { surface: "overlay.chat_request_stop", reason: "Operator stopped the active task chat request" },
    )
    return
  }
  if (target.kind === "mission") {
    const aborted = await abortMission(
      { missionID: target.missionID, directory: target.directory, authority },
      {
        surface: "overlay.chat_request_stop",
        reason: "Operator stopped the active Mission chat request",
      },
    )
    if (!aborted) throw new Error(`Mission abort was not accepted: ${target.missionID}`)
    return
  }
  // Preparation has no remote occurrence. Never interrupt an unrelated input.
  if (!messageID) return
  const accepted = await apiJson<boolean>(
    directoryScopedPath(`session/${encodeURIComponent(target.sessionID)}/abort`, target.directory, "abort session"),
    {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedInputMessageID: messageID }),
    },
  )
  if (accepted !== true) throw new Error(t("chat.stop_unconfirmed"))
}

// ── Public: stopChatRequest ──

/**
 * Abort the active chat request and cancel its exact remote session or task.
 * Returns true if the abort was dispatched, false if no active request.
 */
export async function stopChatRequest(foreground?: ForegroundStopTarget): Promise<boolean> {
  const request = messageStore.chatRequest
  if (!foreground && request?.target.kind === "session") {
    assertApiAuthorityCurrent(request.authority)
    const { sessionID, directory } = request.target
    const execution = workLedgerSessionExecution(sessionID)
    if (execution?.kind === "chat") {
      const owner = foregroundStop(sessionID, directory, execution, request)
      if (!owner) return false
      if (owner.stopKind === "foreground") foreground = owner
    }
  }
  if (foreground) {
    await abortChatTargetRemote(
      { kind: "session", sessionID: foreground.sessionID, directory: foreground.directory },
      captureApiAuthority(),
      foreground.expectedInputMessageID,
    )
    settleConfirmedStop(request, foreground)
  } else {
    if (!request) return false
    assertApiAuthorityCurrent(request.authority)
    if (request.target.kind !== "task" && !request.messageID) {
      abortChatRequest()
      return true
    }
    await abortChatTargetRemote(request.target, request.authority, request.messageID)
    settleConfirmedStop(request)
  }
  return true
}

export async function panelMessage(
  text: string,
  attachmentsOrMeta: PromptAttachment[] | PanelMetadata = [],
  metadata: PanelMetadata = {},
  onDispatch?: (dispatched?: { sessionID: string; requestID: string }) => void,
  options: {
    authority?: ApiAuthority
    onAccepted?: (input?: AcceptedSessionInput) => void
    composerDraftKey?: string
    queueLane?: SessionInboxLane
    commitOnNavigate?: boolean
  } = {},
): Promise<SessionSendResult | TaskMessageResponse> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const attachments = Array.isArray(attachmentsOrMeta) ? attachmentsOrMeta : []
  const meta = Array.isArray(attachmentsOrMeta) ? metadata : attachmentsOrMeta
  const promptProfile = typeof meta?.promptProfile === "string" ? meta.promptProfile : undefined
  const explicitTarget =
    meta?.target && typeof meta.target.taskID === "string" && typeof meta.target.directory === "string"
      ? {
          taskID: meta.target.taskID.trim(),
          directory: meta.target.directory.trim(),
        }
      : undefined
  const requestMetadata = { ...(meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {}) }
  delete requestMetadata.promptProfile
  delete requestMetadata.target
  const sessionID = activeSessionID()
  if (sessionID && !explicitTarget) {
    const directory = conversationSourceDirectory({ kind: "session", id: sessionID })
    await waitForPendingComposerModelSelection({ sessionID, directory, authority })
    assertApiAuthorityCurrent(authority)
    return promptSessionMessage({
      authority,
      sessionID,
      directory,
      text,
      attachments,
      metadata: requestMetadata,
      promptProfile,
      model: currentOpenCorvusPromptModel(),
      variant: currentOpenCorvusVariant(),
      onDispatch,
      onAccepted: options.onAccepted,
      composerDraftKey: options.composerDraftKey,
      queueLane: options.queueLane,
      commitOnNavigate: options.commitOnNavigate,
    })
  }

  const requestID = randomUUID()
  const controller = new AbortController()
  const requestBase = {
    authority,
    requestID,
    controller,
  }
  let request: ChatRequestState | undefined
  try {
    const taskID = explicitTarget?.taskID || (await resolvePanelMessageTaskID(authority))
    assertApiAuthorityCurrent(authority)
    const epoch = boardStore.selectEpoch
    if (!taskID) throw new Error("panelMessage: an Assistant session or task must be selected")
    setConnectionStatus("online")
    const directory = explicitTarget?.directory || taskOwningDirectory(taskID)
    const body = {
      text,
      source: typeof requestMetadata.source === "string" ? requestMetadata.source : "panel",
      model: currentOpenCorvusModel(),
      variant: currentOpenCorvusVariant(),
      ...(Object.keys(requestMetadata).length > 0 ? { metadata: requestMetadata } : {}),
      ...(promptProfile ? { promptProfile } : {}),
      ...(attachments.length > 0
        ? {
            attachments: attachments.map((att) => ({
              mime: att.mime,
              url: att.url,
              ...(att.filename ? { filename: att.filename } : {}),
            })),
          }
        : {}),
    }
    const authorRequestID = options.composerDraftKey
      ? (await composerSubmission(options.composerDraftKey, JSON.stringify(body))).messageID
      : requestID
    assertApiAuthorityCurrent(authority)
    if (epoch !== boardStore.selectEpoch) throw new DOMException("Chat request source superseded", "AbortError")
    request = {
      ...requestBase,
      target: { kind: "task", taskID, directory },
      messageID: authorRequestID,
      composerDraftKey: options.composerDraftKey,
    }
    setChatRequest(request)
    // Every status (active, blocked, cancelled, completed, failed) →
    // send message directly to the task. Status is display/audit context, not
    // a routing gate; users sending a follow-up to any task expect the same
    // conversation to continue, not a brand-new task.
    onDispatch?.()
    const result = await apiJson<TaskMessageResponse>(taskScopedPath(taskID, directory, "/message"), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, requestID: authorRequestID }),
      signal: controller.signal,
    })
    options.onAccepted?.()
    // Server returned the persisted user Message + parts. Project them
    // through tree-writer immediately so the user sees their bubble before
    // the SSE round-trip lands; messageStore live ingestion is retired.
    if (isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch) {
      ingestPersistedConversationMessage(result.user_message)
      await loadBoard({ authority })
    }
    // The real conversation comes from board/transcript rehydration. Mirroring
    // the route response locally would create a second, fake assistant turn.
    return result
  } finally {
    if (isApiAuthorityCurrent(authority) && request && messageStore.chatRequest?.requestID === request.requestID) {
      setChatRequest(null)
    }
  }
}
