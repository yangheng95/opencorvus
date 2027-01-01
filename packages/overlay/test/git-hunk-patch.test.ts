import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveDiff, reviewPatch, vcsDiffToChangeGroups } from "../src/services/diff"
import { parseUnifiedHunks, buildSingleHunkPatch } from "../src/utils/git-hunk-patch"

test("extracts independent Git hunks with exact coordinates and newline markers", () => {
  const header = "diff --git a/a b.txt b/a b.txt\nindex 1205427..bb2fa87 100644\n--- a/a b.txt\t\n+++ b/a b.txt\t\n"
  const first = "@@ -1 +1,2 @@\n one\n+extra\n"
  const last = "@@ -14,2 +15,2 @@ function\n context\r\n-old\n+new\n\\ No newline at end of file\n"
  const hunks = parseUnifiedHunks(header + first + last)
  expect(hunks.map((hunk) => [hunk.oldStart, hunk.newStart])).toEqual([
    [1, 1],
    [14, 15],
  ])
  expect(buildSingleHunkPatch("a b.txt", hunks[0]!)).toBe(header + first)
  expect(buildSingleHunkPatch("a b.txt", hunks[1]!)).toBe(header + last)
})

test("retains the creation mode and null source of an untracked file", () => {
  const patch = "diff --git a/new b/new\nnew file mode 100644\n--- /dev/null\n+++ b/new\n@@ -0,0 +1 @@\n+text\n"
  expect(buildSingleHunkPatch("new", parseUnifiedHunks(patch)[0]!)).toBe(patch)
})

test("resolves the selected index and worktree patches independently for a shared path", async () => {
  const patch = "--- a/a.ts\n+++ b/a.ts\n@@ -20 +20 @@\n-old\n+index\n"
  const working = "--- a/a.ts\n+++ b/a.ts\n@@ -20 +20 @@\n-index\n+draft\n"
  const file = { file: "a.ts", additions: 1, deletions: 1 }
  const groups = [
    ...vcsDiffToChangeGroups([{ ...file, patch }], "staged", "/repo"),
    ...vcsDiffToChangeGroups([{ ...file, patch: working }], "unstaged", "/repo"),
  ]
  for (const group of groups) {
    const change = await resolveDiff({ filePath: file.file, groupID: group.id }, groups)
    expect(reviewPatch(change, "/repo")).toBe(group.gitScope === "staged" ? patch : working)
    const [hunk] = parseUnifiedHunks(change!.gitPatch!)
    expect(buildSingleHunkPatch(file.file, hunk!)).toBe(group.gitScope === "staged" ? patch : working)
  }
})

test("applies exported move receipts to another directory with and without a content edit", () => {
  const before = "sheet 42\n20:54\n"
  for (const after of ["sheet 42\n20:27\n", before]) {
    const directory = mkdtempSync(join(tmpdir(), "review-move-"))
    try {
      writeFileSync(join(directory, "初排 42.md"), before)
      const patch = reviewPatch({
        file: "初排 42.md -> 归档/签发 42.md",
        previousPath: "C:\\workspace\\初排 42.md",
        openPath: "C:\\workspace\\归档\\签发 42.md",
        status: "modified",
        isText: true,
        evidence: { kind: "complete", receipts: [] },
        additions: before === after ? 0 : 1,
        deletions: before === after ? 0 : 1,
        before,
        after,
      }, "C:/workspace")
      execFileSync("git", ["-c", "core.autocrlf=false", "apply", "-"], { cwd: directory, input: patch })
      expect(readdirSync(directory)).toEqual(["归档"])
      expect(readFileSync(join(directory, "归档", "签发 42.md"), "utf8")).toBe(after)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
})
