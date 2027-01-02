import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Identifier } from "../src/id/id"
import { hostGit } from "../src/util/git"
import { stageGitSourceEntries } from "../src/util/git-source-stage"
import { Vcs } from "../src/project/vcs"
import { File } from "../src/file"
import { Instance } from "../src/project/instance"
import { pinBuildObservationTree } from "../src/build/agent"
import { Snapshot } from "../src/snapshot"
import { ProjectRuntimePaths } from "../src/project/runtime-paths"
import { gitSourceStatus } from "../src/util/git-source-links"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { copyFixtureGit } from "./fixture/fixture"
import { captureBuildObservation, collectExecutionDiffs } from "../src/build/contribution-diff"

afterAll(resetMemoryDatabase)

test("current-project observations retain staged and working versions across the first commit", async () => {
  await using project = await memoryDirectory()
  const cwd = project.path
  await copyFixtureGit(cwd, "unborn")
  const file = path.join(cwd, "orders.txt")
  await fs.writeFile(file, "staged\n")
  await git(cwd, ["add", "orders.txt"])
  await fs.writeFile(file, "north\n")
  const capture = (name: string) =>
    captureBuildObservation({ worktreeDir: cwd, refName: `refs/opencorvus/observations/${name}` })
  const before = await capture("before")
  await fs.writeFile(file, "north\nsouth\n")
  const after = await capture("after")
  expect([before.head, after.head]).toEqual([null, null])
  expect((await git(cwd, ["show", `${before.tree}:orders.txt`])).text().trim()).toBe("north")
  expect(await collectExecutionDiffs(cwd, before.tree, after.tree)).toMatchObject([
    { file: "orders.txt", additions: 1, deletions: 0, before: { bytes: 6 }, after: { bytes: 12 } },
  ])
  await git(cwd, ["commit", "-m", "Accept staged orders"])
  const first = await capture("first")
  expect(first.head).toBe((await git(cwd, ["rev-parse", "HEAD"])).text().trim())
  expect((await git(cwd, ["show", "HEAD:orders.txt"])).text().trim()).toBe("staged")
  expect((await git(cwd, ["show", `${first.tree}:orders.txt`])).text().trim()).toBe("north\nsouth")
}, 60_000)

test("private staging initializes an empty tree and publishes subsequent physical revisions independently", async () => {
  await using project = await memoryProject()
  const cwd = project.path
  const file = "invoice [final].txt"
  async function capture(name: string) {
    const env = { GIT_INDEX_FILE: path.join(cwd, ".git", name) }
    let processes = 0
    const snapshot = await stageGitSourceEntries({
      cwd, env,
      run: (args, options) => {
        processes++
        return hostGit(args, options)
      },
    })
    expect(processes).toBeLessThanOrEqual(3)
    const tree = await hostGit(["write-tree"], { cwd, env })
    expect(tree.exitCode).toBe(0)
    return { snapshot, env, tree: tree.text().trim() }
  }
  const empty = await capture("empty-index")
  expect(empty.snapshot).toEqual({ tracked: [], untracked: [], paths: [] })
  expect((await fs.stat(empty.env.GIT_INDEX_FILE)).size).toBeGreaterThan(0)
  await fs.writeFile(path.join(cwd, file), "operator draft")
  await git(cwd, ["--literal-pathspecs", "add", "--", file])
  await fs.writeFile(path.join(cwd, file), "first review")
  const first = await capture("private index")
  expect(first.snapshot).toEqual({ tracked: [], untracked: [file], paths: [file] })
  await fs.writeFile(path.join(cwd, file), "second review")
  const second = await capture("private index")
  expect(second.snapshot).toEqual({ tracked: [file], untracked: [], paths: [file] })
  expect((await git(cwd, ["show", first.tree + ":" + file])).text()).toBe("first review")
  expect((await git(cwd, ["show", second.tree + ":" + file])).text()).toBe("second review")
  expect((await git(cwd, ["show", ":" + file])).text()).toBe("operator draft")
  const link = path.join(cwd, "back")
  await fs.unlink(path.join(cwd, file))
  await fs.symlink(cwd, link, process.platform === "win32" ? "junction" : "dir")
  const env = { GIT_INDEX_FILE: ".git/relative link index" }
  const links = await stageGitSourceEntries({ cwd, env })
  expect(links).toEqual({ tracked: [], untracked: ["back"], paths: ["back"] })
  const saved = await hostGit(["show", ":back"], { cwd, env })
  expect(saved.exitCode).toBe(0)
  expect(saved.stdout).toEqual(await fs.readlink(link, { encoding: "buffer" }))
  expect((await git(cwd, ["show", ":" + file])).text()).toBe("operator draft")
}, 90_000)

