import { expect, test } from "bun:test"
import { WorkLedgerChangedEvent } from "@opencorvus-ai/transport-protocol"
import { projectTaskEvent } from "../src/server/routes/work-ledger"
import { projectConversationView } from "../src/conversation/view"
import { timelineOrderKey } from "../src/timeline/order"

test.each(["browser-preview.target", "browser-preview.evidence"])("Task projection retains %s", source => {
  const event = projectTaskEvent({
    id: "evt_44", type: "engine.task.updated", source, taskID: "task_44", sequence: 44,
    payload: {}, aggregate: "task", aggregateID: "task_44", kind: "event",
    orderKey: timelineOrderKey({ domain: "protocol", id: "evt_44", time: 100, sequence: 44 }),
    sessionID: undefined, interactionID: undefined, streamID: undefined, target: undefined,
    causationID: undefined, correlationID: undefined, replyTo: undefined, liveSequence: undefined, liveEpoch: undefined,
    deadlineMs: undefined, summary: "task.updated", time: { emitted: 100, created: 100, updated: 100 },
  })
  expect(WorkLedgerChangedEvent.parse(event)).toEqual({
    type: "work-ledger.changed", sourceType: "task.updated", taskID: "task_44", source, sequence: 44,
  })
})

test.each(["advisory", "exhausted", "intercepted"] as const)("projects review-only %s as the last display message", verdict => {
  const review = {
    verdict, category: "unverified_completion" as const, violatedHabit: "Run checks", summary: "Check results",
    evidence: "Build log", actionableFix: "Run tests", habitSources: ["workspace_memory" as const],
    attempt: 1, maxAttempts: 2, reviewedAt: 150,
  }
  const id = "msg_44"
  const info = {
    id, sessionID: "ses_44", sessionAgentID: "assistant", agentID: "assistant", channel: "assistant" as const, originSource: "",
    agent: "assistant", model: { providerID: "local", modelID: "test" },
    orderKey: timelineOrderKey({ domain: "message", id, time: 100 }), time: { created: 100, completed: 150 },
    ...(verdict === "intercepted"
      ? { role: "user" as const, author: "hook" as const, extra: { habit_guard: review } }
      : {
          role: "assistant" as const, author: "assistant", parentID: "msg_question", habitGuard: review,
          providerID: "local", modelID: "test", cost: 0, path: { cwd: ".", root: "." },
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
  }
  const view = projectConversationView({ transcript: [{ info, parts: [] }] })
  expect(view.messages.map(item => item.messageID)).toEqual([id])
  expect(view.sessions[0]?.lastDisplayMessageID).toBe(id)
})
