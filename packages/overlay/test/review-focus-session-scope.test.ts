import { usageTokens } from "./fixtures/tokens"
import { sessionBoard } from "./fixtures/board"
import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { createComputed, createRoot } from "solid-js"
import {
  completeReviewFocus,
  failReviewFocus,
  pendingReviewFocus,
  registerReviewPanelPresenter,
  requestReviewFocus,
  requestReviewPanel,
  reviewFocusFailure,
  reviewPanelSessionRequestID,
} from "../src/services/review-focus"
import { currentChangeGroups, summarizeChangeGroups } from "../src/services/diff"
import {
  currentConversationFileChangeSource,
  mergeChangeGroups,
  reduceToolFileChangeGroups,
} from "../src/utils/file-change-summary"
import { setBoardStore } from "../src/store/board"
import { ingestPersistedConversationMessage, resetWriter } from "../src/services/tree-writer"
import { loadLocale } from "../src/utils/i18n"

beforeAll(async () => {
  if (typeof globalThis.requestAnimationFrame !== "function") {
    ;(globalThis as { requestAnimationFrame?: (cb: FrameRequestCallback) => number }).requestAnimationFrame = (cb) => {
      cb(0)
      return 0
    }
  }
  await loadLocale("en-US")
})

afterEach(() => {
  resetWriter({ cause: "test-cleanup" })
  setBoardStore({
    selectedSource: null,
    board: null,
    selectEpoch: 0,
  })
})

describe("review-focus session scope requests", () => {
  test("requestReviewPanel and requestReviewFocus reactively advance the session-scope request counter and invoke the presenter", () => {
    let presented = 0
    const observedIDs: number[] = []
    const unregister = registerReviewPanelPresenter(() => {
      presented += 1
    })
    const dispose = createRoot((dispose) => {
      createComputed(() => {
        observedIDs.push(reviewPanelSessionRequestID())
      })
      return dispose
    })
    try {
      const initialID = reviewPanelSessionRequestID()

      requestReviewPanel()
      expect(presented).toBe(1)
      expect(reviewPanelSessionRequestID()).toBe(initialID + 1)

      const focusRequest = requestReviewFocus({
        taskID: "session:session:ses_r87:d:/projects/r87",
        groupID: "agent:assistant",
        filePath: "src/format.ts",
      })
      expect(presented).toBe(2)
      expect(reviewPanelSessionRequestID()).toBe(initialID + 2)
      expect(pendingReviewFocus()).toEqual(focusRequest)

      completeReviewFocus(focusRequest.id)
      expect(pendingReviewFocus()).toBeUndefined()

      const missingRequest = requestReviewFocus({
        taskID: "session:session:ses_r87:d:/projects/r87",
        groupID: "agent:assistant",
        filePath: "src/missing.ts",
      })
      expect(reviewPanelSessionRequestID()).toBe(initialID + 3)
      failReviewFocus(missingRequest.id)
      expect(reviewFocusFailure()).toEqual({ target: missingRequest.target })
      expect(observedIDs).toEqual([initialID, initialID + 1, initialID + 2, initialID + 3])
    } finally {
      dispose()
      unregister()
    }
  })
})

describe("conversation recorded file change summary for chat sessions", () => {
  test("merges tool-interval file edits in a regular chat session where persisted board changes are empty", () => {
    const directory = "D:/projects/r87-chat"
    const sessionID = "ses_r87_chat"
    setBoardStore({
      selectedSource: {
        kind: "session",
        id: sessionID,
        directory,
        sessionKind: "conversation",
        experience: "work",
      },
      board: sessionBoard(sessionID),
    })

    ingestPersistedConversationMessage({
      info: {
        id: "msg_1", parentID: "msg_request", providerID: "local", modelID: "code",
        cost: 0, path: { cwd: directory, root: directory }, tokens: usageTokens(),
        sessionID,
        role: "assistant",
        author: "code",
        agent: "code",
        channel: "code",
        resolvedRole: "code",
        agentID: "code",
        sessionAgentID: "code",
        originSource: "conversation.assistant",
        time: { created: 1000, completed: 2000 },
        orderKey: "v1:0000000000001000:0000000000000030:0000000000000000:message:msg_1",
      },
      parts: [
        {
          id: "prt_edit_1",
          sessionID,
          messageID: "msg_1",
          type: "tool",
          tool: "edit",
          callID: "call_1",
          orderKey: "v1:0000000000001500:0000000000000031:0000000000000000:part:prt_edit_1",
          state: {
            status: "completed", title: "Edit format.ts",
            input: { filePath: `${directory}/src/format.ts` },
            output: "updated",
            metadata: {
              filediff: {
                file: `${directory}/src/format.ts`,
                before: "export const a = 1\n",
                after: "export const a = 1\nexport const b = 2\nexport const c = 3\n",
                additions: 2,
                deletions: 0,
              },
            },
            time: { start: 1200, end: 1500 },
          },
        },
      ],
    })

    const source = currentConversationFileChangeSource()
    const agentGroups = reduceToolFileChangeGroups(source.inputs, source.facts, source.directory)
    const merged = mergeChangeGroups([...agentGroups, ...currentChangeGroups()])
    const files = new Set(merged.flatMap((group) => group.changes.map((change) => change.file)))
    const totals = summarizeChangeGroups(merged)

    expect(files.size).toBe(1)
    expect(totals).toMatchObject({
      files: 1,
      additions: 2,
      deletions: 0,
      hasUnresolvedChanges: false,
    })
  })
})
