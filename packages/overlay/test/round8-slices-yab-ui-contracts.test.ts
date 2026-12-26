import { beforeAll, describe, expect, test } from "bun:test"
import { loadLocale, t } from "../src/utils/i18n"
import { ApiError } from "../src/services/api"
import {
  beginComposerExpertSquadSearch,
  createGlobalComposerReferenceCatalogSnapshot,
  updateComposerExpertSquadSearch,
} from "../src/services/composer-expert-squad-catalog"
import { reconstructUnifiedPatchSides, vcsDiffToChangeGroups } from "../src/services/diff"
import {
  confirmedWorktreeTargets,
  managedWorktreeInventory,
  worktreeFailureSummary,
  type ProjectWorktreeInfo,
} from "../src/services/worktree"
import { FileDecodingError, canEdit, fileReadFailureKind } from "../src/components/FileEditorPane.io"
import { detectBundleDrift, isStaleChunkImportError } from "../src/utils/bundle-drift"
import { readWorkspaceDirectoryFailure } from "../src/utils/project-directory-error"
import { mergeQuickOpenWorkspacePaths, rankQuickOpenCandidates } from "../src/utils/quick-open-query"

describe("Round 8 Slices AA-AB pure-logic Overlay contracts", () => {
  beforeAll(async () => {
    await loadLocale("en-US")
  })
  test("AA-04 detects stale chunk import errors and bundle script drift", () => {
    expect(isStaleChunkImportError(new TypeError("Failed to fetch dynamically imported module: http://127.0.0.1/ui/assets/ArchivePanel-old.js"))).toBe(true)
    expect(isStaleChunkImportError(new Error("Importing a module script failed."))).toBe(true)
    expect(isStaleChunkImportError(new Error("Network timeout"))).toBe(false)

    const current = "http://127.0.0.1:17915/ui/assets/main-OLD123.js"
    const driftedHtml = `<!doctype html><html><head><script type="module" src="/ui/assets/main-NEW456.js"></script></head><body></body></html>`
    const sameHtml = `<!doctype html><html><head><script type="module" src="/ui/assets/main-OLD123.js"></script></head><body></body></html>`
    expect(detectBundleDrift(current, driftedHtml)).toBe(true)
    expect(detectBundleDrift(current, sameHtml)).toBe(false)
  })

  test("AA-07 preserves pagination cursor and merges subsequent Expert Squad pages without duplicates", () => {
    const initial = createGlobalComposerReferenceCatalogSnapshot("dir:work", {
      expert_squads: {
        page: {
          entries: [
            { id: "squad-1", name: "squad-1", display_label: "Squad 1", description: "One", source: "builtin" },
            { id: "squad-2", name: "squad-2", display_label: "Squad 2", description: "Two", source: "builtin" },
          ],
          next_cursor: "cursor-page-2",
        },
      },
      skills: { skills: [], issues: [] },
      mission_skills: { mission_skills: [], issues: [] },
    } as Parameters<typeof createGlobalComposerReferenceCatalogSnapshot>[1])

    expect(initial.search.nextCursor).toBe("cursor-page-2")
    const loading = beginComposerExpertSquadSearch(initial, "dir:work", "", "cursor-page-2")
    expect(loading.search.loadingMoreExpertSquads).toBe(true)

    const updated = updateComposerExpertSquadSearch(
      loading,
      "dir:work",
      "",
      {
        status: "fulfilled",
        value: {
          entries: [
            { id: "squad-2", name: "squad-2", display_label: "Squad 2", description: "Two", source: "builtin" },
            { id: "squad-3", name: "squad-3", display_label: "Squad 3", description: "Three", source: "local" },
          ],
          next_cursor: null,
        } as Parameters<typeof updateComposerExpertSquadSearch>[3] extends PromiseSettledResult<infer T> ? T : never,
      },
      ["squad-1"],
      "cursor-page-2",
    )

    expect(updated.squads.map((item) => item.id)).toEqual(["squad-1", "squad-2", "squad-3"])
    expect(updated.search.matchingIDs).toEqual(["squad-1", "squad-2", "squad-3"])
    expect(updated.search.nextCursor).toBeUndefined()
  })

  test("AB-03 parses Git combined merge-conflict patches as readable text diffs instead of non-text", () => {
    const combinedPatch = [
      "diff --cc conflict.txt",
      "index 1111111,2222222..0000000",
      "--- a/conflict.txt",
      "+++ b/conflict.txt",
      "@@@ -1,1 -1,1 +1,5 @@@",
      "++<<<<<<< HEAD",
      " -ours line",
      "+-theirs line",
      "++=======",
      "++theirs line",
      "++>>>>>>> branch",
    ].join("\n")

    const sides = reconstructUnifiedPatchSides(combinedPatch)
    expect(sides).not.toBeNull()
    expect(sides?.after).toContain("<<<<<<< HEAD")
    expect(sides?.after).toContain(">>>>>>> branch")

    const [group] = vcsDiffToChangeGroups(
      [{ file: "conflict.txt", patch: combinedPatch, additions: 5, deletions: 1, status: "modified" }],
      "unstaged",
      "C:\\repo",
    )
    expect(group?.changes[0]?.isText).toBe(true)
    expect(group?.changes[0]?.gitPatch).toBeUndefined()
  })

  test("AB-07 classifies FileDecodingError and decodeFailureEncoding cleanly", () => {
    const err = new FileDecodingError("broken.txt", "UTF-8", new TypeError("invalid byte sequence"))
    expect(fileReadFailureKind(err)).toBe("decoding")
    expect(canEdit({ type: "text", content: "ok" })).toBe(true)
    expect(canEdit({ type: "text", content: "", decodeFailureEncoding: "UTF-8" })).toBe(false)
  })

  test("AB-09 deduplicates Windows backslash and forward-slash dirty paths in Quick Open", () => {
    const candidates = rankQuickOpenCandidates({
      query: "café",
      projectDirectory: "C:\\workspace\\ab",
      openTabs: [{ tabID: "tab:1", path: "src/café & notes.ts", dirty: true }],
      workspacePaths: ["src\\café & notes.ts", "src/other.ts"],
    })
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({
      path: "src/café & notes.ts",
      fileName: "café & notes.ts",
      directory: "src",
      isOpen: true,
      isDirty: true,
    })

    const merged = mergeQuickOpenWorkspacePaths(
      ["src/café & notes.ts"],
      ["src\\café & notes.ts", "README.md"],
      "C:\\workspace\\ab",
    )
    expect(merged).toEqual(["src/café & notes.ts", "README.md"])
  })

  test("AB-04, AB-12, and AB-16 reconcile managed worktree inventory, confirmation targets, and concise failure summaries", () => {
    const items: ProjectWorktreeInfo[] = [
      {
        directory: "C:\\workspace\\ab",
        branch: "main",
        status: "primary",
        removable: false,
        occurrenceID: "occ-primary",
      } as ProjectWorktreeInfo,
      {
        directory: "C:\\workspace\\ab\\.opencorvus\\worktrees\\wt-1",
        branch: "wt-1",
        status: "managed",
        removable: true,
        occurrenceID: "occ-1",
      } as ProjectWorktreeInfo,
      {
        directory: "C:\\workspace\\ab\\.opencorvus\\worktrees\\wt-2",
        branch: "wt-2",
        status: "managed",
        removable: true,
        occurrenceID: "occ-2",
      } as ProjectWorktreeInfo,
    ]
    const inventory = managedWorktreeInventory(items)
    expect(inventory.visible).toHaveLength(2)
    expect(inventory.removable).toHaveLength(2)
    expect(inventory.lockedCount).toBe(0)

    expect(
      confirmedWorktreeTargets(
        [{ directory: items[1]!.directory, occurrenceID: "occ-1" }],
        items,
      ),
    ).toBe("ready")
    expect(
      confirmedWorktreeTargets(
        [{ directory: items[1]!.directory, occurrenceID: "occ-stale" }],
        items,
      ),
    ).toBe("changed")

    const dirtyErr = new ApiError(409, "/project/worktree/remove", { name: "WorktreeDirtyError" }, {}, "POST")
    const summary = worktreeFailureSummary(dirtyErr, items[2]!.directory)
    expect(summary).toBe(`wt-2 · ${t("vcs.dirty")}`)
  })

  test("AA-06 unwraps wrapped ProjectDirectoryIntegrityError causes for Work Ledger dialogs", () => {
    const apiErr = new ApiError(
      400,
      "path?directory=C%3A%5Cmissing",
      { name: "ProjectDirectoryIntegrityError", data: { directory: "C:\\missing", reason: "missing" } },
      {},
      "GET",
    )
    const wrapped = new Error("Path does not exist: C:\\missing", { cause: apiErr })
    expect(readWorkspaceDirectoryFailure(wrapped)).toEqual({ kind: "missing", directory: "C:\\missing" })
  })
})
