import { afterEach, beforeAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Config } from "@/config/config"
import { EngineTaskTable } from "@/engine/engine.sql"
import { recordMailboxMessage } from "@/engine/mailbox"
import { Identifier } from "@/id/id"
import { panelLeafActionSchemaForAgent } from "@/panel/capability"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { create, remove, update } from "@/scheduler/automation/commands"
import { list } from "@/scheduler/automation/views"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionEventTable } from "@/session/session.sql"
import { SkillMount } from "@/skill/mounts"
import { Database, eq } from "@/storage/db"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { conforms, operation, request } from "./fixture/openapi"

let doc: Awaited<ReturnType<typeof Server.openapi>>
beforeAll(async () => {
  const response = await Server.App().request("/doc")
  expect(response.status).toBe(200)
  doc = await response.json()
}, 90_000)

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
}, 60_000)

function jsonBody(id: string) {
  const body = operation(doc, id).value.requestBody
  if (!body || !("content" in body)) throw new Error(`Missing request body for ${id}`)
  return { required: body.required, schema: body.content["application/json"]!.schema }
}

async function withHeaders(directory: string, route: string, headers: Record<string, string>, body?: object) {
  const response = await Server.App().request(route, {
    method: body ? "POST" : "GET",
    headers: { "x-opencorvus-directory": directory, "content-type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: response.status, body: await response.json() }
}

function action(directory: string, body: object, headers: Record<string, string> = {}) {
  return withHeaders(directory, "/gateway/control/action", headers, body)
}

function sessionID(result: Awaited<ReturnType<typeof action>>): string {
  expect(result).toMatchObject({ status: 200 })
  expect(typeof result.body.output).toBe("string")
  return Identifier.schema("session").parse(JSON.parse(result.body.output).session_id)
}

async function register(directory: string) {
  return Instance.provide({
    directory,
    fn: async () => {
      await Instance.ensureRegistered()
      return Instance.project.id
    },
  })
}

const providerID = "ek-catalog"
const provider = {
  name: "EK catalog",
  npm: "@ai-sdk/openai-compatible",
  options: { baseURL: "http://127.0.0.1:18633/v1" },
  models: { shared: { name: "Shared", reasoning: true, variants: { echo: { temperature: 0.2 } } } },
}
const model = { providerID, modelID: "shared" }
const schedule = {
  name: "EK future schedule",
  recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
  prompt: "Check the release",
  model,
}
const globalRoute = `/global/providers/${providerID}`

async function blocked(directory: string, scope: "global" | "project", ids: string[]) {
  const route = scope === "global" ? globalRoute : `/provider/${providerID}`
  const result = await request(directory, "DELETE", route)
  expect(result).toMatchObject({
    status: 409,
    body: { name: "ProviderInUseByAutomationError", data: { providerID, scope, automationIDs: ids.sort() } },
  })
  conforms(doc, scope === "global" ? "global.providers.remove" : "provider.remove", result)
}

test("EK-01 global removal checks exact global, session and multi-project model bindings", async () => {
  await using a = await memoryDirectory()
  await using b = await memoryDirectory()
  await Config.updateGlobalPatch({ provider: { [providerID]: provider } })
  try {
    const first = await register(a.path)
    const second = await register(b.path)
    const session = await Instance.provide({
      directory: a.path,
      fn: () => Session.create({ kind: "assistant", title: "Bound session" }),
    })
    const global = await create({ ...schedule, target: { scope: "global" } })
    const project = await create({ ...schedule, target: { scope: "project", projectIds: [first] } })
    const bound = await create({ ...schedule, target: { scope: "session", sessionId: session.id } })
    const both = await create({ ...schedule, target: { scope: "project", projectIds: [second, first] } })
    await blocked(a.path, "global", [global.id, project.id, bound.id, both.id])
    expect(list().map(({ id, status, model }) => ({ id, status, model }))).toEqual(expect.arrayContaining(
      [global, project, bound, both].map(({ id }) => ({ id, status: "active", model })),
    ))
    expect(await Provider.getModelGlobal(providerID, "shared", await Config.getGlobal())).toMatchObject({
      providerID, id: "shared",
    })

    remove(global.id, global.revisionId)
    await Instance.provide({ directory: b.path, fn: () => Config.updateProjectPatch({ provider: { [providerID]: provider } }) })
    await blocked(b.path, "global", [project.id, bound.id, both.id])
    await Instance.provide({ directory: a.path, fn: () => Config.updateProjectPatch({ provider: { [providerID]: provider } }) })
    const result = await request(a.path, "DELETE", globalRoute)
    expect(result).toMatchObject({ status: 200, body: { providerID, scope: "global", status: "committed" } })
    conforms(doc, "global.providers.remove", result)
    for (const directory of [a.path, b.path]) {
      const resolved = await Instance.provide({ directory, fn: () => Provider.getModel(providerID, "shared") })
      expect(resolved).toMatchObject({ providerID, id: "shared" })
    }
  } finally {
    await Config.updateGlobalPatch({ provider: { [providerID]: null } })
  }
}, 180_000)

test("EK-01 project removal protects a local model and variant but permits inherited bindings", async () => {
  await using project = await memoryDirectory()
  await Config.updateGlobalPatch({ provider: { [providerID]: provider } })
  try {
    const projectID = await register(project.path)
    const target = { scope: "project" as const, projectIds: [projectID] }
    await Instance.provide({
      directory: project.path,
      fn: () => Config.updateProjectPatch({
        provider: { [providerID]: { models: {
          "only-local": { name: "Local" },
          shared: { variants: { local: { temperature: 0.3 } } },
        } } },
      }),
    })
    const local = await create({ ...schedule, target, model: { providerID, modelID: "only-local" } })
    const variant = await create({ ...schedule, target, reasoningEffort: "local" })
    const shared = await create({ ...schedule, target, reasoningEffort: "echo" })
    await blocked(project.path, "project", [variant.id, local.id])
    await update({ id: local.id, expectedRevisionId: local.revisionId, status: "paused" })
    await Instance.disposeAll()
    Database.close()
    await blocked(project.path, "project", [variant.id])
    remove(variant.id, variant.revisionId)
    const result = await request(project.path, "DELETE", `/provider/${providerID}`)
    expect(result).toMatchObject({ status: 200, body: { providerID, scope: "project", status: "committed" } })
    conforms(doc, "provider.remove", result)
    expect(list().find((row) => row.id === shared.id)).toMatchObject({ status: "active", model, reasoningEffort: "echo" })
  } finally {
    await Config.updateGlobalPatch({ provider: { [providerID]: null } })
  }
}, 180_000)

test("EK-06 global removal reports the unresolved project default and preserves its selection", async () => {
  await using project = await memoryDirectory()
  await Config.updateGlobalPatch({ provider: { [providerID]: provider } })
  try {
    await register(project.path)
    const selected = `${providerID}/shared`
    await Instance.provide({ directory: project.path, fn: () => Config.updateProjectPatch({ model: selected }) })
    const result = await request(project.path, "DELETE", globalRoute)
    expect(result).toMatchObject({ status: 400, body: { name: "ProviderModelNotFoundError", data: model } })
    conforms(doc, "global.providers.remove", result)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        expect((await Config.get()).model).toBe(selected)
        await Config.updateProjectPatch({ model: null })
      },
    })
    expect(await request(project.path, "DELETE", globalRoute)).toMatchObject({
      status: 200, body: { providerID, config: "committed" },
    })
  } finally {
    await Config.updateGlobalPatch({ provider: { [providerID]: null } })
  }
}, 120_000)

