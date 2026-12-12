import { expect, test } from "bun:test"
import { loadLocale } from "../src/utils/i18n"
import { subagentProgressEvents, subagentTaskHeadline } from "../src/utils/subagent-presentation"
import type { AgentActivityRecord } from "../src/utils/agent-activity"

function makeActivityRecord(overrides: Partial<AgentActivityRecord>): AgentActivityRecord {
  return {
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
        id: "prt_pending_write",
        type: "tool",
        tool: "write",
        state: {
          status: "pending",
          input: {},
          raw: '{"filePath":"C:\\\\project\\\\dashboard.html","content":"<!DOCTYPE html>',
        },
      },
      {
        id: "prt_running_write",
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
  expect(events).toEqual([
    {
      id: "prt_pending_write",
      kind: "tool",
      icon: "file-document",
      label: "Write file",
      detail: "",
      status: "pending",
    },
    {
      id: "prt_running_write",
      kind: "tool",
      icon: "file-document",
      label: "Write file",
      detail: "dashboard.html",
      status: "running",
    },
  ])
})

test("subagentTaskHeadline prefers Current Implementation Guidance and skips Task request provenance boilerplate", () => {
  const withImplementationGuidance = makeActivityRecord({
    inputPreview: {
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
