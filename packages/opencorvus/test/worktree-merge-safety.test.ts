import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { materializeBuildMergeBackTool } from "@/build/merge-back-tool"
import { ensureGitProjectMetadata } from "@/engine/git-project-metadata"
import { Instance } from "@/project/instance"
import { Worktree } from "@/worktree"
import { runFixtureGit } from "./fixture/fixture"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

const filename = "shared notes.txt"

async function withBranches(run: (primary: string, branch: string, input: { branch: string; worktreeDir: string }) => Promise<void>) {
  await using project = await memoryProject()
  const primary = project.path
  await ensureGitProjectMetadata(primary)
  await fs.writeFile(path.join(primary, filename), "base\n")
  await runFixtureGit(primary, ["add", ".gitignore", ".gitattributes", filename])
  await runFixtureGit(primary, ["commit", "-m", "shared base"])
  const branch = await runFixtureGit(primary, ["branch", "--show-current"])
  const worktreeDir = path.join(primary, ".opencorvus", ".r", "managed")
  await runFixtureGit(primary, ["worktree", "add", "-b", "managed", worktreeDir])
  await Instance.provide({
    directory: primary,
    fn: () => run(primary, branch, { branch: "managed", worktreeDir }),
  })
}

test("merge_back reports the primary directory and preserves HEAD, index and working bytes separately", async () => {
  await withBranches(async (primary, branch, input) => {
    const head = await runFixtureGit(primary, ["rev-parse", "HEAD"])
    const file = path.join(primary, filename)
    await fs.writeFile(file, "staged draft\n")
    await runFixtureGit(primary, ["add", filename])
    await fs.writeFile(file, "working draft\n")
    await fs.writeFile(path.join(primary, "untracked.txt"), "new draft\n")
    const result = await Worktree.mergeSafely(input)
    expect(result).toMatchObject({
      status: "blocked", primaryDir: primary, primaryBranch: branch, dirtyPaths: [filename, "untracked.txt"], ...input,
    })
    const tool = materializeBuildMergeBackTool({ taskID: "test-merge", ...input })
    expect(await tool.execute!({}, { toolCallId: "test", messages: [] })).toMatchObject({
      status: "blocked", primary_dir: primary, primary_branch: branch, dirty_paths: [filename, "untracked.txt"],
    })
    expect(await runFixtureGit(primary, ["rev-parse", "HEAD"])).toBe(head)
    expect(await runFixtureGit(primary, ["show", ":" + filename])).toBe("staged draft")
    expect(await fs.readFile(file, "utf8")).toBe("working draft\n")
    expect(await fs.readFile(path.join(primary, "untracked.txt"), "utf8")).toBe("new draft\n")
  })
})

test("merge_back reports exact unmerged paths and the actual MERGE_HEAD for conflicting text", async () => {
  await withBranches(async (primary, branch, input) => {
    for (const directory of [primary, input.worktreeDir]) {
      await fs.writeFile(path.join(directory, filename), directory === primary ? "primary\n" : "managed\n")
      await runFixtureGit(directory, ["commit", "-am", "edit shared text"])
    }
    const tip = await runFixtureGit(primary, ["rev-parse", "HEAD"])
    expect(await Worktree.mergeSafely(input)).toEqual({
      status: "conflict", primaryBranch: branch, primaryTip: tip, conflictPaths: [filename], ...input,
    })
    expect(await runFixtureGit(input.worktreeDir, ["rev-parse", "MERGE_HEAD"])).toBe(tip)
  })
})

test("a managed index lock returns an infrastructure error with Git diagnostics", async () => {
  await withBranches(async (primary, _, input) => {
    await fs.writeFile(path.join(primary, filename), "primary\n")
    await runFixtureGit(primary, ["commit", "-am", "advance primary"])
    const index = await runFixtureGit(input.worktreeDir, ["rev-parse", "--git-path", "index"])
    await fs.writeFile(path.resolve(input.worktreeDir, index + ".lock"), "busy")
    expect(await Worktree.mergeSafely(input)).toMatchObject({
      status: "infra_error", stderr: expect.stringContaining("index.lock"), ...input,
    })
  })
})