test("EK-02 concurrent and reopened gateway forks share one durable receipt and enforce intent", async () => {
  await using project = await memoryDirectory()
  const source = sessionID(await action(project.path, { action: "create_session" }))
  const input = { action: "fork_session", sessionID: source, title: "  Saved copy  " }
  const key = { "Idempotency-Key": "ek-fork-retry" }
  const fork = () => action(project.path, input, key)
  const [a, b] = await Promise.all([fork(), fork()])
  const id = sessionID(a)
  expect(sessionID(b)).toBe(id)
  conforms(doc, "gateway.control.action", a)
  expect(sessionID(await fork())).toBe(id)
  await Instance.disposeAll()
  Database.close()
  Server.resetProjectRoutesAppForTest()
  expect(sessionID(await fork())).toBe(id)
  const conflict = await action(project.path, { ...input, title: "Changed" }, key)
  expect(conflict).toMatchObject({
    status: 409, body: { name: "SessionForkReplayConflictError", data: { sessionID: source, existingSessionID: id } },
  })
  conforms(doc, "gateway.control.action", conflict)
  const copies = () => Instance.provide({ directory: project.path, fn: () => Session.forks(source) })
  expect((await copies()).map(({ id, title }) => ({ id, title }))).toEqual([{ id, title: "Saved copy" }])
  const receipts = Database.use(db => db.select({ sessionID: SessionEventTable.session_id }).from(SessionEventTable)
    .where(eq(SessionEventTable.ref_id, `fork:${source}`)).all())
  expect(receipts).toEqual([{ sessionID: id }])
  const fresh = sessionID(await action(project.path, input, { "Idempotency-Key": "ek-fork-new" }))
  expect((await copies()).map(row => row.id).sort()).toEqual([id, fresh].sort())
}, 90_000)

