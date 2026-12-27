import { describe, expect, test } from "bun:test"
import {
  claimEditorDiagnostics,
  diagnosticScope,
  publishWorkspaceProblems,
  summarizeProblemsCoverage,
  workspaceProblems,
} from "../src/services/lsp"
import { summarizeContinuousGoalHud } from "../src/utils/continuous-goal-presentation"
import { shouldSendHostClearScreen } from "../src/components/terminal/model"

describe("Slices BK-BL overlay pure-logic coherence contracts", () => {
  test("BL-01: workspaceProblems retains incomplete, truncated, and skippedFiles coverage across live buffer updates and resets on clean scan", () => {
    const dir = "D:/demo/bl01-project"
    const scope = diagnosticScope(dir)

    publishWorkspaceProblems(scope, {
      files: [],
      totalErrors: 0,
      totalWarnings: 0,
      incomplete: true,
      truncated: true,
      skippedFiles: [
        { path: "src/app.ts", reason: "disabled" },
        { path: "src/worker.ts", reason: "unavailable" },
      ],
    })

    const afterScan = workspaceProblems(dir)
    expect(afterScan.incomplete).toBe(true)
    expect(afterScan.truncated).toBe(true)
    expect(afterScan.skippedFiles).toEqual([
      { path: "src/app.ts", reason: "disabled" },
      { path: "src/worker.ts", reason: "unavailable" },
    ])
    expect(summarizeProblemsCoverage(afterScan)).toEqual({
      incomplete: true,
      truncated: true,
      skippedCount: 2,
      disabledCount: 1,
      unavailableCount: 1,
      samplePaths: ["src/app.ts", "src/worker.ts"],
    })

    // Live buffer updates within the same scope preserve workspace scan coverage metadata.
    const handle = claimEditorDiagnostics(scope, "src/open.ts")
    handle.publish([
      {
        line: 3,
        character: 1,
        endLine: 3,
        endCharacter: 8,
        severity: "error",
        message: "Type mismatch",
      },
    ])
    const afterLiveEdit = workspaceProblems(dir)
    expect(afterLiveEdit.totalErrors).toBe(1)
    expect(afterLiveEdit.incomplete).toBe(true)
    expect(afterLiveEdit.skippedFiles).toHaveLength(2)
    handle.release()

    // A subsequent clean scan replaces previous partial coverage metadata.
    publishWorkspaceProblems(scope, {
      files: [],
      totalErrors: 0,
      totalWarnings: 0,
    })
    const afterCleanScan = workspaceProblems(dir)
    expect(summarizeProblemsCoverage(afterCleanScan)).toEqual({
      incomplete: false,
      truncated: false,
      skippedCount: 0,
      disabledCount: 0,
      unavailableCount: 0,
      samplePaths: [],
    })
  })

  test("BL-02: summarizeContinuousGoalHud shows token budget when token_budget caused the stop even if turnBudget is also set", () => {
    const tokenStopped = summarizeContinuousGoalHud({
      status: "budget_limited",
      reason: "token_budget",
      objective: "Keep verifying build and tests until all checks pass",
      tokensUsed: 2048,
      tokenBudget: 100,
      turnsAccepted: 1,
      turnBudget: 5,
    })
    expect(tokenStopped.budgetProgress).toEqual({
      kind: "tokens",
      used: 2048,
      limit: 100,
    })

    const tokenExhaustedImplicit = summarizeContinuousGoalHud({
      status: "paused",
      objective: "Token exhausted while turns remain",
      tokensUsed: 500,
      tokenBudget: 500,
      turnsAccepted: 1,
      turnBudget: 10,
    })
    expect(tokenExhaustedImplicit.budgetProgress).toEqual({
      kind: "tokens",
      used: 500,
      limit: 500,
    })

    const turnStopped = summarizeContinuousGoalHud({
      status: "budget_limited",
      reason: "turn_budget",
      objective: "Turn budget stopped goal",
      tokensUsed: 1200,
      tokenBudget: 50000,
      turnsAccepted: 5,
      turnBudget: 5,
    })
    expect(turnStopped.budgetProgress).toEqual({
      kind: "turns",
      used: 5,
      limit: 5,
    })

    const activeBothUnreached = summarizeContinuousGoalHud({
      status: "active",
      objective: "Active goal with both budgets remaining",
      tokensUsed: 300,
      tokenBudget: 5000,
      turnsAccepted: 2,
      turnBudget: 8,
    })
    expect(activeBothUnreached.budgetProgress).toEqual({
      kind: "turns",
      used: 2,
      limit: 8,
    })
  })

  test("BL-05: shouldSendHostClearScreen coordinates Ctrl+L clear only for running normal-buffer compatible shells", () => {
    expect(shouldSendHostClearScreen({ status: "running", bufferType: "normal", profileIcon: "powershell" })).toBe(true)
    expect(shouldSendHostClearScreen({ status: "running", bufferType: "normal", profileIcon: "bash" })).toBe(true)
    expect(shouldSendHostClearScreen({ status: "running", bufferType: "normal", profileIcon: "terminal" })).toBe(true)
    expect(shouldSendHostClearScreen({ status: "running", bufferType: "normal", profileIcon: "command-prompt" })).toBe(false)
    expect(shouldSendHostClearScreen({ status: "running", bufferType: "alternate", profileIcon: "powershell" })).toBe(false)
    expect(shouldSendHostClearScreen({ status: "exited", bufferType: "normal", profileIcon: "powershell" })).toBe(false)
  })
})
