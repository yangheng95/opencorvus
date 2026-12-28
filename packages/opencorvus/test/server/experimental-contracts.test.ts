import { afterEach, expect, test } from "bun:test"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { resourceIdentity } from "@/mcp/catalog-bindings"
import { TaskPlan } from "@/memory/task-plan"
import { TaskPlanTable } from "@/memory/task-plan.sql"
import { Instance } from "@/project/instance"
import { EventJobView } from "@/scheduler/event-contracts"
import { EventService } from "@/scheduler/event-service"
import { EventJobTable } from "@/scheduler/event.sql"
import { recoverScheduledToolPart } from "@/scheduler/tool-recovery"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database, eq } from "@/storage/db"
import { executeScheduleToolInput } from "@/tool/schedule"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { conforms, documentFor, operation, request } from "../fixture/openapi"
import { persistedScheduleRequest } from "../fixture/schedule-request"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

const events = "/experimental/event-schedule"
const eventInput = { name: "Review", eventType: "audit.report", prompt: "Review the report" }

function revisions(id: string) {
  return Database.use((db) =>
    db.select().from(EventJobTable).where(eq(EventJobTable.definition_id, id)).orderBy(EventJobTable.revision).all(),
  )
}

async function closeProjectStorage() {
  await Instance.disposeAll()
  await Database.awaitEffectIdle(10_000)
  Database.close()
}

function expectRequiredFields(document: Awaited<ReturnType<typeof documentFor>>, name: string, example: object) {
  const schema = document.components?.schemas?.[name]
  if (!schema || !("required" in schema)) throw new Error(`Missing required fields for ${name}`)
  expect(schema.required?.toSorted()).toEqual(Object.keys(example).sort())
}

test("event creation, listing and idempotent pause/resume share the persisted target and published view", async () => {
  await using project = await memoryProject("event lifecycle")
  const directory = project.path
  const target = await Instance.provide({ directory, fn: () => Session.create({ kind: "assistant" }) })
  const document = await documentFor(directory)
  const body = {
    ...eventInput,
    sessionId: target.id,
    enabled: false,
    match: { "properties.ready": true, "properties.count": 2, "properties.team": "backend" },
    cooldownMs: 2300,
  }
  const created = await request(directory, "POST", events, {
    ...body, name: " Review ", eventType: " audit.report ", sessionId: ` ${target.id} `,
  })
  const expected = {
    id: expect.any(String), ...body, oneShot: false, lastRun: null, lastEvent: null, failureCount: 0, lastError: null,
  }
  expect(created).toEqual({ status: 200, body: expected })
  conforms(document, "experimental.eventschedule.create", created)
  expectRequiredFields(document, "EventJobView", expected)
  const job = EventJobView.parse(created.body)
  const initial = revisions(job.id)
  expect(initial).toMatchObject([{ id: job.id, revision: 1, enabled: false, session_id: target.id }])
  await closeProjectStorage()
  const listed = await request(directory, "GET", events)
  expect(listed).toEqual({ status: 200, body: [job] })
  conforms(document, "experimental.eventschedule.list", listed)
  for (const enabled of [false, true, true, false, false, true]) {
    const updated = await request(directory, "PATCH", `${events}/${job.id}`, { enabled })
    expect(updated).toEqual({ status: 200, body: { ...job, enabled } })
    conforms(document, "experimental.eventschedule.update", updated)
  }
  const history = revisions(job.id)
  expect(history.map((row) => [row.revision, row.enabled])).toEqual([[1, false], [2, true], [3, false], [4, true]])
  expect(new Set(history.map((row) => row.id)).size).toBe(4)
  for (const row of history) {
    expect(row).toEqual({
      ...initial[0], id: row.id, revision: row.revision, enabled: row.enabled, time_created: expect.any(Number),
    })
  }
  expect(await request(directory, "GET", events)).toEqual({ status: 200, body: [{ ...job, enabled: true }] })
  await Instance.provide({ directory, fn: async () => {
    using wake = EventService.TestHooks.installWakeExecutor(async ({ fire }) => ({
      sessionID: fire.target_session_id, messageID: EventService.TestHooks.messageID(fire.id),
    }))
    await EventService.TestHooks.acceptEnvelope({
      occurrenceID: "report:resumed", type: job.eventType, properties: { ready: true, count: 2, team: "backend" },
    })
    await EventService.TestHooks.waitForIdle()
    expect(EventService.TestHooks.fires(Instance.project.id)).toMatchObject([{
      event_job_revision_id: history[3].id, target_session_id: target.id, status: "succeeded",
    }])
  } })
})

