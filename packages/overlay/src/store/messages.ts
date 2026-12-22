import type { ChatAttachment } from "../services/attachment-reference"
import { createStore } from "solid-js/store"
import type { ApiAuthority } from "../services/api"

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
  setStore("chatRequest", req)
  if (req?.target.kind === "session" && req.messageID && req.onAccepted) {
    dispatchedSessionReceipts.set(sessionReceiptKey(req.target.sessionID, req.messageID), {
      requestID: req.requestID,
      sessionID: req.target.sessionID,
      messageID: req.messageID,
      onAccepted: req.onAccepted,
    })
  }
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

/** Navigation cancels preparation. A dispatched request still owns its receipt. */
export function retireChatRequestProjection(): void {
  const request = store.chatRequest
  if (request && !request.messageID) request.controller.abort()
  setChatRequest(null)
}

export function setChatAttachments(attachments: ChatAttachment[]): void {
  setStore("chatAttachments", Array.isArray(attachments) ? attachments : [])
}
