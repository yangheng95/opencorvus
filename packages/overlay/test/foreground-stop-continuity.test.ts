import { describe, expect, test } from "bun:test"
import { captureApiAuthority } from "../src/services/api-state"
import type { WorkLedgerChatRow } from "../src/services/work-ledger"
import { foregroundStop, ownsForegroundInput, type ChatRequestState } from "../src/store/messages"

const directory = "D:/repo"
const sessionID = "ses_draft_continuity"

function makeRequest(messageID?: string): ChatRequestState {
  return {
    authority: captureApiAuthority(),
    requestID: "req_1",
    controller: new AbortController(),
    target: { kind: "session", sessionID, directory },
    messageID,
  }
}

describe("foregroundStop continuity across draft-to-session dispatch", () => {
  test("maintains a foreground stop target immediately after messageID is assigned before SSE/ledger updates", () => {
    const preparing = makeRequest(undefined)
    expect(foregroundStop(sessionID, directory, undefined, preparing)).toEqual({
      stopKind: "preparing",
      requestID: "req_1",
    })

    const dispatched = makeRequest("msg_first_input")
    const stopDuringTransition = foregroundStop(sessionID, directory, undefined, dispatched, undefined)
    expect(stopDuringTransition).toEqual({
      stopKind: "foreground",
      sessionID,
      directory,
      expectedInputMessageID: "msg_first_input",
    })
    expect(ownsForegroundInput(dispatched, stopDuringTransition as Extract<typeof stopDuringTransition, { stopKind: "foreground" }>)).toBe(true)

    const idleLedger: WorkLedgerChatRow = {
      kind: "chat",
      id: sessionID,
      sessionID,
      directory,
      title: "Work",
      experience: "work",
      created: 10,
      updated: 10,
      pinned: false,
      status: "idle",
    }
    expect(foregroundStop(sessionID, directory, idleLedger, dispatched, undefined)).toEqual({
      stopKind: "foreground",
      sessionID,
      directory,
      expectedInputMessageID: "msg_first_input",
    })
  })
})
