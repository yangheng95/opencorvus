import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { materializeBuildMergeBackTool } from "@/build/merge-back-tool"
import { Config } from "@/config/config"
import { ensureGitProjectMetadata } from "@/engine/git-project-metadata"
import { requireTask } from "@/engine/store"
import * as Binding from "@/engine/task-execution-capsule-binding"
import { configureTaskIngressRunner } from "@/engine/task-root-ingress-delivery"
import * as Runtime from "@/execution-capsule/runtime"
import { initializeBundle } from "@/execution-capsule/oci-task-container"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Snapshot } from "@/snapshot"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { Workspace, WorkspaceLifecycleIdentityConflictError } from "@/workspace/workspace"
import { WorkspaceTable } from "@/workspace/workspace.sql"
import { Worktree } from "@/worktree"
import { WorktreeGC } from "@/worktree/gc"
import { ProjectGitLock } from "@/worktree/git-lock"
import { runFixtureGit as git } from "./fixture/fixture"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

async function inProject(run: (root: string, projectID: string) => Promise<void>) {
  await using project = await memoryProject()
  const root = project.path
  await ensureGitProjectMetadata(root)
  await fs.writeFile(path.join(root, "source.txt"), "base\n")
  await git(root, ["add", "source.txt"])
  await git(root, ["commit", "-m", "Wave 16 baseline"])
  await Instance.provide({ directory: root, fn: () => run(root, Instance.project.id) })
}

test("Workspace IDs retain independent branches and reject a historical shared directory", () =>
  inProject(async (root, projectID) => {
    const one = await Workspace.create({ id: "wrk_A-B", projectID })
    const two = await Workspace.create({ id: "wrk_a_b", projectID })
    expect(new Set([one.config.directory, two.config.directory]).size).toBe(2)
    expect(new Set([one.branch, two.branch]).size).toBe(2)
    for (const row of [one, two]) {
      expect(await git(row.config.directory, ["branch", "--show-current"])).toBe(row.branch!)
      await fs.writeFile(path.join(row.config.directory, "identity"), row.id)
    }
    Database.use((db) =>
      db
        .insert(WorkspaceTable)
        .values({
          id: "wrk_legacy",
          project_id: projectID,
          config: one.config,
          branch: "legacy",
        })
        .run(),
    )
    await expect(Workspace.remove({ id: one.id, projectID })).rejects.toBeInstanceOf(
      WorkspaceLifecycleIdentityConflictError,
    )
    await expect(
      Worktree.create({ name: path.basename(one.config.directory), reuseIfValid: true }),
    ).rejects.toBeInstanceOf(WorkspaceLifecycleIdentityConflictError)
    await expect(Worktree.remove({ directory: one.config.directory, occurrenceID: (await Worktree.listProjectWorktrees()).find(row => row.branch === one.branch)!.occurrenceID })).rejects.toBeInstanceOf(
      WorkspaceLifecycleIdentityConflictError,
    )
    expect(await fs.readFile(path.join(one.config.directory, "identity"), "utf8")).toBe(one.id)
    const review = await Workspace.remove({ id: two.id, projectID }).catch((error: unknown) => {
      if (Worktree.WorktreeDirtyError.isInstance(error)) return error.data
      throw error
    })
    if (!("dirtyDigest" in review)) throw new Error("Expected review of the second workspace's identity file")
    expect(review.dirtyPaths).toEqual(["identity"])
    expect((await Workspace.remove({ id: two.id, projectID, forceDirtyDigest: review.dirtyDigest })).id).toBe(two.id)
    expect(await git(root, ["rev-parse", one.branch!])).toBe(await git(one.config.directory, ["rev-parse", "HEAD"]))
  }))

