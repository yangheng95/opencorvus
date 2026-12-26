import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { hostGit } from "@/util/git"
import { gitSourceSnapshot } from "@/util/git-source-paths"
import { gitSourceLinkDiffs } from "@/util/git-source-links"
import { Instance } from "@/project/instance"
import { Vcs } from "@/project/vcs"
import { Server } from "@/server/server"
import { tmpdir } from "../fixture/fixture"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function git(directory: string, args: string[]) {
  const result = await hostGit(args, { cwd: directory, timeoutProfile: "default" })
  expect(result.exitCode).toBe(0)
  return result.stdout.toString().trim()
}

test("gitSourceSnapshot returns indexed entries reusable by gitSourceLinkDiffs", async () => {
  await using project = await memoryProject("vcs-source-reuse")
  await fs.writeFile(path.join(project.path, "tracked.txt"), "hello\n")
  await git(project.path, ["add", "tracked.txt"])
  await git(project.path, ["commit", "-m", "track file"])
  await fs.writeFile(path.join(project.path, "fresh.txt"), "untracked\n")

  const target = await git(project.path, ["rev-parse", ":tracked.txt"])
  await git(project.path, ["update-index", "--add", "--cacheinfo", `120000,${target},removed-link`])
  const source = await gitSourceSnapshot(project.path)
  expect(source.tracked).toContain("tracked.txt")
  expect(source.untracked).toContain("fresh.txt")
  expect(source.indexed.find((entry) => entry.pathname === "tracked.txt")).toMatchObject({
    pathname: "tracked.txt",
    stage: 0,
    mode: "100644",
  })

  await git(project.path, ["update-index", "--force-remove", "--", "removed-link"])
  const links = await gitSourceLinkDiffs({ cwd: project.path, timeoutProfile: "fast" }, "index", undefined, { source })
  expect(links.get("removed-link")).toMatchObject({
    changed: true, status: "deleted", code: "D", stat: { additions: 0, deletions: 1, binary: false },
  })
}, 30_000)

test("Vcs.info resolves committed, modified, untracked, and unborn-HEAD states and honors AbortSignal", async () => {
  await using project = await memoryProject("vcs-info-unified")
  await git(project.path, ["branch", "-m", "feature-fast-vcs"])
  await fs.writeFile(path.join(project.path, "base.txt"), "v1\n")
  await git(project.path, ["add", "base.txt"])
  await git(project.path, ["commit", "-m", "base commit"])
  await fs.writeFile(path.join(project.path, "base.txt"), "v2\n")
  await fs.writeFile(path.join(project.path, "extra.txt"), "extra\n")

  const headShort = await git(project.path, ["rev-parse", "--short", "HEAD"])
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      const info = await Vcs.info()
      expect(info).toEqual({
        initialized: true,
        branch: "feature-fast-vcs",
        commit: headShort,
        clean: false,
        dirty: true,
        staged: 0,
        modified: 1,
        untracked: 1,
        conflicts: 0,
        ahead: 0,
        behind: 0,
        hasRemote: false,
      })

      const aborted = new AbortController()
      aborted.abort(new DOMException("Client disconnected", "AbortError"))
      await expect(Vcs.info({ abort: aborted.signal })).rejects.toMatchObject({ name: "AbortError" })
    },
  })

  await using unborn = await tmpdir()
  await git(unborn.path, ["init", "--initial-branch=unborn-main"])
  await fs.writeFile(path.join(unborn.path, "draft.txt"), "draft\n")
  await Instance.provideProjectIdentity({
    directory: unborn.path,
    fn: async () => {
      const info = await Vcs.info()
      expect(info).toEqual({
        initialized: true,
        branch: "unborn-main",
        commit: undefined,
        clean: false,
        dirty: true,
        staged: 0,
        modified: 0,
        untracked: 1,
        conflicts: 0,
        ahead: 0,
        behind: 0,
        hasRemote: false,
      })
    },
  })
}, 30_000)
