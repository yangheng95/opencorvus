import { describe, expect, test } from "bun:test"
import { resolveTurnProcessFold } from "../src/utils/turn-process-fold"
import type { CardPart } from "../src/utils/message-part"

function boundary(messageID: string): CardPart {
  return {
    type: "boundary",
    messageID,
    role: "assistant",
    roleLabel: "Assistant",
  }
}

describe("resolveTurnProcessFold", () => {
  test("folds narrated intermediate tool steps above the final visible answer", () => {
    const parts = [
      { id: "prt_1", messageID: "msg_step_1", type: "text", text: "I'll inspect src/tax.ts first." },
      { id: "prt_2", messageID: "msg_step_1", type: "tool", tool: "read", callID: "call_1", state: { status: "completed", input: {}, output: "ok" } },
      boundary("msg_step_2"),
      { id: "prt_3", messageID: "msg_step_2", type: "text", text: "Applying the fix and running bun test." },
      { id: "prt_4", messageID: "msg_step_2", type: "tool", tool: "bash", callID: "call_2", state: { status: "completed", input: {}, output: "3 pass" } },
      boundary("msg_final"),
      { id: "prt_5", messageID: "msg_final", type: "text", text: "Fixed computeTax and verified all 3 tests pass." },
    ] as unknown as CardPart[]

    const result = resolveTurnProcessFold({
      cardID: "assistant:session:ses_1:message:msg_step_1",
      status: "completed",
      collapseWorkDetails: true,
      parts,
    })

    expect(result.foldable).toBe(true)
    expect(result.foldKey).toBe("turn-process:assistant:session:ses_1:message:msg_step_1")
    expect(result.stepCount).toBe(2)
    expect(result.toolCallCount).toBe(2)
    expect(result.processMessageIDs).toEqual(["msg_step_1", "msg_step_2"])
    expect(result.answerGroups.length).toBe(1)
    expect(result.answerGroups[0]?.runs.map((run) => run.messageID)).toEqual(["msg_final"])
  })

  test("folds live turns settled via lifecycle idle status above the final visible answer", () => {
    const parts = [
      { id: "prt_1", messageID: "msg_step_1", type: "text", text: "Checking format.ts and running bun test." },
      { id: "prt_2", messageID: "msg_step_1", type: "tool", tool: "bash", callID: "call_1", state: { status: "completed", input: {}, output: "8 pass" } },
      boundary("msg_final"),
      { id: "prt_3", messageID: "msg_final", type: "text", text: "All 8 tests pass." },
    ] as unknown as CardPart[]

    const result = resolveTurnProcessFold({
      cardID: "assistant:session:ses_1:message:msg_step_1",
      status: "idle",
      collapseWorkDetails: true,
      parts,
    })

    expect(result.foldable).toBe(true)
    expect(result.stepCount).toBe(1)
    expect(result.toolCallCount).toBe(1)
    expect(result.answerGroups[0]?.runs.map((run) => run.messageID)).toEqual(["msg_final"])
  })

  test("keeps pure multi-message text replies unfolded in answerGroups", () => {
    const parts = [
      { id: "prt_1", messageID: "msg_a", type: "text", text: "Part one of explanation." },
      boundary("msg_b"),
      { id: "prt_2", messageID: "msg_b", type: "text", text: "Part two of explanation." },
    ] as unknown as CardPart[]

    const result = resolveTurnProcessFold({
      cardID: "assistant:session:ses_1:message:msg_a",
      status: "completed",
      collapseWorkDetails: true,
      parts,
    })

    expect(result.foldable).toBe(false)
    expect(result.answerGroups.length).toBe(2)
  })
})
