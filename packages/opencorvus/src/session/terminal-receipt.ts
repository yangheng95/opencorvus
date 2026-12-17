import { ProtocolStore } from "@/protocol/store"
import type { Database } from "@/storage/db"
import { SessionStatus } from "./status"

function terminalStatus(value: unknown) {
  const status = SessionStatus.Info.parse(value)
  if (status.type === "terminal") return status
}

export function readSessionTerminalReceipt(sessionID: string, inputMessageID: string, taskID?: string) {
  const event = ProtocolStore.latestSessionOccurrenceEvent(sessionID, SessionStatus.Event.Status.type, inputMessageID)
  if (!event) return
  if (taskID && event.taskID !== taskID) {
    throw new Error(`session lifecycle ${sessionID} explicit task ${taskID} conflicts with event ${event.id}`)
  }
  const status = terminalStatus(event.payload?.status)
  if (status) return { event, status }
}

export function readSessionFailures(db: Database.TxOrDb, inputs: ReadonlyMap<string, string>) {
  const failures = new Map<string, { reason: "aborted" | "error"; error?: string; finalMessageID?: string; emittedAt: number }>()
  for (const row of ProtocolStore.latestExecutionStatusesInTransaction(db, inputs)) {
    const status = terminalStatus(row.status)
    if (status?.reason === "aborted" || status?.reason === "error") {
      failures.set(row.sessionID, {
        reason: status.reason, error: status.error, finalMessageID: status.final_message_id, emittedAt: row.emittedAt,
      })
    }
  }
  return failures
}