test("an isolated worktree stages source and project settings alongside a live session cache", async () => {
  await using project = await memoryProject("stage-with-runtime")
  const cache = ProjectRuntimePaths.sessionDiffPath(project.path, "project", Identifier.ascending("session"))
  await fs.mkdir(path.dirname(cache), { recursive: true })
  await fs.writeFile(cache, JSON.stringify({ version: 2, changes: [] }))
  await fs.writeFile(path.join(project.path, ".opencorvus", "opencorvus.json"), "{}")
  await fs.writeFile(path.join(project.path, "source.txt"), "source")
  const entries = [".opencorvus/opencorvus.json", "source.txt"]
  expect((await gitSourceStatus({ cwd: project.path }, "lines")).text()).toBe(
    entries.map(entry => `?? ${entry}\n`).join(""),
  )
  await stageGitSourceEntries({ cwd: project.path })
  expect((await git(project.path, ["diff", "--cached", "--name-only"])).text().trim().split("\n")).toEqual(entries)
})

test("Build snapshots honor committed weights, opted-in results, and the user's global ignore rules", async () => {
  await using project = await memoryProject("generated-snapshot")
  const cwd = project.path
  await fs.mkdir(path.join(cwd, "results"))
  await fs.writeFile(path.join(cwd, ".gitignore"), "!results/input.jsonl\n!explicit.pt\n")
  await fs.writeFile(path.join(cwd, ".git/global-ignore"), "private.txt\n")
  await git(cwd, ["config", "core.excludesFile", ".git/global-ignore"])
  await fs.writeFile(path.join(cwd, "tracked.pt"), "first\n")
  await git(cwd, ["add", "tracked.pt", ".gitignore"])
  await git(cwd, ["commit", "-m", "Track a model fixture"])
  for (const file of ["tracked.pt", "explicit.pt", "private.txt", "results/big.pt", "results/check.witness",
    "results/notes.md", "results/input.jsonl", "results/stream.jsonl", "results/job.log", "sample.jsonl"]) {
    await fs.writeFile(path.join(cwd, file), "current\n")
  }
  const tree = await pinBuildObservationTree({ worktreeDir: cwd, refName: "refs/opencorvus/test/generated" })
  expect((await git(cwd, ["ls-tree", "-r", "--name-only", tree])).text().trim().split("\n")).toEqual([
    ".gitignore", ".opencorvus-test-project-identity", "explicit.pt", "results/input.jsonl", "results/notes.md",
    "sample.jsonl", "tracked.pt",
  ])
  expect((await git(cwd, ["show", tree + ":tracked.pt"])).text()).toBe("current\n")
}, 60_000)

test("tracked files under ignored directories retain their current contents in source staging and Build pins", async () => {
  await using project = await memoryProject("stage-tracked-ignored")
  await fs.mkdir(path.join(project.path, "qa"))
  await fs.mkdir(path.join(project.path, "outputs"))
  await fs.writeFile(path.join(project.path, ".gitignore"), "qa/\n")
  await fs.writeFile(path.join(project.path, "qa/review.md"), "original review\n")
  await git(project.path, ["add", ".gitignore"])
  await git(project.path, ["add", "--force", "qa/review.md"])
  await git(project.path, ["commit", "-m", "Track original review under ignored QA"])
  await fs.writeFile(path.join(project.path, "qa/review.md"), "current review\n")
  await fs.writeFile(path.join(project.path, "qa/render.png"), "ignored render\n")
  await fs.writeFile(path.join(project.path, "outputs/plan.md"), "current delivery\n")
  await stageGitSourceEntries({ cwd: project.path })
  expect((await git(project.path, ["show", ":qa/review.md"])).text()).toBe("current review\n")
  expect((await git(project.path, ["ls-files"])).text().trim().split("\n")).toEqual([
    ".gitignore", ".opencorvus-test-project-identity", "outputs/plan.md", "qa/review.md",
  ])
  const index = await fs.readFile(path.join(project.path, ".git/index"))
  const tree = await pinBuildObservationTree({
    worktreeDir: project.path, refName: "refs/opencorvus/observations/tracked-ignored",
  })
  expect((await git(project.path, ["show", `${tree}:qa/review.md`])).text()).toBe("current review\n")
  expect((await git(project.path, ["show", `${tree}:outputs/plan.md`])).text()).toBe("current delivery\n")
  expect((await git(project.path, ["ls-tree", "-r", "--name-only", tree])).text().trim().split("\n")).toEqual([
    ".gitignore", ".opencorvus-test-project-identity", "outputs/plan.md", "qa/review.md",
  ])
  expect(await fs.readFile(path.join(project.path, ".git/index"))).toEqual(index)
}, 60_000)