async function conversation(directory: string) {
  return Instance.provide({
    directory,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Gateway source" })
      const user = Identifier.ascending("message")
      const assistant = Identifier.ascending("message")
      const created = Date.now()
      const text = (messageID: string, text: string) => ({
        type: "text" as const, sessionID, messageID, id: Identifier.ascending("part"), text,
      })
      await Session.persistMessage({
        info: { id: user, sessionID, role: "user", author: "user", agent: "coding", time: { created }, model },
        parts: [text(user, "Question")],
      })
      await Session.persistMessage({
        info: {
          id: assistant, sessionID, role: "assistant", author: "coding", agent: "coding", parentID: user,
          path: { cwd: directory, root: directory }, cost: 0, ...model,
          tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop", time: { created: created + 1, completed: created + 2 },
        },
        parts: [text(assistant, "Answer")],
      })
      return { sessionID, user, assistant }
    },
  })
}

test("EK-03 fork boundaries select the exact prefix and report invalid fields at the gateway", async () => {
  await using project = await memoryDirectory()
  const { sessionID: source, user, assistant } = await conversation(project.path)
  const input = { action: "fork_session", sessionID: source }
  for (const [fields, roles] of [
    [{ throughMessageID: user }, ["user"]],
    [{ messageID: assistant }, ["user"]],
    [{}, ["user", "assistant"]],
  ] as const) {
    const id = sessionID(await action(project.path, { ...input, ...fields }))
    const messages = await Instance.provide({ directory: project.path, fn: () => Session.messages({ sessionID: id }) })
    expect(messages.map(message => message.info.role)).toEqual([...roles])
  }
  for (const [fields, name] of [
    [{ messageID: "" }, "messageID"],
    [{ throughMessageID: "" }, "throughMessageID"],
    [{ messageID: "msg_" }, "messageID"],
    [{ messageID: assistant, throughMessageID: user }, "throughMessageID"],
    [{ title: "" }, "title"],
    [{ title: "  " }, "title"],
    [{ title: "x".repeat(201) }, "title"],
  ] as const) {
    const result = await action(project.path, { ...input, ...fields })
    expect(result).toMatchObject({ status: 400, body: { success: false } })
    expect(result.body.error[0]).toMatchObject({ path: [name] })
    conforms(doc, "gateway.control.action", result)
  }
  const leaf = panelLeafActionSchemaForAgent("fork_session", "control")
  const dual = leaf.safeParse({ sessionID: source, messageID: assistant, throughMessageID: user })
  expect(dual).toMatchObject({ success: false, error: { issues: [{ code: "custom", path: ["throughMessageID"] }] } })
}, 90_000)

