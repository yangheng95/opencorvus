import type { PromptAttachment } from "./attachment-reference"
import type { TaskMessageResponse, SessionPromptResponse } from "@opencorvus-ai/sdk"
import { t } from "../utils/i18n"
// ── Chat Service ──
// Responsibilities:
// - Manage pending chat metadata
// - Manage the active chat AbortController and its exact remote abort target
// This module owns no render-side effects. Callers drive UI updates through
// reactive Solid stores.

import { apiJson, ApiError, serverSettledRequest, ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { classifyComposerCommandError, ComposerCommandError } from "./composer-command"
import {
  messageStore,
  beginCommandRequest,
  foregroundStop,
  ownsForegroundInput,
  type ForegroundStopTarget,
  setChatRequest,
  abortChatRequest,
  type ChatAbortTarget,
  type AcceptedSessionInput,
  type ChatRequestState,
  acknowledgeChatRequestMessage,
  clearDispatchedSessionReceipt,
} from "../store/messages"
import { type TaskRow, boardStore, loadBoard, loadTasks, activeTaskID, activeSessionID } from "../store/board"
import { appStore, setConnectionStatus } from "../store/app"
import { workspaceMode, beginWorkspaceSelection } from "./workspace"
import { currentOpenCorvusModel, currentOpenCorvusPromptModel, currentOpenCorvusVariant, selectTask } from "./task"
import { setSessionExpertSquadActive } from "./expert-squad"
import { ingestPersistedConversationMessage, projectedConversationMessageFacts } from "./tree-writer"
import { captureComposerDraftRevision, composerSubmission, forgetComposerSubmission } from "./composer-draft"
import { conversationSourceDirectory } from "./conversation"
import { taskOwningDirectory } from "./task-directory"
import { directoryScopedPath, taskScopedPath } from "./task-path"
import { requestTaskCancellation } from "./task-cancellation"
import { abortMission, wakeMission } from "./mission"
import { workLedgerSessionExecution, type WorkLedgerMissionRow } from "./work-ledger"
import { randomUUID } from "../utils/random-id"
import { configuredSessionModel, enqueueSessionInbox, retainedInboxRequest, sessionPromptParts } from "./session-inbox"
import type { SessionInboxLane } from "../store/session-inbox"

type SessionSendResult =
  | SessionPromptResponse
  | Awaited<ReturnType<typeof enqueueSessionInbox>>
  | Awaited<ReturnType<typeof wakeMission>>
  | undefined

type PanelMetadata = Record<string, unknown> & {
  promptProfile?: string
  target?: { taskID: string; directory: string }
}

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
    await requestTaskCancellation({
      authority,
      taskID: target.taskID,
      directory: target.directory,
      surface: "overlay.chat_request_stop",
      reason: "Operator stopped the active task chat request",
    })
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
    // The executing input can outlive navigation or have a different transport
    // from a waiting command. Only its own transport may be retired.
    if (!request || !ownsForegroundInput(request, foreground)) return true
  } else {
    if (!request) return false
    assertApiAuthorityCurrent(request.authority)
    if (request.target.kind === "session" && !request.messageID) {
      abortChatRequest()
      return true
    }
    await abortChatTargetRemote(request.target, request.authority, request.messageID)
  }
  if (messageStore.chatRequest?.requestID === request.requestID) {
    abortChatRequest()
  } else {
    request.controller.abort()
  }
  if (isApiAuthorityCurrent(request.authority) && request.composerDraftKey && request.messageID)
    forgetComposerSubmission(request.composerDraftKey, request.messageID)
  return true
}

function missionExecutionForPrompt(sessionID: string): WorkLedgerMissionRow | null {
  const execution = workLedgerSessionExecution(sessionID)
  if (execution?.kind === "mission") return execution
  const source = boardStore.selectedSource
  if (source?.kind === "session" && source.id === sessionID && source.sessionKind === "mission") {
    throw new Error(`Mission Work Ledger identity is unavailable for Session ${sessionID}`)
  }
  return null
}

