import { describe, expect, test } from "bun:test"
import { commitReviewToChangeGroups } from "../src/services/diff"
import { selectNextPendingReviewTarget } from "../src/components/FileEditorPane.disk-review"
import { partitionDroppedAttachments } from "../src/components/ChatComposer.shared"

describe("Round 27 Slice CN overlay pure-logic remediation", () => {
  test("CN-02: commitReviewToChangeGroups projects immutable commit patches into read-only review groups", () => {
    const patch = [
      "diff --git a/src/sample.ts b/src/sample.ts",
      "index 1111111..2222222 100644",
      "--- a/src/sample.ts",
      "+++ b/src/sample.ts",
      "@@ -1,2 +1,2 @@",
      "-export const a = 1",
      "+export const a = 10",
      " export const b = 2",
      "",
    ].join("\n")

    const groups = commitReviewToChangeGroups("/repo/project-cn", {
      head: "29ec114f909a0000000000000000000000000000",
      base: "aa22f9080ff30000000000000000000000000000",
      files: 3,
      additions: 1,
      deletions: 1,
      changes: [
        { file: "src/sample.ts", status: "modified", additions: 1, deletions: 1, patch },
        { file: "square.png", status: "added", additions: 0, deletions: 0 },
        { file: "huge.log", status: "modified", additions: 500, deletions: 0, patchTruncated: true },
      ],
    })

    expect(groups).toHaveLength(1)
    const group = groups[0]!
    expect(group.gitScope).toBeUndefined()
    expect(group.commitRef).toBe("29ec114f909a0000000000000000000000000000")
    expect(group.changes).toHaveLength(3)
    expect(group.changes[0]).toMatchObject({
      file: "src/sample.ts",
      openPath: "src/sample.ts",
      status: "modified",
      isText: true,
      before: "export const a = 1\nexport const b = 2\n",
      after: "export const a = 10\nexport const b = 2\n",
      additions: 1,
      deletions: 1,
    })
    expect(group.changes[0]?.gitPatch).toBeUndefined()
    expect(group.changes[1]).toMatchObject({ file: "square.png", isText: false, additions: null, deletions: null })
    expect(group.changes[2]).toMatchObject({
      file: "huge.log",
      isText: true,
      evidence: { kind: "incomplete", reason: "excerpt" },
    })
  })

  test("CN-03: selectNextPendingReviewTarget advances to the next pending hunk and wraps when resolving the last hunk", () => {
    const hunks = [{ index: 0, id: "h0" }, { index: 2, id: "h2" }, { index: 4, id: "h4" }]
    expect(selectNextPendingReviewTarget(hunks, 1)?.id).toBe("h2")
    expect(selectNextPendingReviewTarget(hunks, 2)?.id).toBe("h2")
    expect(selectNextPendingReviewTarget(hunks, 5)?.id).toBe("h0")
    expect(selectNextPendingReviewTarget([{ index: 0, id: "h0" }], 1)?.id).toBe("h0")
    expect(selectNextPendingReviewTarget([], 0)).toBeUndefined()
  })

  test("CN-06: partitionDroppedAttachments separates dropped folders from valid sibling files before reading bytes", () => {
    const validFile = new File(["hello"], "square.png", { type: "image/png" })
    const dirFile = new File([], "docs", { type: "" })
    const items = [
      {
        kind: "file",
        getAsFile: () => dirFile,
        webkitGetAsEntry: () => ({ isDirectory: true, name: "docs" }),
      },
      {
        kind: "file",
        getAsFile: () => validFile,
        webkitGetAsEntry: () => ({ isDirectory: false, name: "square.png" }),
      },
    ]

    const result = partitionDroppedAttachments({
      items: items as unknown as DataTransferItemList,
      files: [dirFile, validFile] as unknown as FileList,
    })
    expect(result.directoryNames).toEqual(["docs"])
    expect(result.files).toEqual([validFile])

    const filesOnly = partitionDroppedAttachments({
      items: [] as unknown as DataTransferItemList,
      files: [validFile] as unknown as FileList,
    })
    expect(filesOnly.directoryNames).toEqual([])
    expect(filesOnly.files).toEqual([validFile])
  })
})
