import { afterEach, beforeAll, expect, test } from "bun:test"
import { eq, sql } from "drizzle-orm"
import { Bus } from "@/bus"
import { settledTaskStopProjection } from "@/engine/cancellation-projection"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { timelineOrderKey } from "@/timeline/order"
import { missingSuccessModels } from "../script/check/routes"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { conforms, operation, request } from "./fixture/openapi"

let document: Awaited<ReturnType<typeof Server.openapi>>
beforeAll(async () => {
  document = await Server.openapi()
})
afterEach(resetMemoryDatabase)

test("the inventory checker reports empty successful responses and untyped JSON media", () => {
  const paths = {
    "/missing": { get: { responses: { 200: { description: "Accepted" } } } },
    "/unknown": { post: { responses: { 200: { content: { "application/json": { schema: {} } } } } } },
  }
  expect(missingSuccessModels({ paths })).toEqual(["GET /missing", "POST /unknown (application/json)"])
})

test("project preparation rejects missing directories, malformed init-git and non-Git directories with documented errors", async () => {
  await using directory = await memoryDirectory()
  const body = JSON.stringify({ productPillar: "work", request: "Prepare a project", promptProfile: "base" })
  for (const [query, status, name] of [
    ["", 400, "DirectoryRequiredError"],
    ["?init-git=maybe", 400, "InvalidInitGitParameterError"],
    ["?init-git=false", 412, "WorktreeNotGitError"],
  ] as const) {
    const response = await Server.App().request("/task" + query, {
      method: "POST",
      headers: { "content-type": "application/json", ...(query ? { "x-opencorvus-directory": directory.path } : {}) },
      body,
    })
    const actual = { status: response.status, body: await response.json() }
    expect(actual).toMatchObject({ status, body: { name } })
    conforms(document, "task.create", actual)
  }
})

test("task activity and replay queries return field-specific HTTP 400 errors before opening a stream", async () => {
  await using project = await memoryDirectory()
  const id = Identifier.ascending("task")
  for (const [api, url, field] of [
    ["task.list", "/tasks?status=runnning", "status"],
    ["task.global.list", "/global/tasks?status=completed", "status"],
    ["task.global.list", "/global/tasks?cursor=12", "cursorTaskID"],
    ["session.list", "/session?start=1.5", "start"],
    ["session.listGlobal", "/session/global?cursorUpdated=0", "cursorSessionID"],
    ["coding.chat.sessions.list", "/coding/chat/sessions?cursorUpdated=3e2&cursorSessionID=ses_one", "cursorUpdated"],
    ["mailbox.list", "/mailbox?cursorCreatedAt=5", "cursorID"],
    ["workLedger.list", "/work-ledger?cursorUpdated=0&cursorPinned=false", "cursorRowKey"],
    ["session.conversation.history", "/session/ses_one/conversation/history?before=3.5", "before"],
    ["task.conversation.history", `/task/${id}/conversation/history?before=3.5`, "before"],
    ["task.events", `/task/${id}/events?after=12x`, "after"],
    ["task.events", `/task/${id}/events?after_live=-1`, "after_live"],
    ["task.events", `/task/${id}/events?after_live=0&after_live_epoch=1.5`, "after_live_epoch"],
    ["task.events", `/task/${id}/events?after=`, "after"],
    ["task.events", `/task/${id}/events?after=9007199254740992`, "after"],
    ["task.conversation.session", `/task/${id}/conversation/session/ses_one?after_live_sequence=3`, "after_live_epoch"],
    ["task.conversation.events", `/task/${id}/conversation/events?since=-1`, "since"],
  ] as const) {
    const actual = await request(project.path, "GET", url)
    expect(actual).toMatchObject({ status: 400, body: { success: false, error: [{ path: [field] }] } })
    conforms(document, api, actual)
  }
  const audit = await request(project.path, "GET", "/global/rsi/events?after=0x10")
  expect(audit).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } })
  conforms(document, "global.rsi.events", audit)
  for (const status of ["running", "inactive"]) {
    const actual = await request(project.path, "GET", "/tasks?status=" + status)
    expect(actual).toMatchObject({ status: 200, body: { tasks: [], summary: { total_tasks: 0 } } })
    conforms(document, "task.list", actual)
  }
})