test("EK-04 canonical missing and foreign targets return 404 and malformed identifiers return 400", async () => {
  await using project = await memoryDirectory()
  await using other = await memoryDirectory()
  const foreign = sessionID(await action(other.path, { action: "create_session" }))
  const artifacts = (taskID: string) => ({ action: "query_task_artifacts", queries: [{ taskID, page_number: 1 }] })
  for (const [input, issuePath] of [
    [{ action: "fork_session", sessionID: "bad" }, ["sessionID"]],
    [{ action: "delete_session", sessionID: "bad" }, ["sessionID"]],
    [artifacts("bad"), ["queries", 0, "taskID"]],
  ] as const) {
    const result = await action(project.path, input)
    expect(result).toMatchObject({
      status: 400, body: { success: false, error: [{ code: "invalid_format", path: [...issuePath] }] },
    })
    conforms(doc, "gateway.control.action", result)
  }
  for (const input of [
    { action: "fork_session", sessionID: foreign },
    { action: "delete_session", sessionID: "ses_missing" },
    artifacts("tsk_missing"),
  ]) {
    const result = await action(project.path, input)
    expect(result).toMatchObject({ status: 404, body: { name: "NotFoundError" } })
    conforms(doc, "gateway.control.action", result)
  }
}, 90_000)

test("EK-03/04 the generated gateway action schema publishes canonical targets and exclusive boundaries", () => {
  const { oneOf } = jsonBody("gateway.control.action").schema as {
    oneOf: { properties: { action: { const: string } } }[]
  }
  const branch = (action: string) => oneOf.find(item => item.properties.action.const === action)
  const session = { pattern: Identifier.canonicalPattern("session").source }
  const boundary = { pattern: Identifier.canonicalPattern("message").source }
  expect(branch("fork_session")).toMatchObject({
    not: { required: ["messageID", "throughMessageID"] },
    properties: {
      sessionID: session, messageID: boundary, throughMessageID: boundary,
      title: { minLength: 1, maxLength: 200, pattern: "\\S" },
    },
  })
  expect(branch("delete_session")).toMatchObject({ properties: { sessionID: session } })
  expect(branch("query_task_artifacts")).toMatchObject({
    properties: { queries: { items: { properties: { taskID: { pattern: Identifier.canonicalPattern("task").source } } } } },
  })
})

test("EK-05 exact command lookup decodes and trims the header before catalog selection", async () => {
  await using project = await memoryDirectory()
  const commands = path.join(project.path, ".opencorvus", "commands")
  await fs.mkdir(commands, { recursive: true })
  await fs.writeFile(path.join(commands, "ek.md"), "---\ndescription: EK command\n---\nExplain the build\n")
  const header = "x-opencorvus-command-resolve"
  const resolve = (name: string) => withHeaders(project.path, "/command?catalog=true", { [header]: encodeURIComponent(name) })
  const found = await resolve(" ek ")
  expect(found).toMatchObject({ status: 200, body: [{ name: "ek", description: "EK command" }] })
  conforms(doc, "command.list", found)
  const missing = await resolve("missing-ek")
  expect(missing).toMatchObject({ status: 404, body: { name: "NotFoundError" } })
  conforms(doc, "command.list", missing)
  expect(operation(doc, "command.list").value.parameters).toContainEqual(expect.objectContaining({
    name: header, in: "header", required: false, schema: { type: "string", minLength: 1 },
  }))
}, 90_000)