test("GC re-proves clean bytes, branch tips and durable owners and collects the unchanged tree", () =>
  inProject(async (root, projectID) => {
    const trees: Worktree.Info[] = []
    for (const name of ["edited", "committed", "reowned", "clean"]) {
      const tree = await Worktree.create({ name })
      await Project.removeSandbox(projectID, tree.directory)
      trees.push(tree)
    }
    const [edited, committed, reowned, clean] = trees
    const checkedAt = Date.now() + 1000
    const plan = await WorktreeGC.inspect({ retentionDays: 0, now: checkedAt })
    const head = await git(root, ["rev-parse", "HEAD"])
    expect(plan.candidates).toHaveLength(4)
    expect(plan.candidates).toContainEqual(
      expect.objectContaining({
        directory: edited!.directory,
        branch: edited!.branch,
        head,
        checkedAt,
        reason: "old-clean",
        occurrence: expect.objectContaining({ inode: expect.any(String) }),
      }),
    )
    await fs.writeFile(path.join(edited!.directory, "source.txt"), "edited after inspect\n")
    await git(committed!.directory, ["commit", "--allow-empty", "-m", "in transit"])
    await Project.addSandbox(projectID, reowned!.directory)
    const result = await WorktreeGC.apply(plan)
    expect(result.summary).toEqual({ removed: 1, preserved: 3 })
    expect(result.settlements).toContainEqual(
      expect.objectContaining({ status: "removed", directory: clean!.directory }),
    )
    expect(await fs.readFile(path.join(edited!.directory, "source.txt"), "utf8")).toBe("edited after inspect\n")
    expect(await git(committed!.directory, ["log", "-1", "--format=%s"])).toBe("in transit")
    expect(Project.get(projectID)?.sandboxes).toContain(reowned!.directory)
  }))

test("a missing named worktree preserves the exact unmerged ref", () =>
  inProject(async (root, projectID) => {
    const tree = await Worktree.create({ name: "unfinished" })
    await git(tree.directory, ["commit", "--allow-empty", "-m", "keep me"])
    const tip = await git(tree.directory, ["rev-parse", "HEAD"])
    await Project.removeSandbox(projectID, tree.directory)
    await git(root, ["worktree", "remove", tree.directory])
    const failure = await Worktree.create({ name: tree.name }).catch((error) => error)
    expect(failure).toMatchObject({
      name: "WorktreeCreateFailedError",
      data: { message: expect.stringContaining("unmerged commits") },
    })
    expect(await git(root, ["rev-parse", tree.branch])).toBe(tip)
  }))

test("a prunable registration with a completed receipt can rebuild a fully merged branch", () =>
  inProject(async (root, projectID) => {
    const tree = await Worktree.create({ name: "recoverable" })
    await Project.removeSandbox(projectID, tree.directory)
    await fs.rm(tree.directory, { recursive: true })
    const rebuilt = await Worktree.create({ name: tree.name })
    expect(rebuilt).toEqual({
      name: tree.name,
      branch: tree.branch,
      directory: tree.directory,
      occurrenceID: expect.any(String),
    })
    expect(new Set([tree.occurrenceID, rebuilt.occurrenceID]).size).toBe(2)
    expect(await git(rebuilt.directory, ["rev-parse", "HEAD"])).toBe(await git(root, ["rev-parse", "HEAD"]))
  }))

test("GC preserves a re-created directory and a newly published Workspace reference", () =>
  inProject(async (root, projectID) => {
    const replaced = await Worktree.create({ name: "replaced" })
    const claimed = await Worktree.create({ name: "claimed" })
    for (const tree of [replaced, claimed]) await Project.removeSandbox(projectID, tree.directory)
    const plan = await WorktreeGC.inspect({ retentionDays: 0, now: Date.now() + 1000 })
    expect(plan.candidates).toHaveLength(2)
    await git(root, ["worktree", "remove", replaced.directory])
    await git(root, ["worktree", "add", replaced.directory, replaced.branch])
    Database.use((db) =>
      db
        .insert(WorkspaceTable)
        .values({
          id: "wrk_claimed",
          project_id: projectID,
          branch: claimed.branch,
          config: { type: "worktree", directory: claimed.directory },
        })
        .run(),
    )
    const result = await WorktreeGC.apply(plan)
    expect(result.summary).toEqual({ removed: 0, preserved: 2 })
    for (const tree of [replaced, claimed]) {
      expect(await git(tree.directory, ["branch", "--show-current"])).toBe(tree.branch)
    }
  }))