test("session.update commits title and archive with one final projection and rolls both back on archive failure", async () => {
  await using project = await memoryDirectory()
  const session = await Instance.provide({
    directory: project.path,
    fn: () => Session.create({ kind: "assistant", title: "Original" }),
  })
  const url = `/session/${session.id}`
  const updates: unknown[] = []
  const unsubscribe = await Instance.provide({
    directory: project.path,
    fn: async () => Bus.subscribe(Session.Event.Updated, (event) => {
      if (event.properties.info.id === session.id) updates.push(event.properties)
    }),
  })
  const archived = Date.now()
  try {
    const actual = await request(project.path, "PATCH", url, { title: "Published", time: { archived } })
    expect(actual).toMatchObject({ status: 200, body: { id: session.id, title: "Published", time: { archived } } })
    conforms(document, "session.update", actual)
    await Database.awaitEffectIdle(5_000)
    expect(updates).toEqual([{ info: actual.body, titleChanged: true, archiveUpdated: true }])
  } finally {
    unsubscribe()
  }

  Database.use((db) => db.run(sql.raw(`
    CREATE TEMP TRIGGER fail_session_archive BEFORE UPDATE OF time_archived ON session
    WHEN OLD.time_archived IS NOT NULL AND NEW.time_archived IS NULL
    BEGIN SELECT RAISE(ABORT, 'injected archive failure'); END
  `)))
  try {
    const rejected = await request(project.path, "PATCH", url, { title: "Rolled back", time: { archived: null } })
    expect(rejected).toMatchObject({ status: 500, body: { name: "UnknownError" } })
    expect(Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, session.id)).get()))
      .toMatchObject({ title: "Published", time_archived: archived })
  } finally {
    Database.use((db) => db.run(sql.raw("DROP TRIGGER fail_session_archive")))
  }
})

async function insertTask(directory: string, historical = false) {
  return Instance.provide({
    directory,
    fn: async () => {
      const id = Identifier.ascending("task")
      const root = await Session.create({ kind: "root", title: "Task root" })
      Database.immediateTransaction((db) => {
        if (historical) db.insert(ProjectTable).values({ id: "global", worktree: "global", sandboxes: [] }).run()
        db.insert(EngineTaskTable).values({
          id,
          project_id: historical ? "global" : Instance.project.id,
          session_id: historical ? null : root.id,
          product_pillar: "work",
          title: "Task",
          request: "Test task commands",
          time_created: Date.now(),
        }).run()
      })
      return id
    },
  })
}

test("task history accepts a canonical message cursor and checks its timestamp", async () => {
  await using project = await memoryDirectory()
  const taskID = await insertTask(project.path)
  const id = Identifier.ascending("message")
  const time = Date.now()
  const query = new URLSearchParams({
    before: String(time),
    before_order_key: timelineOrderKey({ domain: "message", time, id }),
    before_id: id,
    limit: "3",
  })
  const page = () => request(project.path, "GET", `/task/${taskID}/conversation/history?${query}`)
  const actual = await page()
  expect(actual).toMatchObject({ status: 200, body: { history: { limit: 3, hasMore: false }, transcript: [] } })
  conforms(document, "task.conversation.history", actual)
  query.set("before", String(time + 1))
  const mismatch = await page()
  expect(mismatch).toMatchObject({ status: 400, body: { error: [{ path: ["before"] }] } })
  conforms(document, "task.conversation.history", mismatch)
})

test("concurrent task cancellation and recovery converge on the same durable stop request", async () => {
  await using project = await memoryDirectory()
  const taskID = await insertTask(project.path)
  const origin = {
    actor: "user", source: "task.cancel", surface: "api", requestID: "wave25-stop", reason: "Stop task",
  } as const
  await Instance.provide({
    directory: project.path,
    fn: async () => {
        const accepted = await EngineService.requestTaskCancellation(taskID, { origin })
        const [stopped, recovered] = await Promise.all([
          EngineService.cancelTask(taskID, { origin }),
          EngineService.reconcilePendingTaskCancellation(taskID),
        ])
        expect([stopped, recovered]).toEqual([true, true])
        expect(settledTaskStopProjection(taskID)).toMatchObject({ ...origin, status: "stopped", requestEventID: accepted.requestEventID })
    },
  })
})

