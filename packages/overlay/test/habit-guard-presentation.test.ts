import { usageTokens } from "./fixtures/tokens"
import { testMessageOrderKey } from "./fixtures/timeline-order"
import { describe, expect, test } from "bun:test"
import { prepareConversationView } from "../src/services/tree/hydration"
import { actualMessageQualificationFacts, habitGuardCardFields } from "../src/services/tree/message-facts"
import {
  extractAssistantHabitGuardReview,
  extractUserHabitGuardReview,
  normalizeHabitGuardConfig,
  parseHabitGuardReview,
  type HabitGuardReview,
} from "../src/utils/habit-guard"
const intercepted: HabitGuardReview = {
  verdict: "intercepted",
  category: "unverified_completion",
  violatedHabit: "Run the relevant tests before handing over changes.",
  summary: "The new parser still needs verification.",
  evidence: "The build passed, but the parser tests are still pending.",
  actionableFix: "Run the parser tests and report the result.",
  habitSources: ["global_note", "project_memory"],
  attempt: 1,
  maxAttempts: 2,
  modelID: "reviewer",
  providerID: "example",
  reviewedAt: 1_798_000_000_000,
}
const advisory: HabitGuardReview = { ...intercepted, verdict: "advisory" }
const exhausted: HabitGuardReview = { ...intercepted, verdict: "exhausted", attempt: 2 }
const identity = {
  sessionID: "ses_review", agent: "assistant", agentID: "assistant", sessionAgentID: "assistant",
  channel: "assistant", originSource: "", resolvedRole: "assistant",
}
const model = { providerID: "example", modelID: "reviewer" }
const hook = {
  ...identity, id: "msg_request", role: "user" as const, author: "hook", resolvedRole: "user",
  time: { created: 90 }, orderKey: testMessageOrderKey("msg_request", 90), model, extra: { habit_guard: intercepted },
}
const assistant = {
  ...identity, ...model, id: "msg_review", parentID: hook.id, role: "assistant" as const, author: "assistant",
  time: { created: 100, completed: 150 }, orderKey: testMessageOrderKey("msg_review", 100),
  cost: 0, path: { cwd: "/project", root: "/project" }, tokens: usageTokens(), habitGuard: advisory,
}

describe("habit guard presentation", () => {
  test("normalizes missing settings and clamps the repair limit while retaining the model", () => {
    const defaults = { mode: "intercept", max_interceptions: 2 } as const
    expect(normalizeHabitGuardConfig()).toEqual(defaults)
    expect(normalizeHabitGuardConfig(null)).toEqual(defaults)
    expect(normalizeHabitGuardConfig({ max_interceptions: Number.NaN })).toEqual(defaults)
    expect(normalizeHabitGuardConfig({ mode: "off", max_interceptions: 0 })).toEqual({ mode: "off", max_interceptions: 1 })
    expect(normalizeHabitGuardConfig({ mode: "advisory", max_interceptions: 9, model: "example/reviewer" }))
      .toEqual({ mode: "advisory", max_interceptions: 3, model: "example/reviewer" })
    expect(normalizeHabitGuardConfig({ max_interceptions: 1.8 })).toEqual(defaults)
  })

  test("parses the known review fields from a mixed transcript", () => {
    const { providerID, modelID, ...withoutModel } = exhausted
    const rows = [
      null,
      { ...intercepted, attempt: 0 },
      { ...intercepted, habitSources: ["unknown"] },
      { ...intercepted, evidence: " " },
      { ...intercepted, category: "unknown" },
      { ...intercepted, diagnostic: "additional transport data" },
      withoutModel,
    ]
    expect(rows.map(parseHabitGuardReview).filter(Boolean)).toEqual([intercepted, withoutModel])
  })

  test("reads hook continuations and both assistant outcomes from their persisted fields", () => {
    expect(extractUserHabitGuardReview(hook)).toEqual(intercepted)
    expect(extractAssistantHabitGuardReview(assistant)).toEqual(advisory)
    expect(extractAssistantHabitGuardReview({ ...assistant, habitGuard: exhausted })).toEqual(exhausted)
  })

  test("projects a hook and keeps each assistant review tied to its original message", () => {
    const userFacts = actualMessageQualificationFacts(hook)
    const assistantFacts = actualMessageQualificationFacts(assistant)
    expect(userFacts.habitGuard).toEqual(intercepted)
    expect(assistantFacts.habitGuard).toEqual(advisory)
    expect(habitGuardCardFields([{ id: "hook", role: hook.role, ...userFacts }]).habitGuard).toEqual(intercepted)
    expect(habitGuardCardFields([
      { id: "a", role: assistant.role, ...assistantFacts },
      { id: "b", role: assistant.role, ...actualMessageQualificationFacts({ ...assistant, habitGuard: exhausted }) },
    ]).habitGuardReviews).toEqual([
      { messageID: "a", review: advisory },
      { messageID: "b", review: exhausted },
    ])
  })

  test("hydrates review-only transcript entries as displayable messages", () => {
    const info = assistant
    const prepared = prepareConversationView(
      { sessions: [{
        sessionID: info.sessionID, agentID: info.agentID, messageIDs: [info.id], stage: info.channel,
        orderKey: info.orderKey, executionID: info.parentID, inputMessageID: info.parentID,
        activity: [], todos: [], todoUpdatedAt: 0, status: "idle", placement: "top_level",
        firstMessageTime: 100, lastMessageTime: 100, firstObservedAt: 100, lastObservedAt: 150,
      }], messages: [{
        placement: "top_level",
        messageID: info.id, inputMessageID: info.parentID, sessionID: info.sessionID, sessionAgentID: info.sessionAgentID,
        agentID: info.agentID, stage: info.channel, time: info.time.created, orderKey: info.orderKey,
      }] },
      [{ info, parts: [] }],
    )
    expect(prepared.ordered.map(row => row.messageID)).toEqual([info.id])
    expect(actualMessageQualificationFacts(prepared.transcriptByMessageID.get(info.id).info).habitGuard).toEqual(advisory)
  })
})
