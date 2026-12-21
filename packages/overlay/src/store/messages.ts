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

export { store as messageStore }

export function setSseStatus(status: SseConnectionStatus): void {
  setStore("sseStatus", status)
}

export function setChatRequest(req: ChatRequestState | null): void {
  setStore("chatRequest", req)
}

/** Only an exact, real user Message can acknowledge the owning Session request. */
export function acknowledgeChatRequestMessage(info: { id?: unknown; sessionID?: unknown; role?: unknown }): void {
  const request = store.chatRequest
  if (info.role !== "user" || !request?.messageID || request.target.kind !== "session" ||
    request.messageID !== info.id || request.target.sessionID !== info.sessionID) return
  request.onAccepted?.({ sessionID: request.target.sessionID, messageID: request.messageID })
}

export function abortChatRequest(): void {
  store.chatRequest?.controller.abort()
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
