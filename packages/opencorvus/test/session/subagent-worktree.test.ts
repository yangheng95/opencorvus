import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import {
  applyManagedSubagent,
  createSubagentWorktree,
  inspectSubagentWorktree,
  readSessionDelegationMetadata,
  removeSubagentWorktree,
} from "@/session/subagent-worktree"
import { hostGit } from "@/util/git"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

async function git(cwd: string, ...args: string[]) {
  const result = await hostGit(["--literal-pathspecs", ...args], { cwd })
  if (result.exitCode) throw new Error(result.stderr.toString())
}

test("committed renames keep both literal paths across inspection, retained apply and subsequent edits", async () => {
  await using project = await memoryProject("retained-worktree")
  const original = "旧稿.txt"
  const renamed = "新稿[1].txt"
  await git(project.path, "config", "core.quotePath", "true")
  await fs.writeFile(path.join(project.path, original), "First draft")
  await git(project.path, "add", original)
  await git(project.path, "commit", "-m", "Save the draft")
  await fs.writeFile(path.join(project.path, "notes.txt"), "Parent notes\n")

  const directory = project.path
  const wt = await Instance.provide({ directory, fn: () => createSubagentWorktree(directory) })
  const cwd = wt.worktreeDir
  try {
    const owner = await Instance.provide({ directory, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Owner" })
      const child = await Session.create({
        kind: "assistant", parentID: parent.id, directory: cwd, title: "Editor",
        metadata: { delegation: {
          kind: "session-local", worktreeIsolation: true, worktreeState: "active",
          worktreeDirectory: cwd, baseWorktree: wt.baseWorktree, baseHead: wt.baseHead,
          worktreeBaselineDigests: wt.baselineDigests, worktreeParentBaselineDigests: wt.parentBaselineDigests,
        } },
      })
      await git(cwd, "mv", original, renamed)
      await git(cwd, "add", "notes.txt")
      await git(cwd, "commit", "-m", "Rename the draft")
      const before = await inspectSubagentWorktree(readSessionDelegationMetadata(child))
      expect(before?.changed_files).toEqual([original, renamed].sort())
      expect(before?.diff_preview).toContain("First draft")
      const ids = { parentSessionID: parent.id, sessionID: child.id }
      const first = await applyManagedSubagent({ ...ids, cleanup: false })
      expect(first).toMatchObject({ kind: "applied", applied_files: [renamed], deleted_files: [original] })
      expect(await fs.readFile(path.join(project.path, renamed), "utf8")).toBe("First draft")
      return ids
    } })

    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const inspect = async () => inspectSubagentWorktree(readSessionDelegationMetadata(await Session.get(owner.sessionID)))
      const apply = () => applyManagedSubagent({ ...owner, cleanup: false })
      expect((await inspect())?.changed_files).toEqual([])
      await fs.writeFile(path.join(cwd, renamed), "Second draft\n")
      const revision = await inspect()
      expect(revision?.changed_files).toEqual([renamed])
      expect(revision?.diff_preview).toContain("Second draft")
      expect(await apply()).toMatchObject({ kind: "applied", applied_files: [renamed] })
      expect(await fs.readFile(path.join(project.path, renamed), "utf8")).toBe("Second draft\n")
      await fs.writeFile(path.join(project.path, renamed), "Owner revision\n")
      await fs.writeFile(path.join(cwd, renamed), "Third draft\n")
      expect(await apply()).toMatchObject({ kind: "apply_conflict", conflicts: [{ path: renamed }] })
      expect(await fs.readFile(path.join(project.path, renamed), "utf8")).toBe("Owner revision\n")
    } })
  } finally {
    await removeSubagentWorktree(directory, cwd)
  }
}, 120_000)