test("a tracked regular file becoming a nested repository retains the new gitlink identity", async () => {
  await using project = await memoryProject("stage-tracked-gitlink")
  const slot = path.join(project.path, "slot")
  await fs.writeFile(slot, "old regular entry\n")
  await git(project.path, ["add", "slot"])
  await git(project.path, ["commit", "-m", "Regular slot"])
  await fs.unlink(slot)
  await fs.mkdir(slot)
  await git(slot, ["init"])
  await git(slot, ["config", "user.name", "Nested source"])
  await git(slot, ["config", "user.email", "nested@example.invalid"])
  await git(slot, ["commit", "--allow-empty", "-m", "Nested identity"])
  const nestedHead = (await git(slot, ["rev-parse", "HEAD"])).text().trim()
  await stageGitSourceEntries({ cwd: project.path })
  expect((await git(project.path, ["ls-files", "--stage", "--", "slot"])).text().trim()).toBe(
    `160000 ${nestedHead} 0\tslot`,
  )
}, 60_000)

async function git(root: string, args: string[]) {
  const result = await hostGit(args, { cwd: root })
  expect(result.exitCode).toBe(0)
  return result
}

async function commitFixtureChanges(message: string) {
  const current = await Vcs.info()
  return Vcs.commit(message, current.branch ?? null)
}

async function cyclic(root: string) {
  await fs.appendFile(path.join(root, ".git/info/exclude"), "\n.opencorvus/\n.gitattributes\n.gitignore\n")
  await fs.mkdir(path.join(root, "data"))
  await fs.mkdir(path.join(root, "aliases"))
  await fs.writeFile(path.join(root, "data/note.txt"), "finite source\n")
  for (const pathname of ["root-link", "aliases/root-back"])
    await fs.symlink(root, path.join(root, pathname), process.platform === "win32" ? "junction" : "dir")
}

test("real VCS commit stages each cyclic link once and reports the committed source clean", async () => {
  await using project = await memoryProject("stage-cyclic")
  await cyclic(project.path)
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      const committed = await commitFixtureChanges("Preserve actual source entries")
      expect(committed.info).toMatchObject({
        clean: true,
        dirty: false,
        staged: 0,
        modified: 0,
        untracked: 0,
        conflicts: 0,
      })
      const index = (await git(project.path, ["ls-files", "--stage", "-z"])).text().split("\0").filter(Boolean)
      expect(index.map((record) => [record.slice(0, 6), record.slice(record.indexOf("\t") + 1)])).toEqual([
        ["100644", ".opencorvus-test-project-identity"],
        ["120000", "aliases/root-back"],
        ["100644", "data/note.txt"],
        ["120000", "root-link"],
      ])
      for (const pathname of ["root-link", "aliases/root-back"])
        expect((await git(project.path, ["show", `HEAD:${pathname}`])).stdout).toEqual(
          await fs.readlink(path.join(project.path, pathname), { encoding: "buffer" }),
        )
      expect(await Vcs.diff("git")).toEqual([])
      expect(await File.status()).toEqual([])
      expect((await gitSourceStatus({ cwd: project.path })).text()).toBe("")
    },
  })
}, 120_000)

