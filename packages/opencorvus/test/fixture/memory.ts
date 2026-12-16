import path from "node:path"
import fs from "node:fs/promises"
import { createManagedTemporaryDirectory, removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import { Instance } from "../../src/project/instance"
import { Database } from "../../src/storage/db"
import { defer } from "../../src/util/defer"
import { declareNativeTaskProcessDeployment } from "../../src/runtime/task-process-deployment"
import { copyFixtureGit, runFixtureGit } from "./fixture"

let retirement: Promise<void> | undefined

function settleMemoryInstances() {
  // Project disposers and the database reset share the same process-wide publication owners.
  return retirement ??= retireMemoryInstances().finally(() => {
    retirement = undefined
  })
}

async function retireMemoryInstances() {
  const { Bus } = await import("../../src/bus")
  const { RuntimeExecutionSettlement } = await import("../../src/runtime/execution-settlement")
  // Publication retries must run after both admission owners have been released.
  let resume: (() => Promise<void>) | undefined
  await using recovery = defer(async () => { await resume?.() })
  using execution = RuntimeExecutionSettlement.acquireSettlementGate()
  execution.closeAdmission(["protocol_publication"])
  using publications = Bus.acquireProcessSettlementGate()
  try {
    execution.requestCancellation(["protocol_publication"], new Error("Memory fixture runtime is being retired"))
    await execution.waitForIdle(["protocol_publication"], 60_000)
    await Instance.disposeAll()
    await execution.waitForIdle(["protocol_publication"], 60_000)
  } catch (error) {
    resume = publications.rollback()
    throw error
  }
  publications.commit()
  execution.commit()
}

export async function memoryDirectory() {
  declareNativeTaskProcessDeployment()
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Memory tests require the repository test preload")
  const directory = await createManagedTemporaryDirectory(path.join(root, "fixtures"), "memory-")
  const physicalDirectory = await fs.realpath(directory)
  return {
    path: physicalDirectory,
    async [Symbol.asyncDispose]() {
      await settleMemoryInstances()
      const { ProcessSupervisor } = await import("../../src/shell/process-supervisor")
      await ProcessSupervisor.disposeLiveProcessesUnder(physicalDirectory)
      await removeManagedDirectoryTree(physicalDirectory)
    },
  }
}

export async function memoryProject(identitySeed?: string) {
  const project = await memoryDirectory()
  await copyFixtureGit(project.path, "unborn")
  if (identitySeed) {
    await fs.writeFile(path.join(project.path, ".opencorvus-test-project-identity"), identitySeed)
    await runFixtureGit(project.path, ["add", ".opencorvus-test-project-identity"])
  }
  await runFixtureGit(project.path, ["commit", "--allow-empty", "-m", "root"])
  return project
}

export async function scopedDirectory(root: string) {
  const directory = path.join(root, "scoped-project")
  await fs.mkdir(directory)
  await fs.writeFile(path.join(directory, ".git"), `gitdir: ${path.join(root, ".git").replaceAll("\\", "/")}\n`)
  await runFixtureGit(root, ["config", "core.worktree", root])
  return directory
}

export async function resetMemoryDatabase() {
  await settleMemoryInstances()
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  const databasePath = Database.Path()
  if (!root || !path.resolve(databasePath).startsWith(path.resolve(root))) {
    throw new Error(`Refusing to reset non-test database ${databasePath}`)
  }
  await Database.resetFiles(databasePath)
}
