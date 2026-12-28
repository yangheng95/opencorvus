import { afterEach, expect, test } from "bun:test"
import { Instance } from "../../src/project/instance"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

type Experience = "chat" | "work"

function request(directory: string, path: string, method: string, body?: unknown) {
  return Server.App().request(path, {
    method,
    headers: { "x-opencorvus-directory": directory, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function accepted(directory: string, experience: Experience, requestID: string, title?: string): Promise<Session.Info> {
  const response = await request(directory, `/coding/${experience}/session`, "POST", { requestID, title })
  expect(response.status).toBe(201)
  return ((await response.json()) as { session: Session.Info }).session
}

for (const experience of ["chat", "work"] as const) {
  test(`${experience} binds a normalized initial title across parallel creation and later renames`, async () => {
    await using project = await memoryProject()
    const path = `/coding/${experience}/session`
    const requestID = "initial-title"
    const create = (title: string) => accepted(project.path, experience, requestID, title)
    const [first, parallel] = await Promise.all([create("  Original  "), create("Original")])
    expect(first).toMatchObject({ title: "Original", metadata: { projectConversationCreation: { title: "Original" } } })
    expect(parallel).toEqual(first)
    const rename = await request(project.path, `${path}/${first.id}`, "PATCH", { title: "Renamed" })
    expect(rename.status).toBe(200)
    expect(await create("Original")).toMatchObject({ id: first.id, title: "Renamed" })
    for (const title of ["Renamed", "Different", undefined]) {
      const conflict = await request(project.path, path, "POST", { requestID, title })
      expect(conflict.status).toBe(409)
      expect(await conflict.json()).toMatchObject({
        name: "ProjectConversationCreationConflictError", data: { sessionID: first.id, reason: "identity" },
      })
    }
  }, 60_000)

  test(`${experience} keeps omitted v1 titles distinct from explicit defaults and validates new titles`, async () => {
    await using project = await memoryProject()
    const requestID = "omitted"
    const first = await accepted(project.path, experience, requestID)
    expect(first.metadata?.projectConversationCreation).toEqual({ version: 1, requestID, model: null, variant: null })
    expect(await accepted(project.path, experience, requestID)).toEqual(first)
    const post = (title: string) => request(project.path, `/coding/${experience}/session`, "POST", { requestID, title })
    expect((await post(first.title)).status).toBe(409)
    for (const title of ["  ", "a".repeat(201)]) expect((await post(title)).status).toBe(400)
  }, 60_000)
}

test("parallel project Chat creation converges to the one accepted session in the canonical list", async () => {
  await using project = await memoryProject()
  const [first, replay] = await Promise.all([
    accepted(project.path, "chat", "parallel-chat"),
    accepted(project.path, "chat", "parallel-chat"),
  ])
  expect(replay).toEqual(first)
  const response = await request(project.path, "/coding/chat/sessions", "GET")
  expect(response.status).toBe(200)
  expect(((await response.json()) as { sessions: Session.Info[] }).sessions.map((item) => item.id)).toEqual([first.id])
}, 60_000)

test("project and experience scope the same request string to independent conversation identities", async () => {
  await using a = await memoryProject()
  await using b = await memoryProject()
  const [chat, work, other] = await Promise.all([
    accepted(a.path, "chat", "same-intent"),
    accepted(a.path, "work", "same-intent"),
    accepted(b.path, "chat", "same-intent"),
  ])
  expect(new Set([chat.id, work.id, other.id]).size).toBe(3)
  expect(work.projectID).toBe(chat.projectID)
  expect([chat.directory, work.directory, other.directory]).toEqual([a.path, a.path, b.path])
  expect((await accepted(a.path, "work", "same-intent")).id).toBe(work.id)
  expect((await accepted(b.path, "chat", "same-intent")).id).toBe(other.id)
}, 60_000)

test("changing the explicit model on an accepted creation returns the stable identity conflict", async () => {
  await using project = await memoryProject()
  const first = await accepted(project.path, "work", "bound-model")
  const response = await request(project.path, "/coding/work/session", "POST", {
    requestID: "bound-model",
    model: "isolated-catalog/missing-model",
  })
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({
    name: "ProjectConversationCreationConflictError",
    data: { sessionID: first.id, reason: "identity" },
  })
}, 60_000)
