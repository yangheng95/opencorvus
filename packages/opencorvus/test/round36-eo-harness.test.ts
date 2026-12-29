import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { ProjectDeleteTestHooks } from "@/project/delete"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Question } from "@/question"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { withTimeout } from "@/util/await-with-timeout"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { conforms, documentFor, request } from "./fixture/openapi"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
}, 60_000)

test("EO-01 project metadata reaches a live assistant before its pending question is answered", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "eo-local", modelID: "session-prompt-owner-model" }
  const callID = "call_eo_color"
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [{
      id: callID,
      name: "question",
      arguments: { questions: [{ header: "Color", question: "Which color?", options: [], custom: true }] },
    }],
  })
  try {
    await writeControlledProject(directory, model, provider.apiURL)
    const created = await request(directory, "POST", "/session", { kind: "assistant", title: "Project color" })
    expect(created).toMatchObject({ status: 200, body: { kind: "assistant" } })
    const { id: sessionID, projectID } = Session.Info.parse(created.body)
    const messageID = Identifier.ascending("message")
    const update = { name: "Blue project", icon: { color: "blue" } }
    const generation = await Instance.provide({
      directory,
      fn: async () => {
        const asked = Promise.withResolvers<Question.Request>()
        const stop = Bus.subscribe(Question.Event.Asked, ({ properties }) => {
          if (properties.sessionID === sessionID) asked.resolve(properties)
        })
        // Each request enters a serving lease independent of this observer.
        const duringTurn = (method: string, path: string, body?: unknown) =>
          withTimeout(request(directory, method, path, body), 5_000, `${method} ${path}`)
        const turn = request(directory, "POST", `/session/${sessionID}/message`, {
          messageID, agent: "chat", model, parts: [{ type: "text", text: "Ask me which color to use." }],
        })
        try {
          const earlyFinish = turn.then(result => {
            throw new Error(`Assistant finished before asking with status ${result.status}`)
          })
          const pending = await withTimeout(Promise.race([asked.promise, earlyFinish]), 60_000, "assistant question")
          expect(pending.tool).toMatchObject({ callID })
          const patch = await duringTurn("PATCH", `/project/${projectID}`, update)
          expect(patch).toMatchObject({ status: 200, body: { id: projectID, ...update } })
          expect(Instance.project).toMatchObject({ id: projectID, ...update })
          expect(await duringTurn("GET", "/project/current")).toEqual(patch)
          expect(await duringTurn("GET", "/question")).toMatchObject({
            status: 200, body: [{ id: pending.id, sessionID, tool: { callID } }],
          })
          const answers = [["blue"]]
          const reply = await duringTurn("POST", `/question/${pending.id}/reply`, { answers })
          expect(reply).toEqual({ status: 200, body: true })
          expect(await withTimeout(turn, 30_000, "assistant completion")).toMatchObject({
            status: 200, body: { info: { role: "assistant", parentID: messageID, finish: "stop" } },
          })
          const parts = (await Session.messages({ sessionID })).flatMap(message => message.parts)
          expect(parts.find(part => part.type === "tool" && part.callID === callID)).toMatchObject({
            tool: "question", state: { status: "completed", metadata: { status: "answered", answers } },
          })
          return Instance.projectGeneration
        } finally {
          stop()
          const remaining = (await Question.list()).find(item => item.sessionID === sessionID)
          if (remaining) await Question.reject(remaining.id)
        }
      },
    })
    await Instance.disposeAll()
    expect(await request(directory, "GET", "/project/current")).toMatchObject({
      status: 200, body: { id: projectID, ...update },
    })
    expect(Project.occurrence(projectID)?.generation).toBe(generation)
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test("EO-01 rename and pin changes update only the matching live project and preserve pin retry timestamps", async () => {
  await using project = await memoryDirectory()
  await using other = await memoryDirectory()
  const sibling = await Project.fromDirectory(other.path)
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      const name = "Current project"
      const renamed = await request(project.path, "PATCH", "/project/current", { name })
      expect(renamed).toMatchObject({ status: 200, body: { id: Instance.project.id, name } })
      expect(Instance.project.name).toBe(name)
      const { id: projectID, time } = Instance.project
      const pinned = await Project.setPinned({ projectID, pinned: true })
      expect(typeof pinned.time.pinned).toBe("number")
      expect(pinned.time.updated).toBe(time.updated)
      expect(Instance.project).toBe(pinned)
      expect(await Project.setPinned({ projectID, pinned: true })).toEqual(pinned)
      const unpinned = await Project.setPinned({ projectID, pinned: false })
      expect(unpinned.time).toEqual(time)
      const otherPin = await Project.setPinned({ projectID: sibling.project.id, pinned: true })
      expect(otherPin).toMatchObject({ id: sibling.project.id, time: { pinned: expect.any(Number) } })
      expect(Instance.project).toBe(unpinned)
    },
  })
}, 30_000)

test("EO-02 both project delete routes publish the live conflict, commit and retired replay contracts", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const document = await documentFor(directory)
  const opened = await request(directory, "GET", "/project/current")
  expect(opened.status).toBe(200)
  const { id: projectID, worktree } = Project.Info.parse(opened.body)
  const routes = [
    { path: `/project/${projectID}`, operation: "project.delete" },
    { path: "/project/current", operation: "project.current.delete" },
  ]
  const remove = (path: string) => request(directory, "DELETE", path, { surface: "api", reason: "Retire project" })
  const entered = Promise.withResolvers<string>()
  const release = Promise.withResolvers<void>()
  using hook = ProjectDeleteTestHooks.replaceBeforeDatabaseCommit(async input => {
    if (input.projectID !== projectID) return
    entered.resolve(input.projectID)
    await release.promise
  })
  const first = remove(routes[0].path)
  let committed: Awaited<typeof first>
  try {
    const held = await withTimeout(Promise.race([entered.promise, first]), 30_000, "delete before commit")
    expect(held).toBe(projectID)
    await expect(Project.setPinned({ projectID, pinned: true })).rejects.toMatchObject({
      name: "ProjectDurableAdmissionClosedError", data: { projectID },
    })
    for (const route of routes) {
      const conflict = await withTimeout(remove(route.path), 5_000, route.operation)
      expect(conflict).toEqual({
        status: 409,
        body: {
          name: "ProjectDurableAdmissionClosedError",
          data: { projectID, message: `Project ${projectID} registry admission is already closed` },
        },
      })
      conforms(document, route.operation, conflict)
    }
  } finally {
    release.resolve()
    committed = await withTimeout(first, 30_000, "delete commit")
  }
  expect(committed).toEqual({
    status: 200,
    body: { ok: true, status: "committed", projectID, directory: worktree, deletedTaskCount: 0, residue: [] },
  })
  conforms(document, routes[0].operation, committed)
  for (const route of routes) {
    const replay = await remove(route.path)
    expect(replay).toMatchObject({ status: 404, body: { name: "NotFoundError" } })
    conforms(document, route.operation, replay)
  }
}, 120_000)
