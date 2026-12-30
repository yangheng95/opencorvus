import { describe, expect, test } from "bun:test"
import { ApiError } from "../src/services/api"
import { parseWorktreeDirtyConflict, parseWorktreeUnmergedConflict } from "../src/services/worktree"
import { shouldPreserveTextInputEdgeKey } from "../src/components/ui/combobox-focus"
import { rankQuickOpenCandidates, splitPathMatchIndexes } from "../src/utils/quick-open-query"
import { resolveAppDialogRole } from "../src/services/app-dialog"

describe("Round 8 overlay non-UI contracts — Worktrees, Quick Open, Combobox & Dialogs", () => {
  test("R8-02: parseWorktreeDirtyConflict & parseWorktreeUnmergedConflict extract exact 409 confirmation digests", () => {
    const dirtyErr = new ApiError(409, "project/worktree/remove", {
      name: "WorktreeDirtyError",
      data: {
        directory: "C:/repo/.opencorvus/.r/project/worktrees/fork-alpha",
        dirtyDigest: "a".repeat(64),
        dirtyPaths: ["src/draft.ts", "notes.txt"],
        truncated: false,
        message: "Refusing to remove worktree",
      },
    })
    expect(parseWorktreeDirtyConflict(dirtyErr)).toEqual({
      directory: "C:/repo/.opencorvus/.r/project/worktrees/fork-alpha",
      dirtyDigest: "a".repeat(64),
      dirtyPaths: ["src/draft.ts", "notes.txt"],
      truncated: false,
      message: "Refusing to remove worktree",
    })

    const unmergedErr = new ApiError(409, "project/worktree/remove", {
      name: "WorktreeUnmergedError",
      data: {
        directory: "C:/repo/.opencorvus/.r/project/worktrees/fork-alpha",
        branch: "opencorvus/fork-alpha",
        commit: "1234567890abcdef",
        primaryBranch: "main",
        forceUnmergedDigest: "b".repeat(64),
        message: "Unmerged commits",
      },
    })
    expect(parseWorktreeUnmergedConflict(unmergedErr)).toEqual({
      directory: "C:/repo/.opencorvus/.r/project/worktrees/fork-alpha",
      branch: "opencorvus/fork-alpha",
      commit: "1234567890abcdef",
      primaryBranch: "main",
      forceUnmergedDigest: "b".repeat(64),
      message: "Unmerged commits",
    })
  })

  test("R8-08: splitPathMatchIndexes and rankQuickOpenFiles preserve filename highlights on cross-directory queries", () => {
    // "src/billing/invoice.ts" -> directory "src/billing" (len 11), "/" at 11, filename starts at 12
    expect(splitPathMatchIndexes([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14], 11)).toEqual({
      directoryIndexes: [4, 5, 6, 7, 8, 9, 10],
      fileNameIndexes: [0, 1, 2],
    })

    const ranked = rankQuickOpenCandidates({
      query: "billing/inv",
      openTabs: [],
      workspacePaths: [
        "src/billing/invoice.ts",
        "src/billing/reconciliation/enterprise-statements/quarterly-invoice-settlement-calculator.ts",
        "src/auth/token.ts",
      ],
    })
    expect(ranked.length).toBe(2)
    expect(ranked[0]?.path).toBe("src/billing/invoice.ts")
    expect(ranked[0]?.directoryMatchIndexes).toEqual([4, 5, 6, 7, 8, 9, 10])
    expect(ranked[0]?.fileNameMatchIndexes).toEqual([0, 1, 2])
    expect(ranked[1]?.fileNameMatchIndexes?.length).toBeGreaterThanOrEqual(3)
  })

  test("R8-09: shouldPreserveTextInputEdgeKey preserves Home/End caret editing when input has text", () => {
    expect(shouldPreserveTextInputEdgeKey({ key: "Home", value: "billing/inv" })).toBe(true)
    expect(shouldPreserveTextInputEdgeKey({ key: "End", value: "s" })).toBe(true)
    expect(shouldPreserveTextInputEdgeKey({ key: "Home", value: "" })).toBe(false)
    expect(shouldPreserveTextInputEdgeKey({ key: "End", value: "billing", targetIsList: true })).toBe(false)
    expect(shouldPreserveTextInputEdgeKey({ key: "PageDown", value: "s" })).toBe(false)
  })

  test("R8-10: resolveAppDialogRole returns alertdialog for warning/error/danger dialogs and dialog otherwise", () => {
    expect(resolveAppDialogRole({ kind: "warning" })).toBe("alertdialog")
    expect(resolveAppDialogRole({ kind: "error" })).toBe("alertdialog")
    expect(resolveAppDialogRole({ kind: "info", okTone: "danger" })).toBe("alertdialog")
    expect(resolveAppDialogRole({ kind: "info", okTone: "accent" })).toBe("dialog")
    expect(resolveAppDialogRole({})).toBe("dialog")
  })
})
