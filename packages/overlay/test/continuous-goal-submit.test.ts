import { expect, test } from "bun:test"
import {
  goalCreationDraftScope,
  reconcileGoalCreationDraft,
  updateGoalCreationDraft,
} from "../src/components/goal-editor-draft"
import {
  canSubmitContinuousGoal,
  parseContinuousGoalBudget,
  resolveContinuousGoalBudgetEscape,
  validateContinuousGoalBudget,
} from "../src/utils/continuous-goal-submit"

test("an independently authored goal survives another goal finishing for the same owner", () => {
  const owner = { authorityRevision: 7, selectionEpoch: 3, sourceKey: "chat:a", composerDraftKey: "chat:a" }
  const initial = reconcileGoalCreationDraft({
    current: undefined, scope: goalCreationDraftScope(owner), composerText: "Original note",
  })
  const authored = { objective: "Plan the extra bus", turns: "3", tokens: "50000", budgetOptionsOpen: true }
  const draft = updateGoalCreationDraft(initial, authored)
  const completed = { ...owner, currentGoalID: "other-window-goal" }
  expect(reconcileGoalCreationDraft({
    current: draft, scope: goalCreationDraftScope(completed), composerText: "New note",
  })).toMatchObject({ ...authored, objectiveEdited: true })
  const switched = { ...completed, selectionEpoch: 4, sourceKey: "mission:b", composerDraftKey: "mission:b" }
  expect(reconcileGoalCreationDraft({
    current: draft, scope: goalCreationDraftScope(switched), composerText: "Other project",
  })).toMatchObject({ objective: "Other project", tokens: "", turns: "", budgetOptionsOpen: false })
})

test("create and complete modes require non-whitespace objective or evidence", () => {
  expect(
    canSubmitContinuousGoal({
      mode: "create",
      objective: "   ",
      tokens: "",
      turns: "",
      reason: "",
      resume: false,
    }),
  ).toBe(false)

  expect(
    canSubmitContinuousGoal({
      mode: "create",
      objective: "Finish integration tests",
      tokens: "",
      turns: "",
      reason: "",
      resume: false,
    }),
  ).toBe(true)

  expect(
    canSubmitContinuousGoal({
      mode: "complete",
      editing: { status: "active", tokenBudget: 50_000, turnBudget: 10 },
      objective: "Finish integration tests",
      tokens: "50000",
      turns: "10",
      reason: "   ",
      resume: false,
    }),
  ).toBe(false)

  expect(
    canSubmitContinuousGoal({
      mode: "complete",
      editing: { status: "active", tokenBudget: 50_000, turnBudget: 10 },
      objective: "Finish integration tests",
      tokens: "50000",
      turns: "10",
      reason: "All 14 checks passed",
      resume: false,
    }),
  ).toBe(true)
})

test("details mode enables save only when budgets change, resume is checked, or status is budget_limited", () => {
  const active = { status: "active" as const, tokenBudget: 50_000, turnBudget: 10 }

  expect(
    canSubmitContinuousGoal({
      mode: "details",
      editing: active,
      objective: "Keep tests green",
      tokens: "50000",
      turns: "10",
      reason: "",
      resume: false,
    }),
  ).toBe(false)

  expect(
    canSubmitContinuousGoal({
      mode: "details",
      editing: active,
      objective: "Keep tests green",
      tokens: "60000",
      turns: "10",
      reason: "",
      resume: false,
    }),
  ).toBe(true)

  expect(
    canSubmitContinuousGoal({
      mode: "details",
      editing: { status: "paused", tokenBudget: undefined, turnBudget: undefined },
      objective: "Keep tests green",
      tokens: "",
      turns: "",
      reason: "",
      resume: true,
    }),
  ).toBe(true)

  expect(
    canSubmitContinuousGoal({
      mode: "details",
      editing: { status: "budget_limited", tokenBudget: 50_000, turnBudget: 10 },
      objective: "Keep tests green",
      tokens: "50000",
      turns: "10",
      reason: "",
      resume: false,
    }),
  ).toBe(true)

  expect(
    canSubmitContinuousGoal({
      mode: "details",
      editing: { status: "complete", tokenBudget: 50_000, turnBudget: 10 },
      objective: "Keep tests green",
      tokens: "60000",
      turns: "10",
      reason: "",
      resume: false,
    }),
  ).toBe(false)
})

test("budget parsing and validation reject zero, negative, fractional, cleared-existing, and below-usage limits", () => {
  expect(parseContinuousGoalBudget("")).toBeUndefined()
  expect(parseContinuousGoalBudget("   ")).toBeUndefined()
  expect(parseContinuousGoalBudget("0")).toBeUndefined()
  expect(parseContinuousGoalBudget("-5")).toBeUndefined()
  expect(parseContinuousGoalBudget("1.5")).toBeUndefined()
  expect(parseContinuousGoalBudget("1e4")).toBeUndefined()
  expect(parseContinuousGoalBudget(" 25000 ")).toBe(25_000)

  expect(validateContinuousGoalBudget({ raw: "" })).toBeNull()
  expect(validateContinuousGoalBudget({ raw: "", previous: 10_000 })).toBe("continuous_goal.validation.keep_budget")
  expect(validateContinuousGoalBudget({ raw: "0" })).toBe("continuous_goal.validation.budget")
  expect(validateContinuousGoalBudget({ raw: "-3" })).toBe("continuous_goal.validation.budget")
  expect(validateContinuousGoalBudget({ raw: "2.5" })).toBe("continuous_goal.validation.budget")
  expect(
    validateContinuousGoalBudget({ raw: "1000", previous: 2000, used: 1000, requireAboveUsed: true }),
  ).toBe("continuous_goal.validation.remaining")
  expect(
    validateContinuousGoalBudget({ raw: "1001", previous: 2000, used: 1000, requireAboveUsed: true }),
  ).toBeNull()

  expect(
    canSubmitContinuousGoal({
      mode: "create",
      objective: "Finish integration tests",
      tokens: "-5",
      turns: "",
      reason: "",
      resume: false,
    }),
  ).toBe(false)
  expect(
    canSubmitContinuousGoal({
      mode: "create",
      objective: "Finish integration tests",
      tokens: "50000",
      turns: "0",
      reason: "",
      resume: false,
    }),
  ).toBe(false)
  expect(
    canSubmitContinuousGoal({
      mode: "details",
      editing: { status: "active", tokenBudget: 50_000, turnBudget: 10, tokensUsed: 40_000, turnsAccepted: 5 },
      objective: "Keep tests green",
      tokens: "40000",
      turns: "10",
      reason: "",
      resume: false,
    }),
  ).toBe(false)
  expect(
    canSubmitContinuousGoal({
      mode: "details",
      editing: { status: "active", tokenBudget: 50_000, turnBudget: 10, tokensUsed: 40_000, turnsAccepted: 5 },
      objective: "Keep tests green",
      tokens: "",
      turns: "10",
      reason: "",
      resume: false,
    }),
  ).toBe(false)
})

test("resolveContinuousGoalBudgetEscape restores saved value on unsaved or invalid drafts and yields null when clean", () => {
  expect(resolveContinuousGoalBudgetEscape("", undefined)).toBeNull()
  expect(resolveContinuousGoalBudgetEscape("0", undefined)).toBe("")
  expect(resolveContinuousGoalBudgetEscape("-5", undefined)).toBe("")
  expect(resolveContinuousGoalBudgetEscape("50000", 50_000)).toBeNull()
  expect(resolveContinuousGoalBudgetEscape("0", 50_000)).toBe("50000")
  expect(resolveContinuousGoalBudgetEscape("", 50_000)).toBe("50000")
})
