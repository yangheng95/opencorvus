import { createBashNetwork } from "@/tool/bash-network"
import { Sandbox } from "@/sandbox"
import { createToolExecutionDeadline } from "@/tool/execution-deadline"
import * as Cleanup from "@/engine/build-observation-cleanup"
import { EngineService } from "@/task-api"
import { afterEach, expect, spyOn, test } from "bun:test"
import { Instance, InstanceProcessAdmissionClosedError } from "@/project/instance"
import { BrowserRuntime } from "@/browser/runtime"
import {
  acquireDetachedDispatchSettlementGate,
  hasLiveDetachedDispatchPipeline,
  reserveDetachedDispatchPipeline,
  retireRecoveredDetachedDispatch,
  waitForDetachedDispatchPipelinesForTest,
} from "@/orchestrator/detached-dispatch"
import { beginBuildObservationCleanup, buildObservationCleanupRowsForTask } from "@/engine/build-observation-cleanup"
import { acquireControlLease, releaseControlLease, ControlLeaseFenceLostError } from "@/engine/control-lease"
import { recordTaskLevelBuildHostObservation } from "@/engine/persist"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Database } from "@/storage/db"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("a warm provide still discovering its entry respects a process idle receipt", async () => {
  await using project = await memoryProject("warm-provide")
  const enter = () => Instance.provide({ directory: project.path, fn: () => Instance.project.id })
  const projectID = await enter()
  {
    const pending = enter()
    using gate = Instance.acquireProcessSettlementGate()
    const rejected = expect(pending).rejects.toBeInstanceOf(InstanceProcessAdmissionClosedError)
    await gate.waitForIdle(1000)
    await rejected
  }
  expect(await enter()).toBe(projectID)
})

test("only an issued, active deletion token can reenter a retained project", async () => {
  await using project = await memoryProject("retired-admission")
  const projectID = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Instance.project.id })
  const close = () => Instance.closeProjectAdmission({ projectID, directories: [project.path] })
  const admission = await close()
  const enter = (projectDeletionAdmission: typeof admission) =>
    Instance.tryProvideActive({
      directory: project.path,
      projectDeletionAdmission,
      fn: () => Instance.project.id,
    })
  try {
    expect(await enter(admission)).toBe(projectID)
  } finally {
    admission[Symbol.dispose]()
  }
  await expect(enter(admission)).rejects.toThrow(`Project ${projectID} deletion admission is not active`)
  using successor = await close()
  expect(await enter(successor)).toBe(projectID)
})

test("detached dispatch liveness covers overlapping reservations and recovery settles the failed lineage", async () => {
  const id = Identifier.ascending("artifact")
  const one = Promise.withResolvers<void>(),
    two = Promise.withResolvers<void>()
  const reserve = (pipeline: Promise<void>) => reserveDetachedDispatchPipeline()({ pipeline, dispatchLineageID: id })
  reserve(one.promise)
  reserve(two.promise)
  one.resolve()
  await Bun.sleep(0)
  expect(hasLiveDetachedDispatchPipeline(id)).toBe(true)
  two.resolve()
  await waitForDetachedDispatchPipelinesForTest()
  reserve(Promise.reject(new Error("delivery failed")))
  using gate = acquireDetachedDispatchSettlementGate()
  await expect(gate.waitForIdle()).rejects.toBeInstanceOf(AggregateError)
  retireRecoveredDetachedDispatch(id)
  await expect(gate.waitForIdle()).resolves.toBeUndefined()
})

test("cleanup activation replacement rejects stale Build publication before retaining the winner", async () => {
  await using project = await memoryProject("build-retained-owner")
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      const { taskID } = await createBuildTask()
      const id = Identifier.ascending("artifact")
      const first = beginBuildObservationCleanup({ taskID, observationID: id, gitDir: project.path }).activation!
      const target = { target: "build_cleanup" as const, targetID: id }
      expect(releaseControlLease({ ...target, ...first, now: Date.now() })).toBe(true)
      const winner = acquireControlLease({
        ...target,
        ownerOccurrenceID: "winner",
        now: Date.now(),
        leaseMilliseconds: 120000,
      })
      expect(winner.acquired).toBe(true)
      const publish = (cleanupActivation: typeof first) =>
        recordTaskLevelBuildHostObservation({ id, taskID, executionMode: "current_project", cleanupActivation })
      expect(() => publish(first)).toThrow(ControlLeaseFenceLostError)
      expect(publish({ ownerOccurrenceID: "winner", leaseID: winner.lease.id })).toBe(id)
      expect(buildObservationCleanupRowsForTask(taskID)).toMatchObject([{ observation_id: id, status: "retained" }])
    },
  })
})