test("an invalidated project lease aborts before the next reset cleanup stage", () =>
  inProject(async () => {
    const tree = await Worktree.create({ name: "lease" })
    const keep = path.join(tree.directory, "untracked.txt")
    await fs.writeFile(keep, "after reset")
    let signal: AbortSignal | undefined
    using cut = Worktree.TestHooks.installAfterResetHard(async () => {
      const lease = ProjectGitLock.requireOwned()
      signal = lease.signal
      await lease.release()
    })
    await expect(Worktree.reset({ directory: tree.directory, operationID: "lease-lost" })).rejects.toThrow(
      "was released",
    )
    expect(signal?.aborted).toBe(true)
    expect(await fs.readFile(keep, "utf8")).toBe("after reset")
  }))

test("merge_back rejects a renamed branch and publishes only the verified commit after correction", () =>
  inProject(async (root) => {
    const tree = await Worktree.create({ name: "publisher" })
    const tool = materializeBuildMergeBackTool({
      taskID: "tsk_merge",
      branch: tree.branch,
      worktreeDir: tree.directory,
    })
    await git(tree.directory, ["branch", "-m", "renamed"])
    await git(tree.directory, ["commit", "--allow-empty", "-m", "source"])
    const tip = await git(tree.directory, ["rev-parse", "HEAD"])
    expect(await tool.execute!({}, { toolCallId: "blocked", messages: [], context: {} })).toMatchObject({
      status: "blocked",
      branch: tree.branch,
      reason: expect.stringContaining("renamed"),
    })
    await git(tree.directory, ["branch", "-m", tree.branch])
    expect(await tool.execute!({}, { toolCallId: "publish", messages: [], context: {} })).toMatchObject({
      status: "merged",
      primary_head: tip,
    })
    expect(await git(root, ["rev-parse", "HEAD"])).toBe(tip)
  }))

test("a frozen NamedPlan retains its primary branch across retries", () =>
  inProject(async (root) => {
    const plan = await Worktree.planNamed("frozen")
    await git(root, ["branch", "-m", "drifted"])
    const failure = await Worktree.create({ plan, reuseIfValid: true }).catch((error) => error)
    expect(failure).toMatchObject({
      name: "WorktreeCreateFailedError",
      data: { message: expect.stringContaining("drifted") },
    })
    await git(root, ["branch", "-m", plan.primaryBranch])
    expect(await Worktree.create({ plan, reuseIfValid: true })).toEqual({
      ...plan.info,
      occurrenceID: expect.any(String),
    })
  }))

test("OCI bundle initialization resumes partial links, verifies committed links and protects mismatches", async () => {
  await using dir = await memoryDirectory()
  const input = {
    taskID: "tsk_container",
    descriptor: {
      outerSourceRoot: dir.path,
      outerVisibleRoot: dir.path,
      controllerUnit: "controller.service",
      runc: "runc",
      systemctl: "systemctl",
      systemdRun: "systemd-run",
      toolchainRoot: "/usr",
      resources: { memoryMaxBytes: 1024, tasksMax: 4, nofileMax: 32, tmpfsMaxBytes: 2048, cpuQuotaPercent: 30 },
    },
    config: '{"ociVersion":"1.2.1"}\n',
  }
  const paths = await initializeBundle(input)
  await fs.unlink(paths.config)
  const link = path.join(paths.rootfs, "lib64")
  await fs.unlink(link)
  await initializeBundle(input)
  expect(await fs.readFile(paths.config, "utf8")).toBe(input.config)
  for (const name of ["bin", "sbin", "lib", "lib64"]) {
    expect(await fs.readlink(path.join(paths.rootfs, name))).toBe(path.join("usr", name))
  }
  await fs.unlink(link)
  await fs.symlink("wrong", link, "dir")
  await expect(initializeBundle(input)).rejects.toThrow("immutable binding")
  expect(await fs.readlink(link)).toBe("wrong")
})

