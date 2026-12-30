import type { ChatAttachment } from "../services/attachment-reference"
import { createStore } from "solid-js/store"
import { isApiAuthorityCurrent, type ApiAuthority } from "../services/api-state"
import { forgetComposerSubmission } from "../services/composer-draft"
import { projectDirectoryKey } from "../utils/project-directory"
import type { WorkLedgerChatRow } from "../services/work-ledger"

export type ChatAbortTarget =
  | { kind: "session"; sessionID: string; directory: string }
  | { kind: "task"; taskID: string; directory: string }
  | { kind: "mission"; missionID: string; directory: string }

export type AcceptedSessionInput = { sessionID: string; messageID: string }

export interface ChatRequestState {
  authority: ApiAuthority
  requestID: string
  controller: AbortController
  target: ChatAbortTarget
  messageID?: string
  composerDraftKey?: string
  onAccepted?: (input: AcceptedSessionInput) => void
  /** Initial prompt for a newly created session must survive navigation instead of leaving a 0-message orphan. */
  preserveOnNavigate?: boolean
}

export type SseConnectionStatus = "idle" | "connecting" | "connected" | "reconnecting"

const [store, setStore] = createStore({
  sseStatus: "idle" as SseConnectionStatus,
  chatRequest: null as ChatRequestState | null,
  chatAttachments: [] as ChatAttachment[],
})

interface DispatchedSessionReceipt {
  requestID: string
  sessionID: string
  messageID: string
  onAccepted: (input: AcceptedSessionInput) => void
}

const dispatchedSessionReceipts = new Map<string, DispatchedSessionReceipt>()

function sessionReceiptKey(sessionID: string, messageID: string): string {
  return `${sessionID}\0${messageID}`
}

export { store as messageStore }

export function setSseStatus(status: SseConnectionStatus): void {
  setStore("sseStatus", status)
}

export function setChatRequest(req: ChatRequestState | null): void {
  setStore({ chatRequest: req })
  registerReceipt(req)
}

function registerReceipt(req: ChatRequestState | null) {
  if (req?.target.kind === "session" && req.messageID && req.onAccepted) {
    dispatchedSessionReceipts.set(sessionReceiptKey(req.target.sessionID, req.messageID), {
      requestID: req.requestID,
      sessionID: req.target.sessionID,
      messageID: req.messageID,
      onAccepted: req.onAccepted,
    })
  }
}

/** Preparation can claim an idle composer. Dispatch can only update its own
 * projection, even if the preceding turn finishes while the command prepares. */
export function beginCommandRequest(request: ChatRequestState, executing: boolean) {
  if (!executing && !store.chatRequest) setChatRequest(request)
  return (receipt: Pick<ChatRequestState, "composerDraftKey" | "onAccepted"> & { messageID: string }) => {
    const dispatched = { ...request, ...receipt }
    if (store.chatRequest?.requestID === request.requestID) setChatRequest(dispatched)
    else registerReceipt(dispatched)
  }
}

export interface ForegroundStopTarget {
  stopKind: "foreground"
  sessionID: string
  directory: string
  expectedInputMessageID: string
}

export function foregroundStop(
  sessionID: string,
  directory: string,
  execution: WorkLedgerChatRow | undefined,
  request: ChatRequestState | null,
  activeInputMessageID?: string,
): ForegroundStopTarget | { stopKind: "preparing"; requestID: string } | undefined {
  const owns = (target: { sessionID: string; directory: string }) =>
    target.sessionID === sessionID && projectDirectoryKey(target.directory) === projectDirectoryKey(directory)
  if (execution && (!owns(execution) || execution.archived !== undefined)) return
  const expectedInputMessageID = execution?.status === "active" && execution.inputMessageID
    ? execution.inputMessageID
    : execution?.status !== "terminal" ? activeInputMessageID : undefined
  if (expectedInputMessageID) {
    return { stopKind: "foreground", sessionID, directory, expectedInputMessageID }
  }
  if (execution?.status === "active") return
  if (request?.target.kind === "session" && owns(request.target)) {
    if (!request.messageID) return { stopKind: "preparing" as const, requestID: request.requestID }
    if (execution?.status !== "terminal") {
      return { stopKind: "foreground", sessionID, directory, expectedInputMessageID: request.messageID }
    }
  }
}

export function ownsForegroundInput(request: ChatRequestState | null, target: ForegroundStopTarget) {
  return request?.target.kind === "session" && request.target.sessionID === target.sessionID &&
    projectDirectoryKey(request.target.directory) === projectDirectoryKey(target.directory) &&
    request.messageID === target.expectedInputMessageID
}

/** A confirmed stop belongs to the captured transport, even after navigation. */
export function settleConfirmedStop(request: ChatRequestState | null, target?: ForegroundStopTarget): void {
  if (!request || !isApiAuthorityCurrent(request.authority)) return
  if (target && !ownsForegroundInput(request, target)) return
  const active = store.chatRequest
  if (active?.requestID === request.requestID && active.controller === request.controller) {
    abortChatRequest()
  } else {
    request.controller.abort()
    if (active?.requestID !== request.requestID) clearDispatchedSessionReceipt(request.requestID)
    if (active?.messageID === request.messageID && active?.composerDraftKey === request.composerDraftKey) return
  }
  if (request.composerDraftKey && request.messageID) forgetComposerSubmission(request.composerDraftKey, request.messageID)
}

export function clearDispatchedSessionReceipt(requestID: string): void {
  for (const [key, receipt] of dispatchedSessionReceipts) {
    if (receipt.requestID === requestID) dispatchedSessionReceipts.delete(key)
  }
}

/** Only an exact, real user Message can acknowledge the owning Session request. */
export function acknowledgeChatRequestMessage(info: { id?: unknown; sessionID?: unknown; role?: unknown }): void {
  if (info.role !== "user" || typeof info.id !== "string" || typeof info.sessionID !== "string") return
  const key = sessionReceiptKey(info.sessionID, info.id)
  const receipt = dispatchedSessionReceipts.get(key)
  if (!receipt) return
  dispatchedSessionReceipts.delete(key)
  receipt.onAccepted({ sessionID: receipt.sessionID, messageID: receipt.messageID })
}

export function abortChatRequest(): void {
  const request = store.chatRequest
  if (request) clearDispatchedSessionReceipt(request.requestID)
  request?.controller.abort()
  setStore("chatRequest", null)
}

/** Navigation cancels preparation unless the request owns a newly created session's initial prompt. */
export function retireChatRequestProjection(): void {
  const request = store.chatRequest
  if (request && !request.messageID && !request.preserveOnNavigate) request.controller.abort()
  setChatRequest(null)
}

export function setChatAttachments(attachments: ChatAttachment[]): void {
  setStore("chatAttachments", Array.isArray(attachments) ? attachments : [])
}