test("Linux native discovery and managed Chrome profile exclusion share the configured root", () => {
  const input = { platform: "linux" as const, homeDir: "/home/demo", env: { XDG_CONFIG_HOME: "/chosen" } }
  const directory = BrowserRuntime.resolveChromeUserDataDir(input)
  expect(directory).toBe("/chosen/google-chrome")
  expect(BrowserRuntime.resolveDefaultBrowserUserDataDirs(input)[0]).toMatchObject({
    id: "chrome",
    userDataDir: directory,
  })
  expect(() => BrowserRuntime.assertNonDefaultChromeUserDataDir(directory, input)).toThrow(BrowserRuntime.RuntimeError)
  expect(BrowserRuntime.assertNonDefaultChromeUserDataDir("/chosen/managed", input)).toBe("/chosen/managed")
})

async function createBuildTask() {
  const root = await Session.create({ kind: "root", title: "Build cleanup owner" })
  const taskID = Identifier.ascending("task")
  Database.immediateTransaction((db) =>
    db
      .insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: root.id,
        source: "test",
        product_pillar: "work",
        title: "Build",
        request: "Observe the workspace",
        time_created: Date.now(),
        metadata: { actor: "user" },
      })
      .run(),
  )

  return { taskID, root }
}

test.each(["Task", "Session"])(
  "%s deletion reclaims a Build that finished after cleanup enumeration",
  async (kind) => {
    await using project = await memoryProject("retention-cleanup-owner")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { taskID, root } = await createBuildTask()
        const gitDir = await Cleanup.resolveBuildObservationGitDir(project.path)
        const retain = () => {
          const id = Identifier.ascending("artifact")
          const cleanupActivation = beginBuildObservationCleanup({ taskID, observationID: id, gitDir }).activation!
          return recordTaskLevelBuildHostObservation({
            id,
            taskID,
            cleanupActivation,
            executionMode: "current_project",
          })
        }
        const original = retain()
        const settle = Cleanup.settleBuildObservationCleanup
        let later: string | undefined
        using injection = spyOn(Cleanup, "settleBuildObservationCleanup").mockImplementationOnce(async (input) => {
          await settle(input)
          later = retain()
        })
        if (kind === "Task") expect(await EngineService.deleteTask(taskID)).toBe(true)
        else
          expect(await EngineService.deleteSession(root.id, { deleteTasks: true })).toMatchObject({
            status: "tombstoned",
            sessionID: root.id,
          })
        expect(buildObservationCleanupRowsForTask(taskID).map((row) => [row.observation_id, row.status])).toEqual(
          expect.arrayContaining([
            [original, "complete"],
            [later, "complete"],
          ]),
        )
      },
    })
  },
  30000,
)
test("a rejected background network close reports the real process exit", async () => {
  using deadline = createToolExecutionDeadline({
    timeoutMs: 5000,
    settlementMs: 5000,
    signal: new AbortController().signal,
  })
  const policy = Sandbox.SandboxPolicySchema.parse({
    workspaceRoot: process.cwd(),
    mode: "workspace-write",
    allowedDomains: ["localhost"],
  })
  const network = createBashNetwork(policy, undefined, false, {}, deadline)
  await network.acquireResources()
  const proxy = network.proxy!
  const close = proxy.close.bind(proxy)
  using reject = spyOn(proxy, "close").mockImplementation(async () => {
    await close()
    throw new Error("proxy close rejected")
  })
  await expect(network.disposeBackground(async () => 7)).rejects.toMatchObject({
    message: "Bash background network cleanup failed after exit 7",
    cause: expect.objectContaining({ message: "proxy close rejected" }),
  })
})
