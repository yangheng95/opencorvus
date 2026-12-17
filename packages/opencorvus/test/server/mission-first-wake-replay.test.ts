import { afterAll, expect, test } from "bun:test"
import { Hono } from "hono"
import { Config } from "@/config/config"
import { currentMissionExecutionClosure, MissionExecutionClosureTestHooks } from "@/mission/execution-closure"
import { Instance } from "@/project/instance"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { serverErrorResponse } from "@/server/error-handler"
import { MissionRoutes } from "@/server/routes/mission"
import { Session } from "@/session"
import { SessionWake } from "@/session/wake"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

const model = "first-mission-replay/offline"

async function missionRoutes(...directories: string[]) {
  for (const directory of directories) {
    await Instance.provide({
      directory,
      fn: () => Config.updateProjectPatch({
        model,
        provider: {
          "first-mission-replay": {
            name: "Mission first wake local catalog",
            npm: "@ai-sdk/openai-compatible",
            api: "http://127.0.0.1:1/v1",
            models: Object.fromEntries(["offline", "replacement"].map((id) => [
              id, {
                name: id,
                tool_call: true,
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 32_000, output: 4_096 },
              },
            ])),
          },
        },
      }),
    })
    await provideInitializedProjectExecution({ directory, fn: async () => undefined })
  }
  const app = new Hono().onError(serverErrorResponse).route("/mission", MissionRoutes())
  return async (directory: string, route: string, input: object) => {
    const response = await Instance.provide({
      directory,
      fn: () => app.request(route, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      }),
    })
    return { status: response.status, body: await response.json() }
  }
}

test("first Mission wakes join the same authored occurrence across concurrent requests and honor its closed boundary", async () => {
  await using project = await memoryProject("first-mission-wake-replay")
  await using other = await memoryProject("first-mission-wake-sibling")
  const call = await missionRoutes(project.path, other.path)
  using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
  const input = {
    requestID: "same-first-launch",
    text: "Accept this Mission once.",
    productPillar: "work",
    expertSquadIDs: ["base"],
    model,
    attachments: [{ mime: "text/plain", filename: "scope.txt", data: "U2NvcGU=" }],
  }
  const wake = (directory: string, body = input) => call(directory, "/mission/wake", body)
  const [first, parallel] = await Promise.all([wake(project.path), wake(project.path)])
  expect(first).toMatchObject({ status: 200, body: { created: true, productPillar: "work" } })
  expect(parallel).toEqual(first)
  expect(await wake(project.path)).toEqual(first)
  expect(await call(project.path, "/mission/wake", { ...input, missionID: first.body.missionID })).toEqual({
    status: 200, body: { ...first.body, created: false },
  })
  const actual = await Instance.provide({
    directory: project.path,
    fn: async () => ({
      closure: currentMissionExecutionClosure(first.body.sessionID),
      messages: (await Session.messages({ sessionID: first.body.sessionID })).filter(({ info }) => info.role === "user"),
    }),
  })
  expect(actual.closure).toMatchObject({
    state: "opened", source: "mission.wake", requestID: input.requestID, missionID: first.body.missionID,
  })
  expect(actual.messages).toMatchObject([{ parts: [
    { type: "text", text: input.text },
    { type: "file", mime: "text/plain", filename: "scope.txt", presentation: "attachment-index" },
  ] }])
  const sibling = await wake(other.path)
  expect(sibling).toMatchObject({ status: 200, body: { created: true, productPillar: "work" } })
  expect(new Set([first.body.sessionID, sibling.body.sessionID]).size).toBe(2)
  await Instance.provide({
    directory: project.path,
    fn: () => Config.updateProjectPatch({
      model: "first-mission-replay/replacement",
      provider: { "first-mission-replay": { models: { offline: null } } },
    }),
  })
  expect(await Promise.all([wake(project.path), wake(project.path), wake(other.path)])).toEqual([first, first, sibling])
  const retained = (await Session.messages({ sessionID: first.body.sessionID })).filter(({ info }) => info.role === "user")
  expect(retained).toEqual(actual.messages)
  expect(await wake(project.path, { ...input, text: "A different author input." })).toMatchObject({
    status: 409, body: { name: "MissionExecutionWakeInputConflictError" },
  })
  expect(await call(project.path, `/mission/${first.body.missionID}/abort`, {
    surface: "api", reason: "Close the exact accepted first occurrence.",
  })).toEqual({ status: 200, body: true })
  expect(await wake(project.path)).toMatchObject({
    status: 409, body: { name: "MissionExecutionWakeClosedError", data: { sessionID: first.body.sessionID, state: "closed" } },
  })
}, 60_000)

test("a delayed first wake reports its winning request's closure after another wake reopens the Mission", async () => {
  await using project = await memoryProject("mission-delayed-wake")
  const call = await missionRoutes(project.path)
  using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
  const input = { requestID: "first", text: "First input", productPillar: "work", expertSquadIDs: ["base"], model }
  const wake = () => call(project.path, "/mission/wake", input)
  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let late: ReturnType<typeof wake>
  try {
    {
      using _hold = MissionExecutionClosureTestHooks.installBeforeOperatorWakeBundleCommit(() => {
        ready.resolve()
        return release.promise
      })
      late = wake()
      await Promise.race([ready.promise, late.then(({ status }) => { throw new Error(`Wake returned early: ${status}`) })])
    }
    const first = await wake()
    expect(first.status).toBe(200)
    const { missionID, sessionID } = first.body
    expect(await call(project.path, `/mission/${missionID}/abort`, {
      surface: "api", reason: "Stop the admitted request before its delayed peer commits.",
    })).toEqual({ status: 200, body: true })
    const closed = currentMissionExecutionClosure(sessionID)!
    expect(closed.state).toBe("closed")
    expect((await call(project.path, "/mission/wake", {
      ...input, missionID, requestID: "second", text: "Next input",
    })).status).toBe(200)
    release.resolve()
    const retry = await wake()
    expect(retry).toMatchObject({
      status: 409, body: { name: "MissionExecutionWakeClosedError", data: {
        missionID, sessionID, operationID: closed.operationID, closureEventID: closed.eventID,
      } },
    })
    expect(await late).toEqual(retry)
    const messages = await Session.messages({ sessionID })
    expect(messages.filter(({ info }) => info.role === "user").map(({ parts }) => parts[0]?.type === "text" && parts[0].text))
      .toEqual([input.text, "Next input"])
  } finally {
    release.resolve()
  }
}, 60_000)