export async function promptSessionMessage(input: {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  text: string
  attachments?: PromptAttachment[]
  metadata?: Record<string, unknown>
  promptProfile?: string
  model?: { providerID: string; modelID: string }
  variant?: string
  onDispatch?: () => void
  onAccepted?: (input?: AcceptedSessionInput) => void
  composerDraftKey?: string
  queueLane?: SessionInboxLane
}): Promise<SessionSendResult> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const epoch = boardStore.selectEpoch
  const ownsProjection = () => isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch
  const previous = !input.queueLane && captureComposerDraftRevision(input.composerDraftKey)?.entry.submission
  const retry = previous ? await retainedInboxRequest(input, previous.text, authority) : undefined
  if (!ownsProjection()) throw new DOMException("Chat request source superseded", "AbortError")
  const queueLane = input.queueLane ?? retry?.lane
  if (queueLane) {
    if (input.promptProfile) {
      await setSessionExpertSquadActive(input.sessionID, input.promptProfile, input.directory, authority)
    }
    return await enqueueSessionInbox({
      authority,
      sessionID: input.sessionID,
      directory: input.directory,
      text: input.text,
      attachments: input.attachments,
      metadata: input.metadata,
      model: input.model ?? retry?.model,
      variant: input.variant ?? retry?.variant,
      lane: queueLane,
      composerDraftKey: input.composerDraftKey,
      wakeup: true,
      onDispatch: input.onDispatch,
      onAccepted: input.onAccepted,
    })
  }
  const requestID = randomUUID()
  const controller = new AbortController()
  const mission = missionExecutionForPrompt(input.sessionID)
  const request: ChatRequestState = {
    authority,
    requestID,
    controller,
    target: mission
      ? { kind: "mission", missionID: mission.missionID, directory: mission.directory }
      : { kind: "session", sessionID: input.sessionID, directory: input.directory },
  }
  try {
    setConnectionStatus("online")
    setChatRequest(request)
    if (mission) {
      const model = input.model ? `${input.model.providerID}/${input.model.modelID}` : currentOpenCorvusModel()
      return await wakeMission({
        authority,
        ...(input.composerDraftKey ? {} : { requestID }),
        missionID: mission.missionID,
        directory: mission.directory,
        productPillar: mission.productPillar,
        text: input.text,
        attachments: input.attachments,
        model,
        variant: input.variant,
        signal: controller.signal,
        composerDraftKey: input.composerDraftKey,
        onDispatch: (messageID) => {
          input.onDispatch?.()
          setChatRequest({ ...request, messageID, composerDraftKey: input.composerDraftKey })
        },
        onAccepted: input.onAccepted,
      })
    }
    if (input.promptProfile) {
      await setSessionExpertSquadActive(input.sessionID, input.promptProfile, input.directory, authority)
    }
    const model = input.model ?? await configuredSessionModel(input, authority)
    if (!model) throw new Error(`Session model is unresolved: ${input.sessionID}`)
    assertApiAuthorityCurrent(authority)
    if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException("Chat request aborted", "AbortError")
    if (!ownsProjection()) throw new DOMException("Chat request source superseded", "AbortError")
    const body = {
      parts: sessionPromptParts(input.text, input.attachments ?? [], input.metadata ?? {}),
      model,
      variant: input.variant,
    }
    const messageID = input.composerDraftKey
      ? (await composerSubmission(input.composerDraftKey, JSON.stringify(body))).messageID
      : `msg_${requestID}`
    assertApiAuthorityCurrent(authority)
    if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException("Chat request aborted", "AbortError")
    if (!ownsProjection()) throw new DOMException("Chat request source superseded", "AbortError")
    input.onDispatch?.()
    setChatRequest({ ...request, messageID, composerDraftKey: input.composerDraftKey, onAccepted: input.onAccepted })
    const accepted = projectedConversationMessageFacts([input.sessionID]).find((message) => message.id === messageID && message.role === "user")
    if (accepted) acknowledgeChatRequestMessage({ id: accepted.id, sessionID: accepted.sessionID, role: accepted.role })
    const result = await apiJson<SessionPromptResponse>(
      directoryScopedPath(`session/${encodeURIComponent(input.sessionID)}/message`, input.directory, "session prompt"),
      // The route resolves when the assistant message has finished.
      serverSettledRequest({
        authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messageID,
          ...body,
        }),
        signal: controller.signal,
      }),
    )
    input.onAccepted?.({ sessionID: input.sessionID, messageID })
    if (ownsProjection()) ingestPersistedConversationMessage(result)
    return result
  } catch (error) {
    if (error instanceof ApiAuthorityChangedError) throw error
    // A locally aborted request is the successful completion of the operator's
    // explicit Stop action. The durable Mission/Task/Session cancellation is
    // dispatched by stopChatRequest; do not surface that local transport abort
    // as a second, contradictory send failure.
    if (controller.signal.aborted) return undefined
    throw error
  } finally {
    clearDispatchedSessionReceipt(request.requestID)
    if (isApiAuthorityCurrent(authority) && messageStore.chatRequest?.requestID === request.requestID) {
      setChatRequest(null)
    }
  }
}

interface SessionCommandContent {
  command: string
  arguments: string
  quotationText?: string
  attachments?: PromptAttachment[]
}

export function sessionCommandBody(input: SessionCommandContent, model: string, variant?: string) {
  const parts = sessionPromptParts("", input.attachments ?? [])
  if (input.quotationText) parts.push({ type: "text", text: input.quotationText })
  return {
    command: input.command,
    arguments: input.arguments,
    model,
    ...(variant ? { variant } : {}),
    ...(parts.length ? { parts } : {}),
  }
}

