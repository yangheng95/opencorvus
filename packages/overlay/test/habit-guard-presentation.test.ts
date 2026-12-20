import { beforeAll, describe, expect, test } from "bun:test"
import { prepareConversationView } from "../src/services/tree/hydration"
import { actualMessageQualificationFacts, habitGuardCardFields } from "../src/services/tree/message-facts"
import {
  extractAssistantHabitGuardReview,
  extractUserHabitGuardReview,
  habitGuardCategoryKey,
  habitGuardSourceKey,
  habitGuardVerdictTitle,
  normalizeHabitGuardConfig,
  parseHabitGuardReview,
  type HabitGuardReview,
} from "../src/utils/habit-guard"
import { getLocale, setLocale, t } from "../src/utils/i18n"
import { userMessageAuthorLabel } from "../src/utils/message"
import { installRealOverlayI18n } from "./fixtures/i18n"

beforeAll(installRealOverlayI18n)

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
const hook = { role: "user", author: "hook", extra: { habit_guard: intercepted } }
const assistant = { role: "assistant", author: "assistant", habitGuard: advisory }

describe("habit guard presentation", () => {
  test("normalizes missing settings and clamps the repair limit while retaining the model", () => {
    const defaults = { mode: "intercept", max_interceptions: 2 }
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
    const info = {
      ...assistant,
      id: "msg_review",
      sessionID: "ses_review",
      parentID: "msg_request",
      sessionAgentID: "assistant",
      agentID: "assistant",
      resolvedRole: "assistant",
      channel: "assistant",
      originSource: "",
      time: { created: 100, completed: 150 },
      orderKey: "v1:0000000000000100:0000000000000030:0000000000000000:message:msg_review",
    }
    const prepared = prepareConversationView(
      { sessions: [{ sessionID: info.sessionID, agentID: info.agentID, messageIDs: [info.id] }], messages: [] },
      [{ info, parts: [] }],
    )
    expect(prepared.metadataOnlyMessages[0]).toMatchObject({ id: info.id, metadataOnly: false, habitGuard: advisory })
  })

  test("localizes the author, verdicts, categories and sources with the active catalog", async () => {
    const previous = getLocale()
    try {
      await setLocale("zh-CN")
      expect(userMessageAuthorLabel("hook")).toBe("习惯质检")
      expect(habitGuardVerdictTitle(intercepted, t)).toBe("习惯质检已拦截 · 自动修正（第 1/2 次）")
      expect(t(habitGuardCategoryKey(intercepted.category))).toBe("结果未验证")
      await setLocale("en-US")
      expect(userMessageAuthorLabel("hook")).toBe("Habit guard")
      expect(habitGuardVerdictTitle(advisory, t)).toBe("Habit guard reminder")
      expect(habitGuardVerdictTitle(exhausted, t)).toBe("After 2 automatic checks, a habit still needs attention")
      expect(t(habitGuardSourceKey("global_note"))).toBe("Habits you added")
    } finally {
      await setLocale(previous)
    }
  })
})