test("EK-07 skill mounts publish candidate errors and commit valid project and session overrides", async () => {
  await using project = await memoryDirectory()
  const session = sessionID(await action(project.path, { action: "create_session" }))
  const installed = await request(project.path, "POST", "/skill/import-file", {
    filename: "SKILL.md",
    content: "---\nname: ek-bundle\ndescription: Summarize a build\n---\nSummarize the build output.\n",
  })
  expect(installed).toMatchObject({ status: 200, body: { name: "ek-bundle" } })
  const defaultSkillRef = "default/skill/ek-bundle"
  const base = { scope: "project", expertSquadID: "dynamic", defaultSkillRef, agentID: "orchestrator", override: true }
  const mount = (fields: object) => request(project.path, "PATCH", "/skill/mount", { ...base, ...fields })
  const grant = async (fields: object) => {
    const result = await mount(fields)
    expect(result).toMatchObject({ status: 200 })
    return SkillMount.Matrix.parse(result.body).matrix.find(row => row.agent_id === base.agentID)
      ?.grants.find(item => item.ref === defaultSkillRef)
  }
  expect(await grant({})).toMatchObject({ project_override: true, effective: true })
  expect(await grant({ scope: "session", sessionID: session, override: false }))
    .toMatchObject({ project_override: true, session_override: false, effective: false })
  const missing = await mount({ agentID: "missing" })
  expect(missing.status).toBe(400)
  expect(missing.body.data.message).toContain("missing")
  conforms(doc, "skill.setMountOverride", missing)

  // A valid selection can still fail full candidate validation when another
  // squad's persisted mount references an agent removed by a package update.
  const file = await Instance.provide({ directory: project.path, fn: () => Config.projectConfigFile() })
  const stored = JSON.parse(await fs.readFile(file, "utf8"))
  stored.skill_mounts.base = { "retired-agent": { [defaultSkillRef]: true } }
  await fs.writeFile(file, JSON.stringify(stored))
  const invalid = await mount({ override: false })
  expect(invalid).toMatchObject({ status: 400, body: { name: "ConfigCandidateValidationError" } })
  expect(invalid.body.data.message).toContain("retired-agent")
  conforms(doc, "skill.setMountOverride", invalid)
  conforms(doc, "skill.batchMountOverride", invalid)
}, 180_000)

test("EK-08 Multica rejects duplicate squad identities and returns distinct memberships", async () => {
  await using project = await memoryDirectory()
  const workspace = crypto.randomUUID()
  const now = new Date().toISOString()
  const squads = ["Analysis", "Delivery"].map(name => ({
    id: crypto.randomUUID(), workspace_id: workspace, name, description: name, instructions: "Review the build",
    avatar_url: null, leader_id: crypto.randomUUID(), creator_id: crypto.randomUUID(), created_at: now, updated_at: now,
    archived_at: null, archived_by: null, member_count: 1, member_preview: [],
  }))
  let catalog = [squads[0]!, { ...squads[0]!, name: "Conflicting name" }]
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url)
      if (pathname === "/api/squads") return Response.json(catalog)
      for (const squad of squads) {
        const route = `/api/squads/${squad.id}`
        if (pathname === route) return Response.json(squad)
        if (pathname === route + "/members") return Response.json([{
          id: crypto.randomUUID(), squad_id: squad.id, member_type: "member", member_id: squad.leader_id,
          role: "leader", created_at: now,
        }])
      }
      return new Response("Unknown fixture route", { status: 404 })
    },
  })
  try {
    const home = process.env.OPENCORVUS_TEST_HOME!
    expect(os.homedir()).toBe(home)
    const directory = path.join(home, ".multica")
    await fs.mkdir(directory, { recursive: true })
    await fs.writeFile(path.join(directory, "config.json"), JSON.stringify({
      workspace_id: workspace, token: `mul_${crypto.randomUUID()}`, server_url: server.url.origin,
    }), { flag: "wx" })
    const read = () => request(project.path, "GET", "/expert-squad/multica/squads")
    const rejected = await read()
    expect(rejected).toMatchObject({
      status: 400,
      body: { name: "ExpertSquadPackageError", data: { message: `Multica squad repeats id ${squads[0]!.id}` } },
    })
    conforms(doc, "expertSquad.multicaSquads", rejected)
    catalog = squads
    const result = await read()
    expect(result).toMatchObject({
      status: 200,
      body: squads.map(({ id, name, leader_id }) => ({ id, name, members: [{ member_id: leader_id, role: "leader" }] })),
    })
    conforms(doc, "expertSquad.multicaSquads", result)
    for (const squad of squads) {
      const preview = await request(project.path, "POST", "/expert-squad/multica/preview", {
        squadID: squad.id, mapping: { agents: {}, mcp_omissions: [], mcp_replacements: [] },
      })
      expect(preview).toMatchObject({
        status: 200,
        body: { squadID: squad.id, squadName: squad.name, targetID: "multica-" + squad.id.replaceAll("-", "") },
      })
    }
  } finally {
    await server.stop(true)
  }
}, 90_000)

