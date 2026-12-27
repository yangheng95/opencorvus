import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "@/project/instance"
import { Vcs } from "@/project/vcs"
import { hostGit } from "@/util/git"
import { copyFixtureGit, tmpdir } from "../fixture/fixture"

afterEach(async () => {
  await Instance.disposeAll()
})

test("unborn repositories support literal filenames, added-file patches and explicit stage-all", async () => {
  await using project = await tmpdir()
  const directory = project.path
  await copyFixtureGit(directory, "unborn")
  await Instance.provideProjectIdentity({
    directory,
    fn: async () => {
      const file = "new 文件.txt"
      await fs.writeFile(path.join(directory, file), "first\n")
      expect(await Vcs.log()).toEqual([])
      const [created] = await Vcs.diff("unstaged")
      expect(await Vcs.stage({ patch: created.patch! })).toMatchObject({ staged: 1 })
      expect(await Vcs.unstage({ paths: [file] })).toMatchObject({ untracked: 1 })
      await Vcs.stage({ paths: [file] })
      await fs.writeFile(path.join(directory, "second.txt"), "second\n")
      const first = await Vcs.commit("All files", (await Vcs.info()).branch ?? null, { stageAll: true })
      expect(first.info).toMatchObject({ clean: true })
      expect((await Vcs.log())[0]).toMatchObject({ subject: "All files" })
    },
  })
}, 60_000)

test("selective commits preserve unstaged hunks and independent working files", async () => {
  await using repo = await tmpdir({ git: true })
  const directory = repo.path
  await Instance.provideProjectIdentity({
    directory,
    fn: async () => {
      const file = "two blocks.ts"
      const write = (name: string, text: string) => fs.writeFile(path.join(directory, name), text)
      const read = (name: string) => fs.readFile(path.join(directory, name), "utf8")
      const original = Array.from({ length: 24 }, (_, n) => "line " + n + "\n").join("")
      const branch = (await Vcs.info()).branch!
      await write(file, original)
      await expect(Vcs.commit("explicit index", branch, { stageAll: false })).rejects.toMatchObject({
        name: "VcsPrerequisiteError",
        data: { reason: "nothing_to_commit" },
      })
      expect(await Vcs.stage({ paths: [file] })).toMatchObject({ staged: 1 })
      expect(await Vcs.unstage({ paths: [file] })).toMatchObject({ untracked: 1 })
      await Vcs.commit("base", branch)
      await write(file, original.replace("line 1\n", "first\n").replace("line 22\n", "last\n"))
      await write("extra.txt", "keep\n")
      const diff = (await Vcs.diff("unstaged", { context: 2 })).find((item) => item.file === file)!
      const hunks = diff.patch!.split(/(?=^@@ )/m)
      expect(hunks.length).toBe(3)
      const patch = hunks[0] + hunks[1]
      await Vcs.stage({ patch })
      expect(await Vcs.status()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: file, indexStatus: "M", worktreeStatus: "M", staged: true, unstaged: true }),
          expect.objectContaining({ path: "extra.txt", untracked: true }),
        ]),
      )
      const [staged] = await Vcs.diff("staged")
      expect(staged).toMatchObject({ file, additions: 1, deletions: 1 })
      expect(await Vcs.unstage({ patch: staged.patch! })).toMatchObject({ staged: 0, modified: 1 })
      await Vcs.stage({ patch })
      const result = await Vcs.commit("focus | 中文 \u001f end", branch)
      expect(result.info).toMatchObject({ staged: 0, modified: 1, untracked: 1 })
      const committed = await hostGit(["show", "HEAD:" + file], { cwd: directory, timeoutProfile: "default" })
      expect(committed.text()).toBe(original.replace("line 1\n", "first\n"))
      expect(await Vcs.log({ limit: 1 })).toEqual([expect.objectContaining({ subject: "focus | 中文 \u001f end" })])
      const reviewed = (await Vcs.status()).map(({ path, revision, entryIdentity }) =>
        ({ path, expectedRevision: revision, expectedEntryIdentity: entryIdentity }))
      expect(await Vcs.discard({ entries: reviewed.filter(item => item.path === file) })).toMatchObject({ modified: 0, untracked: 1 })
      expect((await read(file)).replaceAll("\r\n", "\n")).toBe(committed.text())
      const deletion = reviewed.filter(item => item.path === "extra.txt")
      expect(await Vcs.discard({ entries: deletion, includeUntracked: true })).toMatchObject({ clean: true, discarded: deletion })
      expect(await Vcs.createBranch({ name: "topic/example", startPoint: "HEAD" })).toMatchObject({
        branch: "topic/example",
      })
      expect(await Vcs.branch()).toBe("topic/example")
      await write("stash.txt", "saved")
      const pushed = await Vcs.stashPush({ includeUntracked: true, message: "shelf" })
      expect({ clean: pushed.clean, paths: await Vcs.status() }).toEqual({ clean: true, paths: [] })
      const [stash] = await Vcs.stashes()
      expect(stash).toMatchObject({ index: 0, ref: "stash@{0}", message: expect.stringContaining("shelf") })
      expect(await Vcs.stashApply({ ref: stash.ref, expectedOid: stash.oid })).toMatchObject({ untracked: 1, oid: stash.oid })
      expect(await read("stash.txt")).toBe("saved")
      expect(await Vcs.stashDrop({ ref: stash.ref, expectedOid: stash.oid })).toMatchObject({ untracked: 1 })
      await Vcs.stashPush({ includeUntracked: true })
      expect(await Vcs.stashApply({ ref: "stash@{0}", expectedOid: (await Vcs.stashes())[0].oid, pop: true })).toMatchObject({ untracked: 1 })
      expect(await read("stash.txt")).toBe("saved")
    },
  })
}, 90_000)

