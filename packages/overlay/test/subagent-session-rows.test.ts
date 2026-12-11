import { expect, test } from "bun:test"
import { CONVERSATION_AGENT_ACTIVITY_STATUSES } from "@opencorvus-ai/transport-protocol"
import type { AgentActivityRecord, AgentActivityStatus } from "../src/utils/agent-activity"
import { statusIconName } from "../src/utils/status-mapping"
import {
  subagentDisplayRole,
  subagentElapsedDurationMs,
  subagentLatestStatusLine,
  subagentRowPresentation,
  subagentSessionRows,
  subagentTaskHeadline,
  summarizeSubagentStatuses,
} from "../src/utils/subagent-presentation"
import { describeToolCall } from "../src/utils/tool"
import { setLocaleData } from "../src/utils/i18n"
import enUS from "../src/i18n/en-US.json"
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

test("subagentTaskHeadline extracts canonical backend dispatch sections and skips protocol boilerplate", () => {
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
  expect(
    subagentTaskHeadline({
      inputPreview: {
        messageID: "msg_3",
        text: [
          "# Incremental continuation",
          "",
          "Continue the existing physical worker Session and its original Task contract.",
          "",
          "## Dispatch lineage",
          "- current_dispatch_id: dsp_1",
          "",
          "## Current guidance",
          "",
          "Publish a compact immutable Engine Artifact labeled Meridian Approved Archive-Scope Handoff.",
        ].join("\n"),
      },
    }),
  ).toBe("Publish a compact immutable Engine Artifact labeled Meridian Approved Archive-Scope Handoff.")
  expect(
    subagentTaskHeadline({
      inputPreview: {
        messageID: "msg_4",
        text: [
          "Complete the following delegated instruction using the capabilities exposed in this session.",
          "",
          "## Delegated instruction",
          "Reconstruct the backtest accounting tables independently from frozen CSV inputs.",
        ].join("\n"),
      },
    }),
  ).toBe("Reconstruct the backtest accounting tables independently from frozen CSV inputs.")
  expect(
    subagentTaskHeadline({
      inputPreview: {
        messageID: "msg_5",
        text: [
          "# Delegation",
          "",
          "Projected agent is asked through fact_check adapter.",
          "",
          "# Why this was dispatched",
          "",
          "Verify numerical claims in the Stage 2 Python research candidate against frozen files.",
        ].join("\n"),
      },
    }),
  ).toBe("Verify numerical claims in the Stage 2 Python research candidate against frozen files.")
  expect(
    subagentTaskHeadline({
      inputPreview: {
        messageID: "msg_6",
        text: [
          "# Delegation",
          "",
          "Implement this request, verify it, and finish with a visible assistant message.",
          "",
          "# Request",
          "",
          "Title: Deliver Pulse Studio v2",
          "Build the incident console baseline.",
        ].join("\n"),
      },
    }),
  ).toBe("Deliver Pulse Studio v2")
  expect(
    subagentTaskHeadline({
      inputPreview: { messageID: "msg_7", text: "1234567890" },
    }, 6),
  ).toBe("12345…")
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
    icon: "terminal",
  })
  expect(subagentLatestStatusLine(events.slice(0, 2), "completed", formatFiles)).toEqual({
    text: "已确认唯一根因并完成修复。",
    tone: "neutral",
  })
})

test("subagentRowPresentation unifies completed conclusions, running objectives with live tools, and error rows", () => {
  const formatFiles = (files: string) => `Edited ${files}`
  const toolEvent = {
    id: "e1",
    kind: "tool" as const,
    icon: "terminal" as const,
    label: "Background process",
    detail: "Quant validation suite",
    status: "running" as const,
  }
  const summaryEvent = { id: "e2", kind: "text" as const, text: "Published Stage 2 research candidate." }
  const errorEvent = { id: "e3", kind: "error" as const, text: "Checksum mismatch on frozen CSV" }

  const completed = subagentRowPresentation({
    record: {
      status: "completed",
      inputPreview: { messageID: "m1", text: "## Current guidance\nRun Stage 2 research", observedAt: 1, source: "user_message" },
    },
    events: [toolEvent, summaryEvent],
    formatEditedFiles: formatFiles,
    emptyLabel: "No recorded activity",
  })
  expect(completed.primary).toEqual({ text: "Published Stage 2 research candidate.", tone: "neutral" })
  expect(completed.secondary).toBeNull()
  expect(completed.objective).toBe("Run Stage 2 research")

  const running = subagentRowPresentation({
    record: {
      status: "running",
      inputPreview: { messageID: "m2", text: "## Delegated instruction\nRecompute backtest", observedAt: 1, source: "user_message" },
    },
    events: [toolEvent],
    formatEditedFiles: formatFiles,
    emptyLabel: "Waiting for activity…",
  })
  expect(running.primary).toEqual({ text: "Recompute backtest", tone: "neutral" })
  expect(running.secondary).toEqual({
    text: "Background process · Quant validation suite",
    tone: "neutral",
    mono: true,
    icon: "terminal",
  })

  const errored = subagentRowPresentation({
    record: {
      status: "error",
      inputPreview: { messageID: "m3", text: "## Current guidance\nVerify checksums", observedAt: 1, source: "user_message" },
    },
    events: [errorEvent],
    formatEditedFiles: formatFiles,
    emptyLabel: "No recorded activity",
  })
  expect(errored.primary).toEqual({ text: "Verify checksums", tone: "neutral" })
  expect(errored.secondary).toEqual({ text: "Checksum mismatch on frozen CSV", tone: "error" })
})

