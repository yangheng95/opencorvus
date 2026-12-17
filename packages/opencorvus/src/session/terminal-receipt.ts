import { ProtocolStore } from "@/protocol/store"
import { SessionStatus } from "./status"

export function readSessionTerminalReceipt(sessionID: string, inputMessageID: string, taskID?: string) {
  const event = ProtocolStore.latestSessionOccurrenceEvent(sessionID, SessionStatus.Event.Status.type, inputMessageID)
  if (!event) return
  if (taskID && event.taskID !== taskID) {
    throw new Error(`session lifecycle ${sessionID} explicit task ${taskID} conflicts with event ${event.id}`)
  }
  const status = SessionStatus.Info.parse(event.payload?.status)
  if (status.type === "terminal") return { event, status }
}