test("invalid paths, refs and option-like branch names report prerequisite errors", async () => {
  await using repo = await tmpdir({ git: true })
  await Instance.provideProjectIdentity({
    directory: repo.path,
    fn: async () => {
      for (const file of ["", "../outside", "src/../outside", "/tmp/file", "C:\\outside", ".git/config"]) {
        await expect(Vcs.stage({ paths: [file] })).rejects.toMatchObject({ data: { reason: "invalid_path" } })
      }
      for (const name of ["--detach", "bad..name", " "]) {
        await expect(Vcs.createBranch({ name })).rejects.toMatchObject({ data: { reason: "invalid_branch" } })
      }
      await expect(Vcs.stashDrop({ ref: "--all", expectedOid: "a".repeat(40) })).rejects.toMatchObject({ data: { reason: "invalid_stash" } })
    },
  })
}, 30_000)

test("stash selectors and physical files retain their reviewed identity across competing edits", async () => {
  await using repo = await tmpdir({ git: true })
  const directory = repo.path
  await Instance.provideProjectIdentity({ directory, fn: async () => {
    const write = (file: string, value: string) => fs.writeFile(path.join(directory, file), value)
    await write("tracked", "base")
    await Vcs.commit("base", (await Vcs.info()).branch!)
    await write("tracked", "first")
    await Vcs.stashPush({ message: "first" })
    const [first] = await Vcs.stashes()
    await write("tracked", "second")
    await Vcs.stashPush({ message: "second" })
    const [second] = await Vcs.stashes()
    const request = { ref: first.ref, expectedOid: first.oid }
    for (const run of [() => Vcs.stashDrop(request), () => Vcs.stashApply(request), () => Vcs.stashApply({ ...request, pop: true })]) {
      await expect(run()).rejects.toMatchObject({ name: "VcsReviewConflictError",
        data: { reason: "stash_changed", expected: first.oid, current: second.oid } })
    }
    expect((await Vcs.stashes()).map(item => item.oid)).toEqual([second.oid, first.oid])
    for (const file of ["tracked", "untracked"]) {
      await write(file, "reviewed")
      const capture = async () => (await Vcs.status()).find(item => item.path === file)!
      const reviewed = await capture()
      if (file === "untracked") await fs.rename(path.join(directory, file), path.join(directory, "retired"))
      await write(file, "new edit")
      const current = await capture()
      await expect(Vcs.discard({ entries: [{ path: file, expectedRevision: reviewed.revision,
        expectedEntryIdentity: reviewed.entryIdentity }], includeUntracked: reviewed.untracked })).rejects.toMatchObject({
        name: "VcsReviewConflictError", data: { reason: "file_changed", target: file, current: current.revision },
      })
      expect(await capture()).toEqual(current)
      expect(await fs.readFile(path.join(directory, file), "utf8")).toBe("new edit")
    }
  } })
}, 90_000)

test("branch diff resolves unambiguous local default branch and rejects ambiguous default branches", async () => {
  await using repo = await tmpdir({ git: true })
  const directory = repo.path
  await hostGit(["branch", "-M", "main"], { cwd: directory, timeoutProfile: "fast" })
  await fs.writeFile(path.join(directory, "pricing.ts"), "export const v = 1\n")
  await hostGit(["add", "pricing.ts"], { cwd: directory, timeoutProfile: "fast" })
  await hostGit(["commit", "-m", "initial"], { cwd: directory, timeoutProfile: "fast" })

  await Instance.provideProjectIdentity({
    directory,
    fn: async () => {
      await Vcs.createBranch({ name: "feat/local-branch-diff", startPoint: "HEAD" })
      await fs.writeFile(path.join(directory, "pricing.ts"), "export const v = 2\n")
      await Vcs.commit("update pricing", "feat/local-branch-diff", { stageAll: true })

      const diffs = await Vcs.diff("branch")
      expect(diffs).toHaveLength(1)
      expect(diffs[0]).toMatchObject({ file: "pricing.ts", status: "modified", additions: 1, deletions: 1 })

      // Ambiguous local main + master without origin/HEAD or local init.defaultBranch reports origin_head_missing.
      await hostGit(["branch", "master", "main"], { cwd: directory, timeoutProfile: "fast" })
      await expect(Vcs.diff("branch")).rejects.toMatchObject({
        name: "VcsPrerequisiteError",
        data: { reason: "origin_head_missing" },
      })

      // Explicit local init.defaultBranch resolves ambiguity cleanly.
      await hostGit(["config", "--local", "init.defaultBranch", "main"], { cwd: directory, timeoutProfile: "fast" })
      const resolved = await Vcs.diff("branch")
      expect(resolved[0]).toMatchObject({ file: "pricing.ts", status: "modified" })
    },
  })
}, 60_000)
