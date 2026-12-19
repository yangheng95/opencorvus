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
      expect(await Vcs.stage({ patch: created.patch })).toMatchObject({ staged: 1 })
      expect(await Vcs.unstage({ paths: [file] })).toMatchObject({ untracked: 1 })
      await Vcs.stage({ paths: [file] })
      await fs.writeFile(path.join(directory, "second.txt"), "second\n")
      const first = await Vcs.commit("All files", null, { stageAll: true })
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
      expect(await Vcs.unstage({ patch: staged.patch })).toMatchObject({ staged: 0, modified: 1 })
      await Vcs.stage({ patch })
      const result = await Vcs.commit("focus | 中文 \u001f end", branch)
      expect(result.info).toMatchObject({ staged: 0, modified: 1, untracked: 1 })
      const committed = await hostGit(["show", "HEAD:" + file], { cwd: directory, timeoutProfile: "default" })
      expect(committed.text()).toBe(original.replace("line 1\n", "first\n"))
      expect(await Vcs.log({ limit: 1 })).toEqual([expect.objectContaining({ subject: "focus | 中文 \u001f end" })])
      expect(await Vcs.discard({ paths: [file, "extra.txt"] })).toMatchObject({ modified: 0, untracked: 1 })
      expect((await read(file)).replaceAll("\r\n", "\n")).toBe(committed.text())
      expect(await Vcs.discard({ paths: ["extra.txt"], includeUntracked: true })).toMatchObject({ clean: true })
      expect(await Vcs.createBranch({ name: "topic/example", startPoint: "HEAD" })).toMatchObject({
        branch: "topic/example",
      })
      expect(await Vcs.branch()).toBe("topic/example")
      await write("stash.txt", "saved")
      const pushed = await Vcs.stashPush({ includeUntracked: true, message: "shelf" })
      expect({ clean: pushed.clean, paths: await Vcs.status() }).toEqual({ clean: true, paths: [] })
      const [stash] = await Vcs.stashes()
      expect(stash).toMatchObject({ index: 0, ref: "stash@{0}", message: expect.stringContaining("shelf") })
      expect(await Vcs.stashApply(stash)).toMatchObject({ untracked: 1 })
      expect(await read("stash.txt")).toBe("saved")
      await Vcs.stashDrop(stash)
      expect(await Vcs.stashes()).toEqual([])
      await Vcs.stashPush({ includeUntracked: true })
      expect(await Vcs.stashApply({ ref: "stash@{0}", pop: true })).toMatchObject({ untracked: 1 })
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
      await expect(Vcs.stashDrop({ ref: "--all" })).rejects.toMatchObject({ data: { reason: "invalid_stash" } })
    },
  })
}, 30_000)
