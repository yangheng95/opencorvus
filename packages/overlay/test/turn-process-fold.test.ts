import { expect, test } from "bun:test"
import { resolveTurnProcessFold } from "../src/utils/turn-process-fold"

function toolPart(id: string, messageID: string, tool = "read") {
  return {
    type: "tool",
    id,
    messageID,
    tool,
    orderKey: `part:${id}`,
    state: { status: "completed", input: { filePath: "src/app.ts" } },
  }
}

function sourcePart(id: string, messageID: string, path = "src/app.ts") {
  return {
    type: "source-file",
    sourceId: id,
    messageID,
    sessionID: "sess_1",
    path,
    title: "app.ts",
  }
}

function textPart(id: string, messageID: string, text: string) {
  return {
    type: "text",
    id,
    messageID,
    text,
  }
}

function boundary(id: string, messageID: string) {
  return {
    type: "boundary",
    id,
    messageID,
    role: "assistant",
    time: 1000,
  }
}

test("folds settled turn process prefix above final answer while preserving message and source identities", () => {
  const result = resolveTurnProcessFold({
    cardID: "card_1",
    status: "completed",
    collapseWorkDetails: true,
    collapsedContextMessageIDs: ["msg_ctx"],
    parts: [
      boundary("b0", "msg_ctx"),
      textPart("p0", "msg_ctx", "Control payload"),
      boundary("b1", "msg_t1"),
      toolPart("t1", "msg_t1", "read"),
      sourcePart("s1", "msg_t1", "results/verification.json"),
      boundary("b2", "msg_ans"),
      textPart("p2", "msg_ans", "Final verified report."),
    ],
  })

  expect(result.foldable).toBe(true)
  expect(result.foldKey).toBe("turn-process:card_1")
  expect(result.processGroups).toHaveLength(2)
  expect(result.answerGroups).toHaveLength(1)
  expect(result.toolCallCount).toBe(1)
  expect(result.contextCount).toBe(1)
  expect(result.stepCount).toBe(2)
  expect(result.processMessageIDs).toEqual(["msg_ctx", "msg_t1"])
  expect(result.processSourceIdentities).toHaveLength(1)
})

test("folds orchestrator prefix above latest narrative followed by a single dispatch tool call", () => {
  const result = resolveTurnProcessFold({
    cardID: "card_orch",
    status: "completed",
    collapseWorkDetails: true,
    collapsedContextMessageIDs: ["msg_ctx"],
    parts: [
      boundary("b1", "msg_t1"),
      toolPart("t1", "msg_t1", "read"),
      boundary("b2", "msg_ctx"),
      textPart("p_ctx", "msg_ctx", "Control context"),
      boundary("b3", "msg_t2"),
      toolPart("t2", "msg_t2", "read"),
      boundary("b4", "msg_nar"),
      textPart("p_nar", "msg_nar", "The check reproduced headline results; dispatching analyst."),
      boundary("b5", "msg_disp"),
      toolPart("t3", "msg_disp", "delegate_team_work"),
    ],
  })

  expect(result.foldable).toBe(true)
  expect(result.processGroups).toHaveLength(2)
  expect(result.answerGroups).toHaveLength(1)
  expect(result.toolCallCount).toBe(2)
  expect(result.contextCount).toBe(1)
  expect(result.processMessageIDs).toEqual(["msg_t1", "msg_ctx", "msg_t2"])
  expect(result.answerGroups[0]?.runs[0]?.parts.map((part) => part.id)).toEqual(["p_nar", "t3"])
})

test("keeps running, errored, aborted, and user turns unfolded", () => {
  const base = {
    cardID: "card_live",
    collapseWorkDetails: true,
    parts: [
      boundary("b1", "msg_t1"),
      toolPart("t1", "msg_t1"),
      boundary("b2", "msg_ans"),
      textPart("p2", "msg_ans", "Answer"),
    ],
  }

  expect(resolveTurnProcessFold({ ...base, status: "running" }).foldable).toBe(false)
  expect(resolveTurnProcessFold({ ...base, status: "error" }).foldable).toBe(false)
  expect(resolveTurnProcessFold({ ...base, status: "completed", terminalReason: "aborted" }).foldable).toBe(false)
  expect(resolveTurnProcessFold({ ...base, status: "completed", isUser: true }).foldable).toBe(false)
  expect(
    resolveTurnProcessFold({
      ...base,
      status: "completed",
      messageFailures: [{ messageID: "msg_ans", reason: "rate limit", cancelled: false }],
    }).foldable,
  ).toBe(false)
})

test("keeps turns with an interactive artifact in the prefix or without a final answer unfolded", () => {
  const withArtifact = resolveTurnProcessFold({
    cardID: "card_art",
    status: "completed",
    collapseWorkDetails: true,
    parts: [
      boundary("b1", "msg_t1"),
      toolPart("t1", "msg_t1"),
      boundary("b2", "msg_art"),
      { type: "interactive-artifact", id: "ia1", messageID: "msg_art", title: "Dashboard" },
      boundary("b3", "msg_ans"),
      textPart("p3", "msg_ans", "Summary"),
    ],
  })
  expect(withArtifact.foldable).toBe(false)

  const processOnly = resolveTurnProcessFold({
    cardID: "card_proc",
    status: "completed",
    collapseWorkDetails: true,
    collapsedContextMessageIDs: ["msg_ctx"],
    parts: [
      boundary("b1", "msg_ctx"),
      textPart("p1", "msg_ctx", "Control"),
      boundary("b2", "msg_t1"),
      toolPart("t1", "msg_t1"),
    ],
  })
  expect(processOnly.foldable).toBe(false)
})
