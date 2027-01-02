import type { PromptAttachment } from "./attachment-reference"
import type { SessionPromptResponse } from "@opencorvus-ai/sdk"
import { apiJson, ApiError, serverSettledRequest, ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { classifyComposerCommandError, ComposerCommandError } from "./composer-command"
import {
  messageStore,
  beginCommandRequest,
  setChatRequest,
  type AcceptedSessionInput,
  type ChatRequestState,
  acknowledgeChatRequestMessage,
  clearDispatchedSessionReceipt,
} from "../store/messages"
import { boardStore, activeSessionID } from "../store/board"
import { setConnectionStatus } from "../store/app"
import { currentOpenCorvusModel, currentOpenCorvusPromptModel, currentOpenCorvusVariant } from "./task"
import { setSessionExpertSquadActive } from "./expert-squad"
import { ingestPersistedConversationMessage, projectedConversationMessageFacts } from "./tree-writer"
import { captureComposerDraftRevision, composerSubmission, forgetComposerSubmission } from "./composer-draft"
import { conversationSourceDirectory } from "./conversation"
import { directoryScopedPath } from "./task-path"
import { wakeMission } from "./mission"
import { workLedgerSessionExecution, type WorkLedgerMissionRow } from "./work-ledger"
import { randomUUID } from "../utils/random-id"
import { configuredSessionModel, enqueueSessionInbox, retainedInboxRequest, sessionPromptParts } from "./session-inbox"
import type { SessionInboxLane } from "../store/session-inbox"

export type SessionSendResult =
  | SessionPromptResponse
  | Awaited<ReturnType<typeof enqueueSessionInbox>>
  | Awaited<ReturnType<typeof wakeMission>>
  | undefined

export type PanelMetadata = Record<string, unknown> & {
  promptProfile?: string
  target?: { taskID: string; directory: string }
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
  onDispatch?: (dispatched?: { sessionID: string; requestID: string }) => void
  onAccepted?: (input?: AcceptedSessionInput) => void
  composerDraftKey?: string
  queueLane?: SessionInboxLane
  backgroundDispatch?: boolean
  commitOnNavigate?: boolean
}): Promise<SessionSendResult> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const epoch = boardStore.selectEpoch
  const background = Boolean(input.backgroundDispatch)
  const surviveNavigation = background || Boolean(input.commitOnNavigate)
  const ownsProjection = () => isApiAuthorityCurrent(authority) && !background && epoch === boardStore.selectEpoch
  const canContinue = () => (surviveNavigation ? isApiAuthorityCurrent(authority) : ownsProjection())
  const previous = !input.queueLane && captureComposerDraftRevision(input.composerDraftKey)?.entry.submission
  const retry = previous ? await retainedInboxRequest(input, previous.text, authority) : undefined
  if (!canContinue()) throw new DOMException("Chat request source superseded", "AbortError")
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
    ...(input.commitOnNavigate ? { preserveOnNavigate: true } : {}),
    target: mission
      ? { kind: "mission", missionID: mission.missionID, directory: mission.directory }
      : { kind: "session", sessionID: input.sessionID, directory: input.directory },
  }
  let dispatched = false
  try {
    setConnectionStatus("online")
    if (ownsProjection()) setChatRequest(request)
    if (mission) {
      const model = input.model ? `${input.model.providerID}/${input.model.modelID}` : currentOpenCorvusModel()
      return await wakeMission({
        authority,
        ...(input.composerDraftKey ? {} : { requestID }),
        missionID: mission.missionID,
        directory: mission.directory,
        productPillar: mission.productPillar,
        reviewedRequest: mission.pendingPromptText,
        retainedSubmission: previous ? previous.text : undefined,
        text: input.text,
        attachments: input.attachments,
        model,
        variant: input.variant,
        signal: controller.signal,
        composerDraftKey: input.composerDraftKey,
        onDispatch: (messageID) => {
          dispatched = true
          input.onDispatch?.()
          if (!background) setChatRequest({ ...request, messageID, composerDraftKey: input.composerDraftKey })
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
    if (!canContinue()) throw new DOMException("Chat request source superseded", "AbortError")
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
    if (!canContinue()) throw new DOMException("Chat request source superseded", "AbortError")
    dispatched = true
    input.onDispatch?.()
    if (ownsProjection()) {
      setChatRequest({ ...request, messageID, composerDraftKey: input.composerDraftKey, onAccepted: input.onAccepted })
    }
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
    // Pre-dispatch cancellation must propagate as AbortError so the composer
    // cancels cleanly without hitting the post-dispatch invariant error.
    // Once dispatched, a locally aborted request is the successful completion
    // of the operator's explicit Stop action.
    if (controller.signal.aborted) {
      if (!dispatched) {
        throw controller.signal.reason instanceof DOMException && controller.signal.reason.name === "AbortError"
          ? controller.signal.reason
          : new DOMException("Chat request aborted", "AbortError")
      }
      return undefined
    }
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

async function commandSessionMessage(input: SessionCommandContent & {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  foregroundBusy?: boolean
  promptProfile?: string
  model?: { providerID: string; modelID: string }
  variant?: string
  onDispatch?: (dispatched?: { sessionID: string; requestID: string }) => void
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
  let dispatched = false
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
    dispatched = true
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
    if (controller.signal.aborted) {
      if (!dispatched) {
        throw controller.signal.reason instanceof DOMException && controller.signal.reason.name === "AbortError"
          ? controller.signal.reason
          : new DOMException("Chat request aborted", "AbortError")
      }
      return undefined
    }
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
  onDispatch?: (dispatched?: { sessionID: string; requestID: string }) => void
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
