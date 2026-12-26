import { afterEach, expect, test } from "bun:test"
import { conforms, documentFor } from "./fixture/openapi"
import { ProtocolStore } from "@/protocol/store"
import { requireTask } from "@/engine/store"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("expired task replay resumes at the tail watermark and includes intervening writes", async () => {
  await using project = await memoryProject("wave74-task-live")
  const { taskID, sessionID } = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Watermark" })
      return { taskID, sessionID: requireTask(taskID).session_id! }
    },
  })
  const request = (path: string) => Server.App().request(`/task/${taskID}/${path}`, {
    headers: { "x-opencorvus-directory": project.path },
  })
  const publish = (value: number) => ProtocolStore.dispatchEphemeral({
    type: "agent.updated", aggregate: "task", taskID, sessionID, source: "test.watermark",
    orderKey: `live/${value}`, payload: { value },
  })
  const epoch = ProtocolStore.currentTaskLiveEpoch(taskID)
  publish(1)
  const expired = await request(`events?after_live=0&after_live_epoch=${epoch - 1}`)
  expect(await expired.text()).toContain("task.live_replay_expired")
  const boundary = ProtocolStore.currentTaskLiveSequence(taskID)
  const tail = await (await request("conversation")).json()
  expect(tail).toMatchObject({ lastLiveSequence: boundary, liveEpoch: epoch, transcript: [] })
  conforms(await documentFor(project.path), "task.conversation", { status: 200, body: tail })
  publish(2)
  const stream = await request(`events?after=${tail.lastSequence}&after_live=${tail.lastLiveSequence}&after_live_epoch=${tail.liveEpoch}`)
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
  try {
    const frame = await reader.read()
    expect(JSON.parse(frame.value!.replace(/^data: */, ""))).toMatchObject({
      type: "agent.updated", live_sequence: boundary + 1, live_epoch: epoch, payload: { value: 2 },
    })
  } finally {
    await reader.cancel()
  }
}, 30000)
