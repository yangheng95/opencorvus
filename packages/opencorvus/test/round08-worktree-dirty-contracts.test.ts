import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { Instance } from "@/project/instance"
import { Worktree } from "@/worktree"
import { WorktreeGC } from "@/worktree/gc"
import { memoryProject } from "./fixture/memory"

function git(cwd: string, args: string[]) {
  execFileSync("git", args, { cwd, stdio: "ignore" })
}

describe("Round 8 backend worktree dirty & GC contracts", () => {
  test("R8-01: worktree removal and GC exclude OpenCorvus internal .opencorvus/.r runtime cache while still guarding user ignored files", async () => {
    await using project = await memoryProject("r8-01-internal-runtime")
    await fs.writeFile(path.join(project.path, ".gitignore"), ".opencorvus/\n*.secret\n", "utf8")
    await fs.writeFile(path.join(project.path, "base.txt"), "base\n", "utf8")
    git(project.path, ["add", ".gitignore", "base.txt"])
    git(project.path, ["commit", "-m", "seed"])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const created = await Worktree.create({ name: "r8-runtime-cache-only" })
        const internalCacheFile = path.join(
          created.directory,
          ".opencorvus",
          ".r",
          "project",
          "cache",
          "session-diffs",
          "prj_test",
          "diff-1.json",
        )
        await fs.mkdir(path.dirname(internalCacheFile), { recursive: true })
        await fs.writeFile(internalCacheFile, JSON.stringify({ files: [] }), "utf8")

        // Only internal OpenCorvus runtime cache exists -> clean for both GC and removal!
        expect(await WorktreeGC.gitClean(created.directory)).toBe(true)

        // Adding a user-owned ignored file MUST make GC see it as occupied and removal throw WorktreeDirtyError
        const userSecret = path.join(created.directory, "local.secret")
        await fs.writeFile(userSecret, "do-not-lose", "utf8")
        expect(await WorktreeGC.gitClean(created.directory)).toBe(false)

        let caught: unknown
        try {
          await Worktree.removeProjectWorktree({
            directory: created.directory,
            occurrenceID: created.occurrenceID,
          })
        } catch (error) {
          caught = error
        }
        expect(Worktree.WorktreeDirtyError.isInstance(caught)).toBe(true)
        const dirty = (caught as InstanceType<typeof Worktree.WorktreeDirtyError>).data
        expect(dirty.dirtyPaths).toEqual(["local.secret"])

        // Removing the user-owned ignored file leaves ONLY .opencorvus/.r/ -> removal succeeds cleanly with zero forceDigest!
        await fs.rm(userSecret)
        expect(await WorktreeGC.gitClean(created.directory)).toBe(true)
        const removed = await Worktree.removeProjectWorktree({
          directory: created.directory,
          occurrenceID: created.occurrenceID,
        })
        expect(removed.receipt).toEqual({ ok: true, status: "removed" })
        await expect(fs.stat(created.directory)).rejects.toMatchObject({ code: "ENOENT" })
      },
    })
  })
})