test("event routes publish strict request errors and scope missing, foreign and deleted definitions to 404", async () => {
  await using project = await memoryProject("event owner")
  await using other = await memoryProject("other event owner")
  for (const directory of [project.path, other.path]) {
    expect((await request(directory, "GET", "/project/current")).status).toBe(200)
  }
  const document = await documentFor(project.path)
  const invalid = await request(project.path, "POST", events, { ...eventInput, name: " " })
  expect(invalid).toMatchObject({ status: 400, body: { name: "EventJobValidationError", data: { path: "name" } } })
  conforms(document, "experimental.eventschedule.create", invalid)
  const created = await request(project.path, "POST", events, eventInput)
  expect(created).toMatchObject({ status: 200, body: { enabled: true, sessionId: null } })
  const { id } = EventJobView.parse(created.body)
  for (const body of [{ enabled: true, prompt: "edit" }, { enabled: "true" }, {}]) {
    const rejected = await request(project.path, "PATCH", `${events}/${id}`, body)
    expect(rejected).toMatchObject({ status: 400, body: { success: false, data: { message: "Request validation failed" } } })
    conforms(document, "experimental.eventschedule.update", rejected)
  }
  async function expectMissing(directory: string, jobID: string) {
    const result = await request(directory, "PATCH", `${events}/${jobID}`, { enabled: false })
    expect(result).toEqual({
      status: 404, body: { name: "NotFoundError", data: { message: `Event task not found: ${jobID}` } },
    })
    conforms(document, "experimental.eventschedule.update", result)
  }
  await expectMissing(project.path, Identifier.ascending("event_job"))
  await expectMissing(other.path, id)
  expect(await request(project.path, "GET", events)).toEqual({ status: 200, body: [created.body] })
  expect(await request(project.path, "DELETE", `${events}/${id}`)).toEqual({ status: 200, body: { ok: true } })
  await expectMissing(project.path, id)
})

test("pausing keeps an accepted one-shot fire on its exact revision and completion survives a restart", async () => {
  await using project = await memoryProject("accepted event")
  const directory = project.path
  const projectID = await Instance.provide({ directory, fn: async () => Instance.project.id })
  const document = await documentFor(directory)
  const created = await request(directory, "POST", events, { ...eventInput, oneShot: true })
  const job = EventJobView.parse(created.body)
  const route = `${events}/${job.id}`
  const event = { type: job.eventType, properties: {}, occurrenceID: "report:accepted" }
  const fire = await Instance.provide({ directory, fn: async () => {
    using wake = EventService.TestHooks.installWakeExecutor(async ({ fire }) => ({
      sessionID: fire.target_session_id, messageID: EventService.TestHooks.messageID(fire.id),
    }))
    using pause = EventService.TestHooks.installFireAcceptedHook(async () => {
      expect(await request(directory, "PATCH", route, { enabled: false })).toEqual({
        status: 200, body: { ...job, enabled: false, lastEvent: event.occurrenceID },
      })
    })
    await EventService.TestHooks.acceptEnvelope(event)
    await EventService.TestHooks.waitForIdle()
    await EventService.TestHooks.acceptEnvelope({ ...event, occurrenceID: "report:after-pause" })
    await EventService.TestHooks.waitForIdle()
    const fires = EventService.TestHooks.fires(projectID)
    expect(fires).toMatchObject([{
      event_job_revision_id: job.id, event_occurrence_id: event.occurrenceID, status: "succeeded",
      creates_session: true, created_session_id: expect.any(String), time_completed: expect.any(Number),
    }])
    return fires[0]!
  } })
  await closeProjectStorage()
  const completed = { ...job, sessionId: null, enabled: false, lastEvent: event.occurrenceID, lastRun: fire.time_completed }
  const listed = await request(directory, "GET", events)
  expect(listed).toEqual({ status: 200, body: [completed] })
  conforms(document, "experimental.eventschedule.list", listed)
  expect(await request(directory, "PATCH", route, { enabled: false })).toEqual({ status: 200, body: completed })
  const rejected = await request(directory, "PATCH", route, { enabled: true })
  expect(rejected).toEqual({
    status: 400,
    body: {
      name: "EventJobValidationError",
      data: { path: "enabled", message: "A completed one-shot event task cannot be resumed" },
    },
  })
  conforms(document, "experimental.eventschedule.update", rejected)
  expect(revisions(job.id).map((row) => row.enabled)).toEqual([true, false])
})

test("tool creation replay and recovery return the original receipt after HTTP revisions", async () => {
  await using project = await memoryProject("event tool")
  await Instance.provide({ directory: project.path, fn: async () => {
    const owner = await Session.create({ kind: "root" })
    const { part, input } = await persistedScheduleRequest(owner.id, { action: "create_event", ...eventInput })
    const execute = () => executeScheduleToolInput(input, {
      sessionID: owner.id, projectID: Instance.project.id,
      occurrence: { sessionID: owner.id, messageID: part.messageID, toolPartID: part.id, toolCallID: part.callID, toolName: "schedule" },
    })
    const receipt = await execute()
    const [job] = EventService.list(Instance.project.id)
    expect(JSON.parse(receipt.output)).toEqual({
      jobId: job.id, name: eventInput.name, eventType: eventInput.eventType,
      sessionId: null, oneShot: false, cooldownMs: 0, match: {},
    })
    for (const enabled of [false, true]) {
      expect(await request(project.path, "PATCH", `${events}/${job.id}`, { enabled })).toEqual({
        status: 200, body: { ...job, enabled },
      })
      expect(await execute()).toEqual(receipt)
      expect(await recoverScheduledToolPart(part)).toEqual(receipt)
    }
    expect(revisions(job.id).map((row) => [row.revision, row.tool_part_id, row.tool_input_digest])).toEqual([
      [1, part.id, expect.any(String)], [2, null, null], [3, null, null],
    ])
  } })
})

