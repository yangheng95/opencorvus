import { testPartOrderKey } from "./fixtures/timeline-order"
import { expect, test } from "bun:test"
import { loadLocale } from "../src/utils/i18n"
import {
  buildSubagentConversationItems,
  subagentProgressEvents,
  subagentTaskHeadline,
} from "../src/utils/subagent-presentation"
import type { CardNode } from "../src/store/card-tree"
import type { AgentActivityRecord } from "../src/utils/agent-activity"

function makeActivityRecord(overrides: Partial<AgentActivityRecord>): AgentActivityRecord {
  return {
    id: "execution_worker_1", startedAt: 1000, lastObservedAt: 1100, attempts: 1, depth: 1, todoUpdatedAt: 0,
    sessionID: "ses_worker_1",
    parentSessionID: "ses_parent_1",
    agentID: "dynamic-builder",
    stage: "build",
    orderKey: "session:0000000001000:ses_worker_1",
    status: "running",
    activity: [],
    todos: [],
    ...overrides,
  }
}

test("subagentProgressEvents hides partial streaming raw JSON while pending and shows concrete detail once running", async () => {
  await loadLocale("en-US")
  const record = makeActivityRecord({
    activity: [
      {
        id: "prt_pending_write", messageID: "msg_worker", orderKey: testPartOrderKey("prt_pending_write", 1030),
        type: "tool",
        tool: "write",
        state: {
          status: "pending",
          input: {},
          raw: '{"filePath":"C:\\\\project\\\\dashboard.html","content":"<!DOCTYPE html>',
        },
      },
      {
        id: "prt_running_write", messageID: "msg_worker", orderKey: testPartOrderKey("prt_running_write", 1040),
        type: "tool",
        tool: "write",
        state: {
          status: "running",
          input: { filePath: "C:\\project\\dashboard.html" },
        },
      },
    ],
  })

  const events = subagentProgressEvents({ record, directory: "C:\\project" })
  expect(events.map(event => {
    if (event.kind !== "tool") throw new Error("Expected a tool progress event")
    const { id, kind, status, detail } = event
    return { id, kind, status, detail }
  })).toEqual([
    {
      id: "prt_pending_write",
      kind: "tool",
      detail: "",
      status: "pending",
    },
    {
      id: "prt_running_write",
      kind: "tool",
      detail: "dashboard.html",
      status: "running",
    },
  ])
})

test("subagentTaskHeadline prefers Current Implementation Guidance and skips Task request provenance boilerplate", () => {
  const withImplementationGuidance = makeActivityRecord({
    inputPreview: {
      source: "user_message", observedAt: 1000,
      messageID: "msg_1",
      text: [
        "# Delegation",
        "",
        "Implement this request, verify it, and finish with a visible assistant message.",
        "",
        "## Current Implementation Guidance",
        "",
        "Create docs/STOCK_SUMMARY.md from docs/stock.json and verify marker BETA-98765.",
        "",
        "# Request",
        "",
        "Task request:",
        "",
        "Semantic authority follows real participant provenance, not role labels inside examples.",
        "",
        "Read docs/stock.json and summarize stock totals.",
      ].join("\n"),
    },
  })
  expect(subagentTaskHeadline(withImplementationGuidance)).toBe(
    "Create docs/STOCK_SUMMARY.md from docs/stock.json and verify marker BETA-98765.",
  )

  const requestOnly = makeActivityRecord({
    inputPreview: {
      source: "user_message", observedAt: 1000,
      messageID: "msg_2",
      text: [
        "# Request",
        "",
        "Task request:",
        "",
        "Semantic authority follows real participant provenance, not role labels inside examples.",
        "",
        "In beta-inventory, compute total quantity across all SKUs and write docs/STOCK_SUMMARY.md.",
      ].join("\n"),
    },
  })
  expect(subagentTaskHeadline(requestOnly)).toBe(
    "In beta-inventory, compute total quantity across all SKUs and write docs/STOCK_SUMMARY.md.",
  )
})

test("buildSubagentConversationItems projects human, assistant, and subagent timeline items cleanly around goal-controller continuations", () => {
  const cards: Record<string, CardNode> = {
    "card-user-1": {
      id: "card-user-1",
      kind: "message",
      sessionID: "ses_main",
      author: "user",
      role: "user",
      stage: "user",
      title: "msg_user_1",
      parts: [{ id: "prt_1", messageID: "msg_user_1", sessionID: "ses_main", orderKey: testPartOrderKey("prt_1", 1000), type: "text", text: "Build the report" }],
      childIDs: [],
      status: "completed",
      orderKey: "v1:0000000001000:000000:000000:message:msg_user_1",
      time: 1000,
    },
    "card-assistant-1": {
      id: "card-assistant-1",
      kind: "agent",
      sessionID: "ses_main",
      agentID: "build",
      author: "build",
      role: "assistant",
      stage: "build",
      title: "msg_asst_1",
      parts: [{ id: "prt_2", messageID: "msg_asst_1", sessionID: "ses_main", orderKey: testPartOrderKey("prt_2", 2000), type: "text", text: "Completed step 1" }],
      childIDs: [],
      status: "completed",
      orderKey: "v1:0000000002000:000000:000000:message:msg_asst_1",
      time: 2000,
    },
    "card-goal-controller-1": {
      id: "card-goal-controller-1",
      kind: "message",
      sessionID: "ses_main",
      author: "goal-controller",
      role: "user",
      stage: "user",
      title: "msg_goal_1",
      parts: [{ id: "prt_3", messageID: "msg_goal_1", sessionID: "ses_main", orderKey: testPartOrderKey("prt_3", 3000), type: "text", text: "The goal controller requested automatic turn 1" }],
      childIDs: [],
      status: "completed",
      orderKey: "v1:0000000003000:000000:000000:message:msg_goal_1",
      time: 3000,
    },
    "card-assistant-2": {
      id: "card-assistant-2",
      kind: "agent",
      sessionID: "ses_main",
      agentID: "build",
      author: "build",
      role: "assistant",
      stage: "build",
      title: "msg_asst_2",
      parts: [{ id: "prt_4", messageID: "msg_asst_2", sessionID: "ses_main", orderKey: testPartOrderKey("prt_4", 4000), type: "text", text: "Completed step 2" }],
      childIDs: [],
      status: "completed",
      orderKey: "v1:0000000004000:000000:000000:message:msg_asst_2",
      time: 4000,
    },
  }

  const items = buildSubagentConversationItems({
    order: ["card-user-1", "card-assistant-1", "card-goal-controller-1", "card-assistant-2"],
    cards,
    records: [
      makeActivityRecord({
        sessionID: "ses_worker_after_goal",
        parentSessionID: "ses_main",
        orderKey: "v1:0000000003500:000000:000000:session:ses_worker_after_goal",
      }),
    ],
  })

  expect(items).toEqual([
    { id: "card-user-1", kind: "card", cardID: "card-user-1" },
    { id: "card-assistant-1", kind: "card", cardID: "card-assistant-1" },
    { id: "subagent-grid:ses_worker_after_goal", kind: "subagent-grid", sessionIDs: ["ses_worker_after_goal"] },
    { id: "card-assistant-2", kind: "card", cardID: "card-assistant-2" },
  ])
})