test("EK-09 gateway identity headers agree across sources and replay the same creation", async () => {
  await using project = await memoryDirectory()
  const names = ["x-opencorvus-request-id", "Idempotency-Key", "X-Request-Id"]
  for (const id of ["gateway.control.action", "gateway.control.message"]) {
    const { parameters } = operation(doc, id).value
    for (const name of names) {
      expect(parameters).toContainEqual(expect.objectContaining({
        name, in: "header", required: false,
        schema: expect.objectContaining({ type: "string", minLength: 1, maxLength: 200, pattern: expect.any(String) }),
      }))
    }
  }
  const ids: string[] = []
  for (const name of names) {
    ids.push(sessionID(await action(project.path, { action: "create_session" }, { [name]: "ek-create" })))
  }
  expect(ids).toEqual([ids[0], ids[0], ids[0]])
  const conflicting = await action(project.path, { action: "create_session" }, {
    "Idempotency-Key": "first", "X-Request-Id": "second",
  })
  const message = await withHeaders(project.path, "/gateway/control/message", { "Idempotency-Key": "first" }, {
    text: "Check the build", request_id: "second",
  })
  for (const [name, result, source] of [
    ["gateway.control.action", conflicting, "X-Request-Id header"],
    ["gateway.control.message", message, "requestID body"],
  ] as const) {
    expect(result).toMatchObject({
      status: 400, body: { success: false, data: { message: `Conflicting Idempotency-Key header and ${source} values` } },
    })
    conforms(doc, name, result)
  }
}, 90_000)

test("EK-10 mailbox bulk deletion and optional read-all body match their published schemas", async () => {
  await using project = await memoryDirectory()
  const messageIDs = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const root = await Session.create({ kind: "root", title: "Mailbox" })
      const taskID = Identifier.ascending("task")
      Database.use(db => db.insert(EngineTaskTable).values({
        id: taskID, project_id: Instance.project.id, session_id: root.id, source: "test",
        product_pillar: "work", title: "EK mailbox", request: "Check the build", time_created: Date.now(),
      }).run())
      return ["Analysis", "Delivery"].map(subject => recordMailboxMessage({
        taskID, sessionID: root.id, agentID: "solution-architect", expertSquadID: "advanced",
        category: "notification", attention: true, evidenceLocators: [], subject,
        body: "Build completed", summary: subject, correlationID: `${taskID}-${subject}`,
      }).id)
    },
  })
  expect(jsonBody("mailbox.readAll")).toMatchObject({
    required: false, schema: { type: "object", additionalProperties: false },
  })
  expect(jsonBody("mailbox.deleteMany").schema).toMatchObject({
    properties: { messageIDs: { type: "array", minItems: 1, uniqueItems: true } },
  })
  const read = (body?: unknown) => request(project.path, "PATCH", "/mailbox/read-all", body)
  const invalid = await read(null)
  expect(invalid).toMatchObject({ status: 400, body: { success: false, error: [{ code: "invalid_type", path: [] }] } })
  conforms(doc, "mailbox.readAll", invalid)
  expect(await read()).toEqual({ status: 200, body: { changedCount: 2 } })
  expect(await read({})).toEqual({ status: 200, body: { changedCount: 0 } })
  const duplicate = await request(project.path, "DELETE", "/mailbox", { messageIDs: [messageIDs[0], messageIDs[0]] })
  expect(duplicate).toMatchObject({
    status: 400, body: { success: false, error: [{ path: ["messageIDs"], message: "messageIDs must be unique" }] },
  })
  conforms(doc, "mailbox.deleteMany", duplicate)
  for (const changedCount of [2, 0]) {
    const result = await request(project.path, "DELETE", "/mailbox", { messageIDs })
    expect(result).toEqual({ status: 200, body: { changedCount } })
    conforms(doc, "mailbox.deleteMany", result)
  }
}, 90_000)
