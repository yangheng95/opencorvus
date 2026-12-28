import { describe, expect, test } from "bun:test"
import {
  cancelReviewFocus,
  hasPendingReviewFocusForOwner,
  pendingReviewFocus,
  registerReviewPanelPresenter,
  requestReviewFocus,
  resolveReviewFocusTarget,
  reviewFocusSessionScopeKey,
} from "../src/services/review-focus"
import { resolveComposerModelState } from "../src/services/composer-model"
import { reviewBadgeCount } from "../src/store/board.selection"
import { validateContinuousGoalBudget } from "../src/utils/continuous-goal-submit"
import type { ChangeGroup } from "../src/services/diff"

describe("Harness Slices Y-Z overlay pure-logic contracts", () => {
  test("Z-01 & Z-06: reviewFocusSessionScopeKey distinguishes sessions sharing a directory, resolves exact files, and retires pending requests cleanly for Git badge counts", () => {
    const dir = "D:/workspace/repo-one"
    const chatA = reviewFocusSessionScopeKey({ kind: "session", id: "ses_alpha" }, dir)
    const chatB = reviewFocusSessionScopeKey({ kind: "session", id: "ses_beta" }, dir)
    const taskA = reviewFocusSessionScopeKey({ kind: "task", id: "tsk_alpha" }, dir)

    expect(chatA).toBe("session:session:ses_alpha:d:/workspace/repo-one")
    expect(chatB).toBe("session:session:ses_beta:d:/workspace/repo-one")
    expect(taskA).toBe("session:task:tsk_alpha:d:/workspace/repo-one")

    const unregister = registerReviewPanelPresenter(() => {})
    try {
      const request = requestReviewFocus({
        taskID: chatA,
        groupID: "agent:assistant",
        filePath: "src/constellation.ts",
      })
      expect(hasPendingReviewFocusForOwner(chatA)).toBe(true)
      expect(hasPendingReviewFocusForOwner(chatB)).toBe(false)

      const receipt = { sessionID: "ses_alpha", messageID: "msg_alpha", partID: "prt_alpha" }
      const groups: ChangeGroup[] = [
        {
          id: "agent:assistant",
          observationKind: "tool_interval",
          changes: [
            {
              file: "notes/aurora-z.md",
              openPath: "notes/aurora-z.md",
              status: "added",
              additions: 1,
              deletions: 0,
              isText: true,
              before: "",
              after: "# Aurora Z\n",
              evidence: { kind: "complete", receipts: [{ ...receipt, fileIndex: 0 }] },
            },
            {
              file: "src/constellation.ts",
              openPath: "src/constellation.ts",
              status: "modified",
              additions: 1,
              deletions: 1,
              isText: true,
              before: "a",
              after: "b",
              evidence: { kind: "complete", receipts: [{ ...receipt, fileIndex: 1 }] },
            },
          ],
          additions: 2,
          deletions: 1,
        },
      ]
      expect(resolveReviewFocusTarget(groups, request.target)).toEqual({
        filePath: "src/constellation.ts",
        groupID: "agent:assistant",
      })

      // Switching from Session to Git retires the pending request so the Git count badge shows.
      cancelReviewFocus(request.id)
      const owner = { directory: dir, authorityRevision: 1, selectEpoch: 2, scope: "git" as const }
      expect(reviewBadgeCount(owner, { ...owner, count: 8 }, true)).toBe(8)

      const next = requestReviewFocus({ ...request.target, taskID: chatB })
      expect(pendingReviewFocus()).toEqual(next)
      expect(next.target.taskID).toBe(chatB)
      expect(hasPendingReviewFocusForOwner(chatB)).toBe(true)
    } finally {
      cancelReviewFocus()
      unregister()
    }
  })

  test("Z-05: resolveComposerModelState reports checking while catalog is pending and unavailable only after an accepted catalog confirms absence", () => {
    const emptySet = new Set<string>()
    expect(
      resolveComposerModelState({
        selectedSource: false,
        composerModel: "deepseek/deepseek-flash",
        config: {},
        catalogStatus: "pending",
        connectedModelIDs: emptySet,
      }),
    ).toEqual({
      effectiveModel: "deepseek/deepseek-flash",
      available: false,
      requiresSelection: false,
      checking: true,
    })

    expect(
      resolveComposerModelState({
        selectedSource: false,
        composerModel: "",
        config: { model: "deepseek/deepseek-flash" },
        catalogStatus: "pending",
        connectedModelIDs: emptySet,
      }),
    ).toEqual({
      effectiveModel: "deepseek/deepseek-flash",
      available: false,
      requiresSelection: false,
      checking: true,
    })

    expect(
      resolveComposerModelState({
        selectedSource: false,
        composerModel: "deepseek/deepseek-flash",
        config: {},
        catalogStatus: "failed",
        connectedModelIDs: emptySet,
      }),
    ).toEqual({
      effectiveModel: "deepseek/deepseek-flash",
      available: false,
      requiresSelection: false,
    })

    expect(
      resolveComposerModelState({
        selectedSource: false,
        composerModel: "deepseek/deepseek-flash",
        config: {},
        catalogStatus: "ready",
        connectedModelIDs: new Set(["openai/gpt-5"]),
      }),
    ).toEqual({
      effectiveModel: "deepseek/deepseek-flash",
      available: false,
      requiresSelection: true,
      unavailable: true,
    })

    expect(
      resolveComposerModelState({
        selectedSource: false,
        composerModel: "deepseek/deepseek-flash",
        config: {},
        catalogStatus: "ready",
        connectedModelIDs: new Set(["deepseek/deepseek-flash"]),
      }),
    ).toEqual({
      effectiveModel: "deepseek/deepseek-flash",
      available: true,
      requiresSelection: false,
    })
  })

  test("Z-08: validateContinuousGoalBudget flags zero, fractional, and over-limit budgets cleanly for collapsed summary surfacing", () => {
    expect(validateContinuousGoalBudget({ raw: "0" })).toBe("continuous_goal.validation.budget")
    expect(validateContinuousGoalBudget({ raw: "1.5" })).toBe("continuous_goal.validation.budget")
    expect(validateContinuousGoalBudget({ raw: "99999999999999999999" })).toBe("continuous_goal.validation.budget")
    expect(validateContinuousGoalBudget({ raw: "2500" })).toBeNull()
    expect(validateContinuousGoalBudget({ raw: "" })).toBeNull()
  })
})
