import { afterEach, expect, test } from "bun:test"
import { hostGit } from "@/util/git"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Vcs } from "@/project/vcs"
import path from "node:path"
import fs from "node:fs/promises"
import { ConfigPaths } from "@/config/paths"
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

test("physical branch facts follow a real branch rename in the same identity context", async () => {
  await using project = await memoryProject("vcs-current-physical-branch")
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const initial = await git(project.path, ["branch", "--show-current"])
    expect((await Vcs.info()).branch).toBe(initial)
    await git(project.path, ["branch", "-m", "current-reader-225"])
    const info = await Vcs.info()
    const branches = await Vcs.branches()
    console.log("vcs225 physical", JSON.stringify({ initial, info, branches }))
    expect({ branch: info.branch, branches }).toEqual({
      branch: "current-reader-225",
      branches: [{ name: "current-reader-225", current: true }],
    })
  } })
}, 30_000)

async function configure(directory: string, marker: string, branch: string) {
  await git(directory, ["branch", "-m", branch])
  await fs.appendFile(path.join(directory, ".git/info/exclude"), "\n.opencorvus/\n")
  const config = ConfigPaths.projectFile(directory)
  await fs.mkdir(path.dirname(config), { recursive: true })
  await fs.writeFile(config, JSON.stringify({ model: "missing-vcs-reader/model", small_model: "missing-vcs-reader/model" }))
  await fs.writeFile(path.join(directory, "README.md"), marker + "\n")
}

async function read(directory: string, route: string) {
  await Instance.disposeAll()
  const response = await runOutsideInstanceContext(() => Server.App().request(route, {
    headers: { "x-opencorvus-directory": directory },
  }))
  return { status: response.status, body: await response.json() }
}

test("cold VCS readers return exact independent Git facts with unavailable execution models", async () => {
  await using first = await memoryProject("vcs-reader-first")
  await using second = await memoryProject("vcs-reader-second")
  await configure(first.path, "VcsReader-First", "reader-first")
  await configure(second.path, "VcsReader-Second", "reader-second")
  for (const [directory, marker, branch] of [[first.path, "VcsReader-First", "reader-first"], [second.path, "VcsReader-Second", "reader-second"]]) {
    const info = await read(directory!, "/vcs")
    expect(info).toMatchObject({ status: 200, body: {
      initialized: true, branch, commit: expect.any(String), clean: false, dirty: true,
      staged: 0, modified: 0, untracked: 1, conflicts: 0, ahead: 0, behind: 0, hasRemote: false,
    } })
    expect(await read(directory!, "/vcs/branches")).toEqual({ status: 200, body: [{ name: branch, current: true }] })
    const diff = await read(directory!, "/vcs/diff?mode=git&context=0")
    expect(diff).toMatchObject({ status: 200, body: [{ file: "README.md", status: "added", additions: 1, deletions: 0, patch: expect.stringContaining("+" + marker) }] })
  }
}, 60_000)

