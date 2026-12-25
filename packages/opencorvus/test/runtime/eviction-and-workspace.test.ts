import { afterEach, expect, spyOn, test } from "bun:test"
import { appendFileSync } from "node:fs"
import { lstat, writeFile } from "node:fs/promises"
import path from "node:path"
import { EngineGitProcess } from "@/engine/git-process"
import { captureStableRoot, streamStableFile } from "@/execution-capsule/filesystem-tree"
import { Instance, InstanceTestHooks } from "@/project/instance"
import { ProjectGitLock } from "@/worktree/git-lock"
import { createEngineGitCheckpointTask } from "../fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("late eviction during global disposal converges and reopens admission", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  for (const directory of [first.path, second.path]) {
    await Instance.provide({ directory, fn: () => Instance.project.id })
  }
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const timeout = process.env.OPENCORVUS_PROJECT_RUNTIME_DISPOSAL_TIMEOUT_MS
  using hold = InstanceTestHooks.installBeforeConvergenceDisposal(async () => {
    started.resolve()
    await release.promise
  })
  try {
    process.env.OPENCORVUS_PROJECT_RUNTIME_DISPOSAL_TIMEOUT_MS = "20"
    Instance.scheduleConvergence({ maximumRetained: 1 })
    await started.promise
    // A second pass joins the first via the physical convergence tail.
    const pass = await Instance.converge({ maximumRetained: 1 })
    expect(pass.retained).toBe(2)
    const disposed = Instance.disposeAll()
    release.resolve()
    await disposed
    const reopened = await Instance.provide({ directory: first.path, fn: () => Instance.directory })
    expect(reopened).toBe(first.path)
  } finally {
    release.resolve()
    if (timeout === undefined) delete process.env.OPENCORVUS_PROJECT_RUNTIME_DISPOSAL_TIMEOUT_MS
    else process.env.OPENCORVUS_PROJECT_RUNTIME_DISPOSAL_TIMEOUT_MS = timeout
  }
}, 30_000)

test("creation inspects both source enumerations under the Project lease", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const enumerate = EngineGitProcess.sourceSnapshotPaths
    const readers: string[] = []
    using observed = spyOn(EngineGitProcess, "sourceSnapshotPaths").mockImplementation(async directory => {
      readers.push(ProjectGitLock.requireOwned().owner.projectID)
      return enumerate(directory)
    })
    await createEngineGitCheckpointTask({ projectPath: project.path, title: "Creation lease" })
    expect(readers).toEqual([Instance.project.id, Instance.project.id])
  } })
}, 30_000)

test("concurrent file growth emits the captured extent and reports a typed identity conflict", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "growing.txt")
  await writeFile(file, "initial")
  const root = await captureStableRoot(project.path)
  const expected = await lstat(file, { bigint: true })
  const chunks: string[] = []
  await expect(streamStableFile(root, file, expected, bytes => {
    expect(bytes).toBe(7)
    appendFileSync(file, "appended")
  }, chunk => chunks.push(Buffer.from(chunk).toString()), Buffer.alloc(3))).rejects.toMatchObject({
    name: "ExecutionCapsuleTreeInspectionConflictError", data: { reason: "file_identity_changed" },
  })
  expect(chunks.join("")).toBe("initial")
})