test("subagentElapsedDurationMs and summarizeSubagentStatuses account for every execution state", () => {
  expect(
    subagentElapsedDurationMs({ status: "completed", startedAt: 10_000, completedAt: 75_000, lastObservedAt: 75_000 }, 200_000),
  ).toBe(65_000)
  expect(
    subagentElapsedDurationMs({ status: "running", startedAt: 10_000, lastObservedAt: 30_000 }, 52_000),
  ).toBe(42_000)
  expect(
    subagentElapsedDurationMs({ status: "unobserved", startedAt: 10_000, lastObservedAt: 10_000 }, 52_000),
  ).toBeNull()

  const counts = summarizeSubagentStatuses([
    { activity: activity({ sessionID: "s1", executionID: "e1", parentSessionID: "p", status: "completed", observedAt: 1 }) },
    { activity: activity({ sessionID: "s2", executionID: "e2", parentSessionID: "p", status: "completed", observedAt: 2 }) },
    { activity: activity({ sessionID: "s3", executionID: "e3", parentSessionID: "p", status: "skipped", observedAt: 3 }) },
    { activity: activity({ sessionID: "s4", executionID: "e4", parentSessionID: "p", status: "running", observedAt: 4 }) },
    { activity: activity({ sessionID: "s5", executionID: "e5", parentSessionID: "p", status: "pending", observedAt: 5 }) },
    { activity: activity({ sessionID: "s6", executionID: "e6", parentSessionID: "p", status: "error", observedAt: 6 }) },
  ])
  expect(counts).toEqual({ total: 6, running: 1, pending: 1, completed: 2, error: 1, skipped: 1 })
})

test("describeToolCall formats background process tool calls using snapshot description instead of raw handles", () => {
  setLocaleData("en-US", enUS)
  const outputCall = describeToolCall(
    "process",
    { action: "output", process_id: "bg_mxihxblr_80329b" },
    {
      status: "running",
      title: "Output bg_mxihxblr_80329b",
      metadata: {
        snapshot: {
          id: "bg_mxihxblr_80329b",
          description: "Run canonical quant research",
          command: "python -B -m quant.run",
          status: "running",
        },
      },
    },
  )
  expect(outputCall.icon).toBe("terminal")
  expect(outputCall.detail).toBe("Run canonical quant research")

  const listCall = describeToolCall(
    "process",
    { action: "list" },
    { status: "completed", metadata: { count: 2 } },
  )
  expect(listCall.icon).toBe("terminal")
  expect(listCall.detail).toContain("2")
})

test("subagentRowPresentation resolves semantic Lucide file icons for file progress events", () => {
  const formatFiles = (files: string) => `Edited ${files}`
  const cases = [
    ["artifacts/equity_curve.png", "file-image"],
    ["src/engine/backtest.py", "file-code"],
    ["deliverables/attribution.xlsx", "file-spreadsheet"],
  ] as const
  for (const [filename, expectedIcon] of cases) {
    const row = subagentRowPresentation({
      record: { status: "running" },
      events: [{ id: `f-${filename}`, kind: "file", filename }],
      formatEditedFiles: formatFiles,
      emptyLabel: "Waiting",
    })
    expect(row.primary).toEqual({
      text: filename,
      tone: "neutral",
      mono: true,
      icon: expectedIcon,
    })
  }
})