export async function commandSessionMessage(input: SessionCommandContent & {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  foregroundBusy?: boolean
  promptProfile?: string
  model?: { providerID: string; modelID: string }
  variant?: string
  onDispatch?: () => void
  onAccepted?: (input?: AcceptedSessionInput) => void
  composerDraftKey?: string
}): Promise<SessionPromptResponse | undefined> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const epoch = boardStore.selectEpoch
  const ownsProjection = () => isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch
  const mission = missionExecutionForPrompt(input.sessionID)
  if (mission) {
    throw new ComposerCommandError({
      code: "unavailable",
      command: input.command,
      message: `Slash command /${input.command} is not supported in a Mission session.`,
    })
  }
  const requestID = randomUUID()
  const controller = new AbortController()
  const request: ChatRequestState = {
    authority,
    requestID,
    controller,
    target: { kind: "session", sessionID: input.sessionID, directory: input.directory },
  }
  let messageID: string | undefined
  try {
    setConnectionStatus("online")
    const execution = workLedgerSessionExecution(input.sessionID)
    const dispatch = beginCommandRequest(request,
      input.foregroundBusy || (execution?.kind === "chat" && execution.status === "active"))
    if (input.promptProfile) {
      await setSessionExpertSquadActive(input.sessionID, input.promptProfile, input.directory, authority)
    }
    const model = input.model ?? (await configuredSessionModel(input, authority))
    if (!model) throw new Error(`Session model is unresolved: ${input.sessionID}`)
    assertApiAuthorityCurrent(authority)
    if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException("Chat request aborted", "AbortError")
    if (!ownsProjection()) throw new DOMException("Chat request source superseded", "AbortError")
    const body = sessionCommandBody(input, `${model.providerID}/${model.modelID}`, input.variant)
    messageID = input.composerDraftKey
      ? (await composerSubmission(input.composerDraftKey, JSON.stringify(body))).messageID
      : `msg_${requestID}`
    assertApiAuthorityCurrent(authority)
    if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException("Chat request aborted", "AbortError")
    if (!ownsProjection()) throw new DOMException("Chat request source superseded", "AbortError")
    input.onDispatch?.()
    dispatch({ messageID, composerDraftKey: input.composerDraftKey, onAccepted: input.onAccepted })
    const accepted = projectedConversationMessageFacts([input.sessionID]).find(
      (message) => message.id === messageID && message.role === "user",
    )
    if (accepted) acknowledgeChatRequestMessage({ id: accepted.id, sessionID: accepted.sessionID, role: accepted.role })
    const result = await apiJson<SessionPromptResponse>(
      directoryScopedPath(`session/${encodeURIComponent(input.sessionID)}/command`, input.directory, "session command"),
      serverSettledRequest({
        authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messageID,
          ...body,
        }),
        signal: controller.signal,
      }),
    )
    input.onAccepted?.({ sessionID: input.sessionID, messageID })
    if (ownsProjection()) ingestPersistedConversationMessage(result)
    return result
  } catch (error) {
    if (error instanceof ApiAuthorityChangedError) throw error
    if (controller.signal.aborted) return undefined
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      input.composerDraftKey &&
      messageID &&
      isApiAuthorityCurrent(authority)
    ) {
      forgetComposerSubmission(input.composerDraftKey, messageID)
    }
    throw classifyComposerCommandError(input.command, error)
  } finally {
    clearDispatchedSessionReceipt(request.requestID)
    if (isApiAuthorityCurrent(authority) && messageStore.chatRequest?.requestID === request.requestID) {
      setChatRequest(null)
    }
  }
}

export async function panelSlashCommand(input: SessionCommandContent & {
  metadata?: PanelMetadata
  foregroundBusy: boolean
  onDispatch?: () => void
  authority?: ApiAuthority
  onAccepted?: (input?: AcceptedSessionInput) => void
  composerDraftKey?: string
}): Promise<SessionPromptResponse | undefined> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const sessionID = activeSessionID()
  if (!sessionID) {
    throw new ComposerCommandError({
      code: "unavailable",
      command: input.command,
      message: `Slash command /${input.command} requires an active conversation session.`,
    })
  }
  return commandSessionMessage({
    authority,
    sessionID,
    directory: conversationSourceDirectory({ kind: "session", id: sessionID }),
    command: input.command,
    arguments: input.arguments,
    quotationText: input.quotationText,
    attachments: input.attachments,
    foregroundBusy: input.foregroundBusy,
    promptProfile: input.metadata?.promptProfile,
    model: currentOpenCorvusPromptModel(),
    variant: currentOpenCorvusVariant(),
    onDispatch: input.onDispatch,
    onAccepted: input.onAccepted,
    composerDraftKey: input.composerDraftKey,
  })
}

export async function panelMessage(
  text: string,
  attachmentsOrMeta: PromptAttachment[] | PanelMetadata = [],
  metadata: PanelMetadata = {},
  onDispatch?: () => void,
  options: {
    authority?: ApiAuthority
    onAccepted?: (input?: AcceptedSessionInput) => void
    composerDraftKey?: string
    queueLane?: SessionInboxLane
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
    return promptSessionMessage({
      authority,
      sessionID,
      directory: conversationSourceDirectory({ kind: "session", id: sessionID }),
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
