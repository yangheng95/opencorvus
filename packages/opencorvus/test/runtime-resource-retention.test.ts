import { afterEach, expect, test } from "bun:test"
import { heapStats } from "bun:jsc"
import fs from "node:fs/promises"
import { createTask } from "./fixture/conversation-artifact"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { recordTaskInfrastructureError } from "@/engine/persist"
import { findArtifact } from "@/engine/store"
import { Instance } from "@/project/instance"
import { InstanceBootstrap } from "@/project/bootstrap"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { SessionPrompt } from "@/session/prompt"
import { recoverTaskArtifactsDuringBootstrap } from "@/task-artifact/recovery"
import { withTaskArtifactPublication } from "@/task-artifact/store"
import { compileBoard, compileConversationBoard } from "@/workbench/board"
import { listTaskConversationAgentSessions } from "@/orchestrator/task-event"
import { ProtocolStore } from "@/protocol/store"

afterEach(resetMemoryDatabase)

test("two projects reach serving leases while a Task artifact publisher owns the first directory", async () => {
  await using first = await memoryProject("publisher")
  await using second = await memoryProject("independent")
  const taskID = Identifier.ascending("task")
  await fs.mkdir(ProjectRuntimePaths.taskRoot(first.path, taskID), { recursive: true })
  const owned = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const writer = withTaskArtifactPublication([{ projectDirectory: first.path, taskID }], async () => {
    owned.resolve()
    await release.promise
  })
  try {
    await Promise.race([owned.promise, writer])
    const open = (directory: string) => Instance.provide({
      directory, init: InstanceBootstrap, fn: () => Instance.directory,
    })
    const started = performance.now()
    const ready = await Promise.all([open(first.path), open(second.path)])
    console.log("concurrent project admission ms", Math.round(performance.now() - started))
    expect(ready).toEqual([first.path, second.path])
    // A pending cross-process publication lock must allow teardown to drain.
    await Instance.disposeAll()
  } finally {
    release.resolve()
    await writer
  }
}, 60_000)

test("control and conversation readers project bounded incidents with exact evidence", async () => {
  await using project = await memoryProject("incident-read")
  const { taskID } = await createTask(project.path, "Incident read")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reason = "git add failed " + "warning\n".repeat(64_000) + "terminal timeout"
    const artifactID = recordTaskInfrastructureError({
      taskID, component: "build-host-observation", operation: "collect-git-workspace", reason,
    })
    const task = compileBoard({ taskID })
    const conversation = compileConversationBoard(taskID, listTaskConversationAgentSessions(taskID)).board
    for (const board of [task, conversation]) {
      const incident = board.processIncidents.find(item => item.id === artifactID)!
      expect(incident.source).toBe("infrastructure")
      expect(incident.message).toMatch(/^collect-git-workspace: git add failed [\s\S]+truncated [\s\S]+terminal timeout$/)
      expect(incident.message!.length).toBeLessThan(1024)
    }
    const event = ProtocolStore.latestTaskEvent(taskID, "task.infrastructure.failed")!
    expect(event.payload).toMatchObject({ details: expect.stringMatching(/^git add failed [\s\S]+terminal timeout$/) })
    expect(JSON.stringify(event.payload).length).toBeLessThan(24_000)
    expect(findArtifact({ taskID, artifactID })?.payload).toMatchObject({ reason })
  } })
}, 60_000)

test("cancelled artifact maintenance propagates teardown and a new pass verifies the same owner", async () => {
  await using project = await memoryProject("recovery-owner")
  const { scope } = await createTask(project.path, "Recovery owner")
  const cause = new Error("project teardown")
  await expect(recoverTaskArtifactsDuringBootstrap({ ...scope, signal: AbortSignal.abort(cause) })).rejects.toBe(cause)
  expect(await recoverTaskArtifactsDuringBootstrap(scope)).toEqual({ status: "completed", removed: [] })
}, 60_000)

test("control board budgets escaped UTF-8 previews and preserves every exact artifact locator", async () => {
  await using project = await memoryProject("control-budget")
  const { taskID } = await createTask(project.path, "Bounded control response")
  await Instance.provide({ directory: project.path, fn: async () => {
    const detail = '测量"\n'.repeat(300)
    const ids = Array.from({ length: 96 }, (_, index) => recordTaskInfrastructureError({
      taskID, component: "measurement", operation: "replay", reason: "Observation " + index,
      context: { rows: Array(8).fill(detail) }, now: Date.now() + index,
    }))
    const board = compileBoard({ taskID })
    expect(Buffer.byteLength(JSON.stringify(board))).toBeLessThanOrEqual(1024 * 1024)
    const items = board.artifacts.filter(item => item.kind === "task-infrastructure-error")
    expect(items.map(item => item.locator.artifact_id)).toEqual(ids)
    expect(items.at(-1)?.payload).toMatchObject({ reason: "Observation 95" })
    expect(board.processIncidents.filter(item => item.source === "infrastructure")).toHaveLength(ids.length)
    expect(findArtifact({ taskID, artifactID: items[0]!.locator.artifact_id })?.payload)
      .toMatchObject({ context: { rows: Array(8).fill(detail) } })
  } })
}, 90_000)

test("settled streamed turns retain a bounded number of live cancellation signals", async () => {
  await using project = await memoryProject("stream-lifetime")
  const model = { providerID: "resource-local", modelID: "controlled-stream" }
  const provider = startControlledStreamingProvider({ autoRelease: true, promptDeltas: [{ content: "Result" }] })
  const sample = async () => {
    await Bun.sleep(40)
    Bun.gc(true)
    await Bun.sleep(40)
    Bun.gc(true)
    return heapStats().objectTypeCounts.AbortSignal ?? 0
  }
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Stream lifetime" })
      async function run(count: number) {
        for (let i = 0; i < count; i++) {
          const result = await SessionPrompt.prompt({
            sessionID: session.id, author: "user", agent: "work", model,
            parts: [{ type: "text", text: "Measure streamed response " + i }],
          })
          expect(result.info).toMatchObject({ role: "assistant", finish: "stop" })
          expect(result.parts.find(part => part.type === "text")).toMatchObject({ text: "Result" })
          provider.requests.length = 0
        }
      }
      await run(4)
      const warm = await sample()
      await run(16)
      expect(await sample()).toBeLessThanOrEqual(warm + 16)
    } })
  } finally {
    provider.server.stop(true)
  }
}, 120_000)
