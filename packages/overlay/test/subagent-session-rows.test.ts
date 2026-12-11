import { expect, test } from "bun:test"
import { CONVERSATION_AGENT_ACTIVITY_STATUSES } from "@opencorvus-ai/transport-protocol"
import type { AgentActivityRecord, AgentActivityStatus } from "../src/utils/agent-activity"
import { statusIconName } from "../src/utils/status-mapping"
import {
  subagentDisplayRole,
  subagentLatestStatusLine,
  subagentSessionRows,
  subagentTaskHeadline,
} from "../src/utils/subagent-presentation"
import { testMessageOrderKey } from "./fixtures/timeline-order"

function activity(input: {
  sessionID: string
  executionID: string
  parentSessionID: string
  status: AgentActivityStatus
  observedAt: number
}): AgentActivityRecord {
  return {
    id: input.executionID,
    sessionID: input.sessionID,
    parentSessionID: input.parentSessionID,
    agentID: "reviewer",
    stage: "reviewer",
    status: input.status,
    orderKey: testMessageOrderKey(input.executionID, input.observedAt),
    startedAt: input.observedAt,
    lastObservedAt: input.observedAt,
    attempts: 1,
    depth: input.parentSessionID ? 1 : 0,
    activity: [],
    todos: [],
    todoUpdatedAt: 0,
  }
}

test("child Session rows carry identity and latest activity from their own scope", () => {
  const root = activity({
    sessionID: "ses_parent",
    executionID: "msg_parent",
    parentSessionID: "",
    status: "idle",
    observedAt: 1_000,
  })
  const previous = activity({
    sessionID: "ses_review_1001",
    executionID: "msg_previous",
    parentSessionID: root.sessionID,
    status: "idle",
    observedAt: 1_100,
  })
  const peer = activity({
    sessionID: "ses_review_1002",
    executionID: "msg_peer",
    parentSessionID: root.sessionID,
    status: "completed",
    observedAt: 1_200,
  })
  const latest = activity({
    sessionID: previous.sessionID,
    executionID: "msg_latest",
    parentSessionID: root.sessionID,
    status: "running",
    observedAt: 1_300,
  })

  const current = subagentSessionRows([root, previous, peer, latest])
  expect(current).toEqual([
    { sessionID: latest.sessionID, agentID: "reviewer", suffix: "1001", label: "reviewer · 1001", activity: latest },
    { sessionID: peer.sessionID, agentID: "reviewer", suffix: "1002", label: "reviewer · 1002", activity: peer },
  ])

  const next = activity({
    sessionID: "ses_other_1101",
    executionID: "msg_other",
    parentSessionID: "ses_other_parent",
    status: "unobserved",
    observedAt: 1_400,
  })
  expect(subagentSessionRows([next])).toEqual([
    { sessionID: next.sessionID, agentID: "reviewer", suffix: "", label: "reviewer", activity: next },
  ])
  expect(current.map((row) => [row.activity.id, row.activity.status])).toEqual([
    ["msg_latest", "running"],
    ["msg_peer", "completed"],
  ])
})

test("conversation activity states have explicit status icons", () => {
  expect(Object.fromEntries(CONVERSATION_AGENT_ACTIVITY_STATUSES.map((status) => [status, statusIconName(status)]))).toEqual({
    unobserved: "file-document",
    pending: "status-idle",
    running: "status-active",
    idle: "status-idle",
    completed: "status-completed",
    error: "status-failed",
    skipped: "status-cancelled",
  })
})

test("subagent display role resolves specialist agentID when stage is generic assistant", () => {
  expect(subagentDisplayRole({ stage: "assistant", agentID: "architect" })).toBe("architect")
  expect(subagentDisplayRole({ stage: "assistant", agentID: "coding" })).toBe("build")
  expect(subagentDisplayRole({ stage: "assistant", agentID: "visual-qa" })).toBe("visual-qa")
  expect(subagentDisplayRole({ stage: "assistant", agentID: "integrity" })).toBe("integrity")
  expect(subagentDisplayRole({ stage: "planner", agentID: "architect" })).toBe("planner")
  expect(subagentDisplayRole({ stage: "assistant", agentID: "custom-specialist" })).toBe("assistant")
  expect(subagentDisplayRole({ stage: "assistant", agentID: "user" })).toBe("assistant")
})

test("subagentTaskHeadline surfaces first meaningful delegated task line without markdown noise", () => {
  expect(
    subagentTaskHeadline({
      inputPreview: {
        messageID: "msg_1",
        text: "```\n---\n### **核查检查点回卷竞态**并确认锁顺序\n次要细节行",
      },
    }),
  ).toBe("核查检查点回卷竞态并确认锁顺序")
  expect(
    subagentTaskHeadline({
      inputPreview: { messageID: "msg_2", text: "- Run `bun test` across engine" },
    }),
  ).toBe("Run `bun test` across engine")
  expect(subagentTaskHeadline({ inputPreview: undefined })).toBe("")
})

test("subagentLatestStatusLine prioritizes error facts, active tool commands, and completed summaries", () => {
  const formatFiles = (files: string) => `Edited ${files}`
  const events = [
    { id: "e1", kind: "tool" as const, icon: "terminal" as const, label: "Run command", detail: "bun test", status: "running" as const },
    { id: "e2", kind: "text" as const, text: "已确认唯一根因并完成修复。" },
    { id: "e3", kind: "error" as const, text: "protocol/delivery.ts:45 缺少过期 fence 断言" },
  ]
  expect(subagentLatestStatusLine(events, "error", formatFiles)).toEqual({
    text: "protocol/delivery.ts:45 缺少过期 fence 断言",
    tone: "error",
  })
  expect(subagentLatestStatusLine(events.slice(0, 2), "running", formatFiles)).toEqual({
    text: "Run command · bun test",
    tone: "neutral",
    mono: true,
  })
  expect(subagentLatestStatusLine(events.slice(0, 2), "completed", formatFiles)).toEqual({
    text: "已确认唯一根因并完成修复。",
    tone: "neutral",
  })
})