test("GET /vcs/diff merges multi-hunk full-context patches without duplicating lines", async () => {
  await using project = await memoryProject("vcs-multi-hunk")
  await configure(project.path, "MultiHunk", "multi-hunk")
  const target = path.join(project.path, "multi.txt")
  const initialLines = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`)
  await fs.writeFile(target, initialLines.join("\n") + "\n")
  await git(project.path, ["add", "multi.txt"])
  await git(project.path, ["commit", "-m", "add multi.txt"])

  const updatedLines = [...initialLines]
  updatedLines[2] = "line-3-edited"
  updatedLines[10] = "line-11-edited"
  updatedLines[17] = "line-18-edited"
  await fs.writeFile(target, updatedLines.join("\n") + "\n")

  const diff = await read(project.path, "/vcs/diff?mode=git")
  expect(diff.status).toBe(200)
  const entry = (diff.body as Array<{ file: string; patch?: string; additions: number; deletions: number }>).find(
    (item) => item.file === "multi.txt",
  )
  expect(entry).toMatchObject({ file: "multi.txt", additions: 3, deletions: 3 })
  const hunkHeaders = (entry?.patch ?? "").split(/\r?\n/).filter((line) => line.startsWith("@@ "))
  expect(hunkHeaders).toEqual(["@@ -1,20 +1,20 @@"])
}, 60_000)

test("parallel Project VCS readers keep each exact repository branch", async () => {
  await using first = await memoryProject("vcs-reader-parallel-first")
  await using second = await memoryProject("vcs-reader-parallel-second")
  await configure(first.path, "ParallelFirst", "parallel-first")
  await configure(second.path, "ParallelSecond", "parallel-second")
  await Instance.disposeAll()
  const results = await runOutsideInstanceContext(() => Promise.all([first.path, second.path].map(async (directory) => {
    const response = await Server.App().request("/vcs", { headers: { "x-opencorvus-directory": directory } })
    return { status: response.status, body: await response.json() }
  })))
  expect(results).toMatchObject([
    { status: 200, body: { branch: "parallel-first", untracked: 1 } },
    { status: 200, body: { branch: "parallel-second", untracked: 1 } },
  ])
}, 60_000)

test("plain directories return explicit VCS state and branch/diff prerequisite errors", async () => {
  await using directory = await tmpdir()
  expect(await read(directory.path, "/vcs")).toEqual({ status: 200, body: {
    initialized: false, clean: true, dirty: false, staged: 0, modified: 0, untracked: 0,
    conflicts: 0, ahead: 0, behind: 0, hasRemote: false,
  } })
  expect(await read(directory.path, "/vcs/branches")).toMatchObject({ status: 412, body: { name: "VcsPrerequisiteError", data: { reason: "not_git" } } })
  expect(await read(directory.path, "/vcs/diff?mode=git")).toMatchObject({ status: 412, body: { name: "VcsPrerequisiteError", data: { reason: "not_git" } } })
}, 30_000)

test("Git writes and commit-message streaming retain their execution model error", async () => {
  await using project = await memoryProject("vcs-reader-runtime-write")
  await configure(project.path, "VcsRuntimeMarker", "runtime-current")
  for (const [route, body] of [
    ["/vcs/branch", { branch: "runtime-current" }],
    ["/vcs/commit", { message: "Owned reader contract", expectedBranch: "runtime-current" }],
    ["/vcs/push", { expectedBranch: "runtime-current" }],
    ["/vcs/commit-message/stream", {}],
  ] as const) {
    await Instance.disposeAll()
    const response = await runOutsideInstanceContext(() => Server.App().request(route, {
      method: "POST", headers: { "x-opencorvus-directory": project.path, "content-type": "application/json" }, body: JSON.stringify(body),
    }))
    expect({ status: response.status, body: await response.json() }).toMatchObject({
      status: 400, body: { name: "ProviderModelNotFoundError", data: { providerID: "missing-vcs-reader", modelID: "model" } },
    })
  }
}, 60_000)

test("branch switching retains the live branch owner before returning current information", async () => {
  await using project = await memoryProject("vcs-reader-live-owner")
  await git(project.path, ["branch", "next-current-225"])
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    await Vcs.init()
    expect((await Vcs.switchBranch("next-current-225")).branch).toBe("next-current-225")
    expect(await Vcs.branch()).toBe("next-current-225")
    expect((await Vcs.branches()).find((branch) => branch.current)).toEqual({ name: "next-current-225", current: true })
  } })
}, 30_000)

test("branch deletion requires a reviewed, merged local tip outside every worktree", async () => {
  await using project = await memoryProject("vcs-reviewed-delete")
  await using linked = await tmpdir()
  const base = await git(project.path, ["rev-parse", "HEAD"])
  const next = await git(project.path, ["commit-tree", "HEAD^{tree}", "-p", base, "-m", "Independent work"])
  await git(project.path, ["branch", "topic/merged", base])
  await git(project.path, ["branch", "topic/ahead", next])
  await git(project.path, ["worktree", "add", "-b", "topic/linked", linked.path, base])
  const remove = async (name: string, expectedTip: string) => {
    const response = await runOutsideInstanceContext(() => Server.App().request("/vcs/branch/delete", {
      method: "POST",
      headers: { "x-opencorvus-directory": project.path, "content-type": "application/json" },
      body: JSON.stringify({ name, expectedTip }),
    }))
    return { status: response.status, body: await response.json() }
  }
  for (const [name, expectedTip, reason, actual] of [
    ["topic/merged", next, "branch_changed", base],
    ["topic/linked", base, "invalid_branch", base],
    ["topic/ahead", next, "git_operation_failed", next],
  ] as const) {
    expect(await remove(name, expectedTip)).toMatchObject({
      status: 412, body: { name: "VcsPrerequisiteError", data: { reason } },
    })
    expect(await git(project.path, ["rev-parse", "refs/heads/" + name])).toBe(actual)
  }
  expect(await remove("topic/merged", base.slice(0, 8))).toMatchObject({ status: 400 })
  const shortHead = await git(project.path, ["rev-parse", "--short", "HEAD"])
  expect(await remove("topic/merged", base)).toMatchObject({ status: 200, body: { commit: shortHead } })
  expect(await git(project.path, ["for-each-ref", "--format=%(refname)", "refs/heads/topic"]))
    .toBe("refs/heads/topic/ahead\nrefs/heads/topic/linked")
}, 60_000)

test("commit and push use the confirmed branch after a real checkout change", async () => {
  await using project = await memoryProject("vcs-confirmed-branch")
  await using remote = await tmpdir()
  await git(remote.path, ["init", "--bare"])
  await git(project.path, ["branch", "-m", "main"])
  await git(project.path, ["branch", "review"])
  await git(project.path, ["remote", "add", "origin", remote.path])
  await git(project.path, ["push", "--set-upstream", "origin", "main", "review"])
  const originalMain = await git(project.path, ["rev-parse", "main"])
  const content = "Exact review fixture content"
  const message = "Commit on the confirmed review branch"
  await fs.writeFile(path.join(project.path, "planned.md"), content + "\n")

  const post = async (route: string, body: object) => {
    const response = await runOutsideInstanceContext(() => Server.App().request(route, {
      method: "POST",
      headers: { "x-opencorvus-directory": project.path, "content-type": "application/json" },
      body: JSON.stringify(body),
    }))
    return { status: response.status, body: await response.json() }
  }
  expect(await post("/vcs/branch", { branch: "review" }))
    .toMatchObject({ status: 200, body: { branch: "review" } })
  const staleBranch = { status: 412, body: { name: "VcsPrerequisiteError", data: { reason: "branch_changed" } } }
  expect(await post("/vcs/commit", { message, expectedBranch: "main" })).toMatchObject(staleBranch)
  expect(await post("/vcs/push", { expectedBranch: "main" })).toMatchObject(staleBranch)
  expect(await git(project.path, ["status", "--short", "--", "planned.md"])).toBe("?? planned.md")

  expect(await post("/vcs/commit", { message, expectedBranch: "review" }))
    .toMatchObject({ status: 200, body: { info: { branch: "review", clean: true } } })
  expect(await git(project.path, ["show", "review:planned.md"])).toBe(content)
  expect(await git(project.path, ["log", "-1", "--format=%s", "review"])).toBe(message)
  expect(await post("/vcs/push", { expectedBranch: "review" }))
    .toMatchObject({ status: 200, body: { info: { branch: "review", ahead: 0 } } })
  expect(await git(remote.path, ["rev-parse", "refs/heads/review"])).toBe(await git(project.path, ["rev-parse", "review"]))
  expect(await git(remote.path, ["rev-parse", "refs/heads/main"])).toBe(originalMain)
}, 60_000)

test("a confirmed unborn checkout creates its first local commit", async () => {
  await using directory = await tmpdir()
  await git(directory.path, ["init", "--initial-branch=first-branch"])
  await git(directory.path, ["config", "user.name", "VCS fixture"])
  await git(directory.path, ["config", "user.email", "vcs-fixture@example.invalid"])
  await fs.writeFile(path.join(directory.path, "first.txt"), "First confirmed contents\n")
  await Instance.provideProjectIdentity({ directory: directory.path, fn: async () => {
    const current = await Vcs.info()
    expect(current).toMatchObject({ initialized: true, dirty: true })
    const first = await Vcs.commit("First local commit on the confirmed checkout", current.branch ?? null)
    expect(first.info).toMatchObject({ branch: "first-branch", clean: true, dirty: false })
    expect(await git(directory.path, ["show", "first-branch:first.txt"])).toBe("First confirmed contents")
  } })
}, 30_000)

test("physical branch facts belong to the selected linked checkout", async () => {
  await using project = await memoryProject("vcs-current-linked-checkout")
  const checkout = path.join(project.path, "linked-checkout")
  await git(project.path, ["worktree", "add", "-b", "linked-reader-225", checkout])
  await Instance.provideProjectIdentity({ directory: checkout, fn: async () => {
    const info = await Vcs.info()
    const branches = await Vcs.branches()
    console.log("vcs225 linked", JSON.stringify({ directory: Instance.directory, worktree: Instance.worktree, info, branches }))
    expect(info.branch).toBe("linked-reader-225")
    expect(branches.find((branch) => branch.current)).toEqual({ name: "linked-reader-225", current: true })
  } })
}, 30_000)