test("the real Snapshot private Git directory captures cyclic link identities", async () => {
  await using project = await memoryProject("stage-snapshot")
  await cyclic(project.path)
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const tree = await Snapshot.trackRequired()
      const gitdir = ProjectRuntimePaths.snapshotCacheRoot(Instance.project.worktree, Instance.project.id)
      const result = await git(project.path, ["--git-dir", gitdir, "ls-tree", "-r", "--name-only", tree])
      expect(result.text().split("\n").filter(Boolean)).toEqual([
        ".opencorvus-test-project-identity",
        "aliases/root-back",
        "data/note.txt",
        "root-link",
      ])
      expect((await git(project.path, ["--git-dir", gitdir, "show", `${tree}:root-link`])).stdout).toEqual(
        await fs.readlink(path.join(project.path, "root-link"), { encoding: "buffer" }),
      )
    },
  })
}, 60_000)

test("real type transitions retain their file mode, content and clean commit", async () => {
  await using project = await memoryProject("stage-type-transition")
  await cyclic(project.path)
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      await commitFixtureChanges("Link baseline")
      await fs.unlink(path.join(project.path, "root-link"))
      await fs.writeFile(path.join(project.path, "root-link"), "ordinary replacement\n")
      expect(
        (await Vcs.diff("git")).map(({ file, status, additions, deletions }) => ({
          file,
          status,
          additions,
          deletions,
        })),
      ).toEqual([{ file: "root-link", status: "modified", additions: 1, deletions: 1 }])
      expect((await commitFixtureChanges("Actual file type")).info.clean).toBe(true)
      expect((await git(project.path, ["ls-tree", "HEAD", "root-link"])).text().slice(0, 11)).toBe("100644 blob")
      expect((await git(project.path, ["show", "HEAD:root-link"])).text()).toBe("ordinary replacement\n")
    },
  })
}, 60_000)

test("same-byte file and directory replacements follow actual physical entry types", async () => {
  await using project = await memoryProject("stage-same-bytes")
  await cyclic(project.path)
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      await commitFixtureChanges("Physical baseline")
      const target = await fs.readlink(path.join(project.path, "root-link"), { encoding: "buffer" })
      await fs.unlink(path.join(project.path, "root-link"))
      await fs.writeFile(path.join(project.path, "root-link"), target)
      expect((await Vcs.info()).modified).toBe(1)
      expect((await commitFixtureChanges("Same bytes, actual file")).info.clean).toBe(true)
      expect((await git(project.path, ["ls-tree", "HEAD", "root-link"])).text().slice(0, 11)).toBe("100644 blob")
      expect((await git(project.path, ["show", "HEAD:root-link"])).stdout).toEqual(target)
      await fs.unlink(path.join(project.path, "root-link"))
      await fs.mkdir(path.join(project.path, "root-link"))
      await fs.writeFile(path.join(project.path, "root-link/note.txt"), "directory entry\n")
      await fs.symlink(
        project.path,
        path.join(project.path, "root-link/back"),
        process.platform === "win32" ? "junction" : "dir",
      )
      const committed = await commitFixtureChanges("Finite directory replacement")
      expect(committed.info.clean).toBe(true)
      const entries = (await git(project.path, ["ls-tree", "-r", "-z", "HEAD"])).text().split("\0").filter(Boolean)
      expect(entries.map(entry => [entry.slice(0, 6), entry.split("\t")[1]])).toEqual([
        ["100644", ".opencorvus-test-project-identity"],
        ["120000", "aliases/root-back"],
        ["100644", "data/note.txt"],
        ["120000", "root-link/back"],
        ["100644", "root-link/note.txt"],
      ])
      expect((await git(project.path, ["show", "HEAD:root-link/back"])).stdout).toEqual(target)
    },
  })
}, 60_000)

test("staged link renames preserve the index rename and actual clean working entry", async () => {
  await using project = await memoryProject("stage-link-rename")
  await cyclic(project.path)
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      await commitFixtureChanges("Rename baseline")
      await fs.rename(path.join(project.path, "root-link"), path.join(project.path, "renamed-link"))
      await stageGitSourceEntries({ cwd: project.path })
      // The workbench counts physical paths, while Git's native status pairs the rename.
      expect(await Vcs.info()).toMatchObject({ staged: 2, modified: 0, dirty: true, conflicts: 0 })
      expect((await gitSourceStatus({ cwd: project.path }, "lines")).text()).toBe("R  root-link -> renamed-link\n")
      expect((await commitFixtureChanges("Renamed physical entry")).info.clean).toBe(true)
    },
  })
}, 60_000)