test("Task cancellation waits for the physical capsule preparation and retires its unconsumed process file", async () => {
  await using dir = await memoryDirectory()
  const identity = { taskID: "tsk_late", cwd: dir.path }
  const file = path.join(dir.path, "process.json")
  const controller = new AbortController()
  const entered = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const events: string[] = []
  const resolve = spyOn(Binding, "resolveTaskProcessExecution").mockResolvedValue({
    kind: "task_capsule",
    capsule: { ...identity, root: dir.path, network: "none" },
  })
  const prepare = spyOn(Runtime, "wrapTaskCapsuleCommand").mockImplementation(async () => {
    entered.resolve()
    await finish.promise
    await fs.writeFile(file, "{}")
    await fs.writeFile(path.join(dir.path, "prepared"), "complete")
    events.push("prepared")
    return {
      executable: process.execPath,
      args: [],
      cwd: dir.path,
      env: {},
      processFile: file,
      containerUnit: "unit",
      descriptorSHA256: "test",
      sourceRoot: dir.path,
      unitName: undefined,
      systemctl: undefined,
    }
  })
  try {
    const launched = ProcessSupervisor.spawnTaskCommand(identity, {
      executable: "command",
      args: [],
      signal: controller.signal,
    }).catch((error) => error)
    await entered.promise
    controller.abort(new Error("cancelled during preparation"))
    const barrier = ProcessSupervisor.withTaskCancellationBarrier(identity.taskID, async () => {
      events.push("terminal")
      return fs.readdir(dir.path)
    })
    await Bun.sleep(20)
    finish.resolve()
    expect(await launched).toMatchObject({ message: "cancelled during preparation" })
    expect(await barrier).toEqual(["prepared"])
    expect(events).toEqual(["prepared", "terminal"])
  } finally {
    finish.resolve()
    prepare.mockRestore()
    resolve.mockRestore()
  }
})

test("task creation and replacement retain opt-outs and discover omitted fields consistently", () =>
  inProject(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        packageManager: "bun@1.4.3",
        scripts: { lint: "lint", typecheck: "typecheck", build: "build" },
      }),
    )
    await Config.updateProjectPatch({ prompt_profile: { active: "base" } })
    const { schedulerCapability } = await PromptProfileResolver.resolveSchedulerTurnProjection({
      projectDirectory: root,
      config: await Config.get(),
    })
    configureTaskIngressRunner(async () => {})
    const checks = { lint: false, named: { typecheck: { enabled: false } }, spec_check: { enabled: false } } as const
    const id = await EngineService.createTask(
      {
        requestID: "wave16-checks",
        request: "Check project source",
        productPillar: "code",
        promptProfile: schedulerCapability.expertSquadID,
        expectedPackageDigest: schedulerCapability.packageRevision.packageDigest,
        checks,
      },
      { actor: "user" },
    )
    const created = requireTask(id).metadata?.checks
    expect(created).toMatchObject({ ...checks, build: ["bun run build"] })
    await EngineService.updateTaskChecks(id, { checks: {} })
    expect(requireTask(id).metadata?.checks).toMatchObject({
      lint: ["bun run lint"],
      named: { typecheck: { enabled: true, commands: ["bun run typecheck"] } },
      spec_check: { enabled: true },
    })
    await EngineService.updateTaskChecks(id, { checks })
    expect(requireTask(id).metadata?.checks).toEqual(created)
  }))

test("concurrent snapshot restores use private indexes while the shared index is locked", () =>
  inProject(async (root, projectID) => {
    const names = ["a.txt", "b.txt", "c.txt"]
    for (const name of names) await fs.writeFile(path.join(root, name), name)
    const hash = await Snapshot.trackRequired()
    for (const name of names) await fs.writeFile(path.join(root, name), "changed")
    const gitDir = ProjectRuntimePaths.snapshotCacheRoot(root, projectID)
    const lock = path.join(gitDir, "index.lock")
    await fs.writeFile(lock, "another session", { flag: "wx" })
    const results = await Promise.all(names.map((name) => Snapshot.revert([{ hash, files: [name] }])))
    expect(results.map((item) => item.revertedFiles)).toEqual(names.map((name) => [name]))
    expect(await Promise.all(names.map((name) => fs.readFile(path.join(root, name), "utf8")))).toEqual(names)
    expect(await fs.readFile(lock, "utf8")).toBe("another session")
  }))
