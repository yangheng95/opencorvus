import { describe, expect, test } from "bun:test"
import { canSubmitContinuousGoal, goalBudgetEditingTarget } from "../src/utils/continuous-goal-submit"
import {
  isWorkLedgerConversationSession,
  standaloneConversationWorkLedgerRow,
  validateConversationSelectionSession,
} from "../src/services/conversation-session"

describe("Round 5 coherence contracts", () => {
  test("R5-01: successor goal creation ignores completed goal budget lock and usage", () => {
    const completedGoal = {
      status: "complete" as const,
      tokenBudget: 120_000,
      turnBudget: 5,
      tokensUsed: 92_269,
      turnsAccepted: 1,
    }

    expect(goalBudgetEditingTarget("create", completedGoal)).toBeUndefined()
    expect(goalBudgetEditingTarget("details", completedGoal)).toBe(completedGoal)
    expect(goalBudgetEditingTarget("complete", completedGoal)).toBe(completedGoal)
    expect(goalBudgetEditingTarget(null, completedGoal)).toBe(completedGoal)

    expect(
      canSubmitContinuousGoal({
        mode: "create",
        editing: goalBudgetEditingTarget("create", completedGoal),
        objective: "Verify successor continuous goal with fresh budget",
        tokens: "80000",
        turns: "3",
        reason: "",
        resume: false,
      }),
    ).toBe(true)
  })

  test("R5-02: conversation selection accepts standalone top-level assistant sessions and validates experience", () => {
    const standaloneAssistant = {
      id: "ses_standalone_01",
      kind: "assistant",
      title: "Harbor exhibits",
      directory: "C:/repo-m",
      time: { created: 1000, updated: 2000 },
    }
    expect(
      validateConversationSelectionSession(standaloneAssistant, {
        sessionID: "ses_standalone_01",
        experience: "chat",
      }),
    ).toEqual(standaloneAssistant)
    expect(isWorkLedgerConversationSession(standaloneAssistant)).toBe(false)
    expect(standaloneConversationWorkLedgerRow(standaloneAssistant, "C:/repo-m")).toEqual({
      kind: "chat",
      experience: "chat",
      id: "ses_standalone_01",
      sessionID: "ses_standalone_01",
      title: "Harbor exhibits",
      directory: "C:/repo-m",
      created: 1000,
      started: 1000,
      updated: 2000,
      pinned: false,
      status: "idle",
      pendingInteractions: 0,
    })

    const nativeWork = {
      id: "ses_work_01",
      kind: "assistant",
      directory: "C:/repo-m",
      metadata: { conversation: { experience: "work" } },
    }
    expect(
      validateConversationSelectionSession(nativeWork, {
        sessionID: "ses_work_01",
        experience: "work",
      }),
    ).toEqual(nativeWork)

    expect(() =>
      validateConversationSelectionSession(
        { id: "ses_mission_01", kind: "mission", directory: "C:/repo-m" },
        { sessionID: "ses_mission_01", experience: "chat" },
      ),
    ).toThrow("is a Mission and cannot open as a conversation")

    expect(() =>
      validateConversationSelectionSession(nativeWork, {
        sessionID: "ses_work_01",
        experience: "chat",
      }),
    ).toThrow("belongs to work, not chat")
  })
})