test("a real unmerged link index is resolved to the actual current entry bytes", async () => {
  await using project = await memoryProject("stage-link-conflict")
  await cyclic(project.path)
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      await commitFixtureChanges("Conflict baseline")
      const blob = (await git(project.path, ["rev-parse", "HEAD:root-link"])).text().trim()
      const records =
        `0 ${"0".repeat(blob.length)}\troot-link\0` +
        [1, 2, 3].map((stage) => `120000 ${blob} ${stage}\troot-link\0`).join("")
      const installed = await hostGit(["update-index", "-z", "--index-info"], {
        cwd: project.path,
        input: (async function* () {
          yield Buffer.from(records)
        })(),
      })
      expect(installed.exitCode).toBe(0)
      expect((await Vcs.info()).conflicts).toBe(1)
      await stageGitSourceEntries({ cwd: project.path })
      expect((await git(project.path, ["ls-files", "--stage", "-z", "--", "root-link"])).text()).toBe(
        `120000 ${blob} 0\troot-link\0`,
      )
      expect(await Vcs.info()).toMatchObject({ clean: true, dirty: false, conflicts: 0, staged: 0, modified: 0 })
    },
  })
}, 60_000)

test("native nested repositories and uninitialized gitlinks retain their parent commit identities", async () => {
  await using project = await memoryProject("stage-gitlinks")
  const child = path.join(project.path, "child")
  await fs.mkdir(child)
  await git(child, ["init"])
  await git(child, ["config", "user.name", "OpenCorvus Test"])
  await git(child, ["config", "user.email", "source-test@example.invalid"])
  await fs.writeFile(path.join(child, "note.txt"), "child source\n")
  await git(child, ["add", "note.txt"])
  await git(child, ["commit", "-m", "Child identity"])
  const commit = (await git(child, ["rev-parse", "HEAD"])).text().trim()
  await stageGitSourceEntries({ cwd: project.path })
  await fs.mkdir(path.join(project.path, "uninitialized"))
  await git(project.path, ["update-index", "--add", "--cacheinfo", `160000,${commit},uninitialized`])
  let reads = 0
  const source = await stageGitSourceEntries({
    cwd: project.path,
    run(args, options) {
      if (args[0] === "ls-files") reads++
      return hostGit(args, options)
    },
  })
  expect(reads).toBe(1)
  expect(source.tracked).toContain("uninitialized")
  expect((await git(project.path, ["ls-files", "--stage", "-z", "--", "child", "uninitialized"])).text()).toBe(
    `160000 ${commit} 0\tchild\0` + `160000 ${commit} 0\tuninitialized\0`,
  )
}, 60_000)

test("link target edits and deletion produce actual link patches and a new clean commit", async () => {
  await using project = await memoryProject("stage-link-edit")
  await cyclic(project.path)
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      await commitFixtureChanges("Link baseline")
      await fs.unlink(path.join(project.path, "root-link"))
      await fs.symlink(
        path.join(project.path, "data"),
        path.join(project.path, "root-link"),
        process.platform === "win32" ? "junction" : "dir",
      )
      await fs.unlink(path.join(project.path, "aliases/root-back"))
      const diff = await Vcs.diff("git", { context: 0 })
      expect(diff.map(({ file, status, additions, deletions }) => ({ file, status, additions, deletions }))).toEqual([
        { file: "aliases/root-back", status: "deleted", additions: 0, deletions: 1 },
        { file: "root-link", status: "modified", additions: 1, deletions: 1 },
      ])
      expect(diff[1]!.patch!.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"))).toEqual([
        "+" + (await fs.readlink(path.join(project.path, "root-link"))),
      ])
      expect((await Vcs.info()).modified).toBe(2)
      expect(
        (await File.status()).map(({ path, status, added, removed }) => ({ path, status, added, removed })),
      ).toEqual([
        { path: "aliases/root-back", status: "deleted", added: 0, removed: 1 },
        { path: "root-link", status: "modified", added: 1, removed: 1 },
      ])
      expect((await commitFixtureChanges("Updated entry identities")).info.clean).toBe(true)
    },
  })
}, 60_000)

