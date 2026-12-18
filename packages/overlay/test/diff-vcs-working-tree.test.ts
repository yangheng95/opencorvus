import { describe, expect, test } from "bun:test"
import { reconstructUnifiedPatchSides, vcsDiffToChangeGroups } from "../src/services/diff"

describe("vcs diff conversion", () => {
  test("reconstructs exact before and after text from unified diff patches", () => {
    const patch = [
      "Index: src/calc.ts",
      "===================================================================",
      "--- src/calc.ts",
      "+++ src/calc.ts",
      "@@ -1,3 +1,4 @@",
      " export function add(a: number, b: number) {",
      "-  return a + b",
      "+  // verified",
      "+  return a + b",
      " }",
      "",
    ].join("\n")

    expect(reconstructUnifiedPatchSides(patch)).toEqual({
      before: "export function add(a: number, b: number) {\n  return a + b\n}\n",
      after: "export function add(a: number, b: number) {\n  // verified\n  return a + b\n}\n",
    })
  })

  test("converts text, truncated, and binary VCS diff entries into standard ChangeGroups", () => {
    const groups = vcsDiffToChangeGroups(
      [
        {
          file: "src/calc.ts",
          status: "modified",
          additions: 1,
          deletions: 0,
          patch: "@@ -1,1 +1,2 @@\n line1\n+line2\n",
        },
        {
          file: "assets/logo.png",
          status: "added",
          additions: 0,
          deletions: 0,
        },
        {
          file: "data/huge.txt",
          status: "modified",
          additions: 500,
          deletions: 20,
          patchTruncated: true,
        },
        {
          file: "notes/empty.txt",
          status: "added",
          additions: 0,
          deletions: 0,
          patch: "diff --git a/notes/empty.txt b/notes/empty.txt\nnew file mode 100644\nindex 0000000..e69de29\n",
        },
      ],
      "git",
      "/repo",
    )

    expect(groups).toHaveLength(1)
    expect(groups[0]?.observationKind).toBe("vcs_working_tree")
    expect(groups[0]?.changes).toHaveLength(4)
    expect(groups[0]?.changes[0]).toMatchObject({
      file: "src/calc.ts",
      isText: true,
      before: "line1\n",
      after: "line1\nline2\n",
      additions: 1,
      deletions: 0,
    })
    expect(groups[0]?.changes[1]).toMatchObject({
      file: "assets/logo.png",
      isText: false,
    })
    expect(groups[0]?.changes[2]).toMatchObject({
      file: "data/huge.txt",
      evidence: { kind: "incomplete", reason: "excerpt" },
    })
    expect(groups[0]?.changes[3]).toMatchObject({
      file: "notes/empty.txt",
      status: "added",
      isText: true,
      before: "",
      after: "",
      additions: 0,
      deletions: 0,
      evidence: { kind: "complete" },
    })
  })
})
