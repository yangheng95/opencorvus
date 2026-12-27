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
import { formatRsiQualificationSourceLabel } from "../src/components/settings/rsi-presentation"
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
    expect(chatA).not.toBe(chatB)
    expect(chatA).not.toBe(taskA)

    const unregister = registerReviewPanelPresenter(() => {})
    try {
      const request = requestReviewFocus({
        taskID: chatA,
        groupID: "agent:assistant",
        filePath: "src/constellation.ts",
      })
      expect(hasPendingReviewFocusForOwner(chatA)).toBe(true)
      expect(hasPendingReviewFocusForOwner(chatB)).toBe(false)

      const groups: ChangeGroup[] = [
        {
          id: "agent:assistant",
          label: "Assistant",
          changes: [
            {
              file: "notes/aurora-z.md",
              status: "added",
              additions: 1,
              deletions: 0,
              isText: true,
              evidence: { kind: "complete", before: "", after: "# Aurora Z\n" },
            },
            {
              file: "src/constellation.ts",
              status: "modified",
              additions: 1,
              deletions: 1,
              isText: true,
              evidence: { kind: "complete", before: "a", after: "b" },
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
      expect(pendingReviewFocus()).toBeUndefined()
      expect(hasPendingReviewFocusForOwner(chatA)).toBe(false)

      const owner = { directory: dir, authorityRevision: 1, selectEpoch: 2, scope: "git" as const }
      expect(reviewBadgeCount(owner, { ...owner, count: 8 }, true)).toBe(8)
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

  test("Z-07: formatRsiQualificationSourceLabel puts the localized timestamp first so turns from the same chat stay distinguishable when truncated", () => {
    const first = formatRsiQualificationSourceLabel(
      {
        kind: "session",
        title: "Use only publish_interactive_artifact to deliver a tiny self-contained static HTML card",
        agent: "assistant",
        time: Date.UTC(2026, 11, 27, 2, 46, 56),
      },
      "Session",
      "en-US",
    )
    const second = formatRsiQualificationSourceLabel(
      {
        kind: "session",
        title: "Use only publish_interactive_artifact to deliver a tiny self-contained static HTML card",
        agent: "assistant",
        time: Date.UTC(2026, 11, 27, 2, 52, 58),
      },
      "Session",
      "en-US",
    )
    expect(first.startsWith(new Date(Date.UTC(2026, 11, 27, 2, 46, 56)).toLocaleString("en-US"))).toBe(true)
    expect(second.startsWith(new Date(Date.UTC(2026, 11, 27, 2, 52, 58)).toLocaleString("en-US"))).toBe(true)
    expect(first.slice(0, 24)).not.toBe(second.slice(0, 24))
  })

  test("Z-08: validateContinuousGoalBudget flags zero, fractional, and over-limit budgets cleanly for collapsed summary surfacing", () => {
    expect(validateContinuousGoalBudget({ raw: "0" })).toBe("continuous_goal.validation.budget")
    expect(validateContinuousGoalBudget({ raw: "1.5" })).toBe("continuous_goal.validation.budget")
    expect(validateContinuousGoalBudget({ raw: "99999999999999999999" })).toBe("continuous_goal.validation.budget")
    expect(validateContinuousGoalBudget({ raw: "2500" })).toBeNull()
    expect(validateContinuousGoalBudget({ raw: "" })).toBeNull()
  })
})