test("native filters, literal path names, deletion and subdirectory index names stay correct", async () => {
  await using project = await memoryProject("stage-native-files")
  await fs.writeFile(path.join(project.path, ".gitattributes"), "*.txt text eol=lf\n")
  await fs.writeFile(path.join(project.path, "old.txt"), "old\n")
  await stageGitSourceEntries({ cwd: project.path })
  await git(project.path, ["commit", "-m", "Native file baseline"])
  await fs.unlink(path.join(project.path, "old.txt"))
  await fs.mkdir(path.join(project.path, " sub"))
  const filename = "[a] #!.txt"
  await fs.writeFile(path.join(project.path, " sub", filename), "native\r\nfilter\r\n")
  await fs.symlink(
    project.path,
    path.join(project.path, " sub", "alias"),
    process.platform === "win32" ? "junction" : "dir",
  )
  await stageGitSourceEntries({ cwd: path.join(project.path, " sub") })
  const blob = (await git(project.path, ["show", `: sub/${filename}`])).text()
  expect(blob).toBe("native\nfilter\n")
  expect((await git(project.path, ["show", ": sub/alias"])).stdout).toEqual(
    await fs.readlink(path.join(project.path, " sub/alias"), { encoding: "buffer" }),
  )
  await stageGitSourceEntries({ cwd: project.path })
  expect((await git(project.path, ["diff", "--cached", "--name-status", "-z"])).text()).toBe(
    `A\0 sub/${filename}\0A\0 sub/alias\0D\0old.txt\0`,
  )
}, 60_000)

test("source staging commits the prepared entry when a concurrent observer reads refreshed file times", async () => {
  await using project = await memoryProject("stage-status-reader")
  const cwd = project.path
  const file = path.join(cwd, "entry.txt")
  await fs.writeFile(file, "first\n")
  await git(cwd, ["add", "entry.txt"])
  await fs.utimes(file, 1000000000, 1000000000)
  await fs.writeFile(path.join(cwd, "new.txt"), "source\n")
  let observation: string | undefined
  await stageGitSourceEntries({
    cwd,
    run: async (args, options) => {
      const result = await hostGit(args, options)
      if (options.env?.GIT_INDEX_FILE && observation === undefined) {
        observation = (await gitSourceStatus({ cwd }, "lines")).text()
      }
      return result
    },
  })
  expect(observation).toBe("A  entry.txt\n?? new.txt\n")
  expect((await git(cwd, ["show", ":new.txt"])).text()).toBe("source\n")
}, 60_000)

test("an actual concurrent canonical index write returns the predecessor conflict and preserves that index", async () => {
  await using project = await memoryProject("stage-index-race")
  await fs.writeFile(path.join(project.path, "new.txt"), "source\n")
  let changed = false
  let error: unknown
  try {
    await stageGitSourceEntries({
      cwd: project.path,
      run: async (args, opts) => {
        const result = await hostGit(args, opts)
        if (args.includes("add") && opts.env?.GIT_INDEX_FILE && !changed) {
          changed = true
          await git(project.path, ["add", "new.txt"])
        }
        return result
      },
    })
  } catch (cause) {
    error = cause
  }
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toBe(`Canonical Git index changed during checkpoint preparation: ${project.path}`)
  expect((await git(project.path, ["show", ":new.txt"])).text()).toBe("source\n")
  expect((await git(project.path, ["diff", "--cached", "--name-status", "-z"])).text()).toBe("A\0new.txt\0")
}, 60_000)

test("parallel build observations preserve each cyclic project link and the user index", async () => {
  await using first = await memoryProject("stage-pin-first")
  await using second = await memoryProject("stage-pin-second")
  await Promise.all(
    [first, second].map(async (project, index) => {
      await cyclic(project.path)
      const before = await fs.readFile(path.join(project.path, ".git/index"))
      const tree = await pinBuildObservationTree({
        worktreeDir: project.path,
        refName: `refs/opencorvus/observations/test-${index}`,
      })
      expect(
        (await git(project.path, ["ls-tree", "-r", "--name-only", tree])).text().split("\n").filter(Boolean),
      ).toEqual([".opencorvus-test-project-identity", "aliases/root-back", "data/note.txt", "root-link"])
      expect((await git(project.path, ["show", `${tree}:root-link`])).stdout).toEqual(
        await fs.readlink(path.join(project.path, "root-link"), { encoding: "buffer" }),
      )
      expect(await fs.readFile(path.join(project.path, ".git/index"))).toEqual(before)
    }),
  )
}, 60_000)