test("exact resource-name queries retain both connected servers' identities for the same URI", async () => {
  await using project = await memoryProject("resource filter")
  const directory = project.path
  const document = await documentFor(directory)
  const peers = new Set<McpServer>()
  const transport = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const client = new URL(req.url).pathname.slice(1)
      const server = new McpServer({ name: client, version: "1.0.0" })
      peers.add(server)
      for (const name of ["report", "report-summary"]) {
        const uri = `reports://shared/${name}`
        server.registerResource(name, uri, {}, async () => ({ contents: [{ uri, text: client }] }))
      }
      const connection = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined, enableJsonResponse: true,
      })
      await server.connect(connection)
      return connection.handleRequest(req)
    },
  })
  try {
    const clients = ["east", "west"]
    const mcp = Object.fromEntries(clients.map((client) => [client, {
      type: "remote", url: new URL(client, transport.url).href, transport: "streamable-http", oauth: false,
    } as const]))
    await Instance.provide({ directory, fn: () => Config.updateProjectPatch({ mcp }) })
    const inventory = (name: string) => {
      const uri = `reports://shared/${name}`
      return Object.fromEntries(clients.map((client) => [resourceIdentity(client, uri), { name, client, uri }]))
    }
    const operationId = "experimental.resource.list"
    expect(operation(document, operationId).value.parameters).toContainEqual(
      expect.objectContaining({ in: "query", name: "name", schema: expect.objectContaining({ minLength: 1 }) }),
    )
    const reports = inventory("report")
    for (const [query, body] of [
      ["", { ...reports, ...inventory("report-summary") }],
      ["?name=report", reports],
      ["?name=%20report%20", reports],
      ["?name=Report", {}],
      ["?name=unmatched", {}],
    ] as const) {
      const result = await request(directory, "GET", `/experimental/resource${query}`)
      expect(result).toEqual({ status: 200, body })
      conforms(document, operationId, result)
    }
    for (const blank of ["", "%20%09"]) {
      const rejected = await request(directory, "GET", `/experimental/resource?name=${blank}`)
      expect(rejected).toMatchObject({
        status: 400, body: { success: false, error: [{ code: "too_small", path: ["name"] }] },
      })
      conforms(document, operationId, rejected)
    }
  } finally {
    await Promise.all([...peers].map((peer) => peer.close()))
    await transport.stop(true)
  }
})

test("historical plans publish all ten fields, preserve tree rendering and stay session-scoped", async () => {
  await using project = await memoryProject("historical task plans")
  const directory = project.path
  const { session, other } = await Instance.provide({ directory, fn: async () => ({
    session: await Session.create({ kind: "assistant" }),
    other: await Session.create({ kind: "assistant" }),
  }) })
  const root = {
    id: "plan", sessionID: session.id, parentID: null, goal: "Review", status: "in_progress",
    priority: 2, notes: null, progressPct: 50, timeCreated: 1000, timeUpdated: 1100,
  } satisfies TaskPlan.Task
  const child = {
    ...root, id: "check", parentID: root.id, goal: "Check", status: "blocked", notes: "Awaiting data",
    priority: 1, progressPct: 0, timeCreated: 1101, timeUpdated: 1200,
  } satisfies TaskPlan.Task
  const separate = {
    ...root, id: "other", sessionID: other.id, goal: "Archive", status: "completed", progressPct: 100,
  } satisfies TaskPlan.Task
  Database.immediateTransaction((db) => {
    db.insert(TaskPlanTable).values([root, child, separate].map((task) => ({
      id: task.id, session_id: task.sessionID, parent_id: task.parentID, goal: task.goal, status: task.status,
      priority: task.priority, notes: task.notes, progress_pct: task.progressPct,
      time_created: task.timeCreated, time_updated: task.timeUpdated,
    }))).run()
  })
  const document = await documentFor(directory)
  expectRequiredFields(document, "TaskPlanTask", root)
  expect(document.components?.schemas?.TaskPlanTask).toMatchObject({
    properties: { status: { enum: ["pending", "in_progress", "completed", "blocked", "cancelled"] } },
  })
  const list = async (sessionId: string) => {
    const result = await request(directory, "GET", `/experimental/task-plan?sessionId=${sessionId}`)
    expect(result.status).toBe(200)
    conforms(document, "experimental.taskplan.list", result)
    return result.body
  }
  const tasks = await list(session.id)
  expect(tasks).toHaveLength(2)
  expect(tasks).toEqual(expect.arrayContaining([root, child]))
  expect(await list(other.id)).toEqual([separate])
  expect(TaskPlan.toMarkdown(session.id)).toBe(
    "<task-plan>\n[~] Review [plan] (50%)\n  [!] Check [check] — Awaiting data\n</task-plan>",
  )
})