test("task metadata, archive and delete return the documented literal true", async () => {
  await using project = await memoryDirectory()
  const id = await insertTask(project.path)
  const origin = { surface: "api", reason: "Archive test task" }
  for (const [api, method, suffix, body] of [
    ["task.updateTitle", "PATCH", "/title", { title: "New title" }],
    ["task.updateBudget", "PATCH", "/budget", { budget: null }],
    ["task.setArchived", "PATCH", "/archive", { archived: true, ...origin }],
    ["task.delete", "DELETE", "", origin],
  ] as const) {
    const actual = await request(project.path, method, `/task/${id}${suffix}`, body)
    expect({ api, ...actual }).toEqual({ api, status: 200, body: true })
    conforms(document, api, actual)
    expect(operation(document, api).value.responses?.[200]).toMatchObject({
      content: { "application/json": { schema: { const: true, type: "boolean" } } },
    })
  }
})

test("historical global task reads agree across the service, project, transcript and stream endpoints", async () => {
  await using project = await memoryDirectory()
  const id = await insertTask(project.path, true)
  const error = { name: "TaskGlobalProjectBindingError", data: { taskID: id, projectID: "global" } }
  await expect(EngineService.getTask(id)).rejects.toMatchObject(error)
  for (const [api, suffix] of [
    ["task.get", ""], ["task.events", "/events"], ["task.transcript", "/transcript"],
    ["task.conversation", "/conversation"], ["task.conversation.history", "/conversation/history"],
    ["task.conversation.board", "/conversation/board"],
  ] as const) {
    const actual = await request(project.path, "GET", `/task/${id}${suffix}`)
    expect({ api, ...actual }).toMatchObject({ api, status: 409, body: error })
    conforms(document, api, actual)
  }
})

test("computer.health returns the native driver's structured read-only health report", async () => {
  await using project = await memoryDirectory()
  const actual = await request(project.path, "GET", "/computer/health")
  conforms(document, "computer.health", actual)
  expect(actual).toMatchObject({
    status: 200,
    body: {
      platform: process.platform,
      driver_version: expect.any(String),
      checks: expect.arrayContaining([expect.objectContaining({ name: "binary_version", status: expect.any(String) })]),
    },
  })
})

test("attachment.get sends the published bytes, headers and the documented JSON and text errors", async () => {
  await using project = await memoryDirectory()
  const bytes = Buffer.from([0, 255, 127, 3])
  const file = await Instance.provide({
    directory: project.path,
    fn: () => AttachmentStore.write(Instance.project.id, bytes, "application/octet-stream", "data.bin"),
  })
  const response = await Server.App().request(file.url)
  expect(response.status).toBe(200)
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
  const declared = operation(document, "attachment.get").value.responses
  expect(declared?.[200]).toMatchObject({
    content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
    headers: { "Content-Length": { schema: { type: "integer" } }, "Content-Disposition": { schema: { type: "string" } } },
  })
  expect(Object.fromEntries(response.headers)).toMatchObject({
    "content-type": "application/octet-stream",
    "content-length": String(bytes.length),
    "content-disposition": "attachment; filename*=UTF-8''data.bin",
    "x-content-type-options": "nosniff",
  })
  const invalid = await request(project.path, "GET", file.url + "?download=foo&variant=image-display")
  expect(invalid.status).toBe(400)
  conforms(document, "attachment.get", invalid)
  const missing = await Server.App().request(file.url + "?variant=missing")
  expect([missing.status, await missing.text()]).toEqual([404, "Not found"])
  expect(declared?.[404]).toMatchObject({ content: { "text/plain": { schema: { const: "Not found" } } } })
})
