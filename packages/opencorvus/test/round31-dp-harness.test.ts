import { afterEach, beforeAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { AgentSideConnection, ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { isTaskRecordReadRoute } from "@opencorvus-ai/transport-protocol"
import { ACP } from "@/acp/agent"
import { ConfigPaths } from "@/config/paths"
import { AttachmentUploadReceipt } from "@/engine/upload-schema"
import { Project } from "@/project/project"
import { ProjectTable } from "@/project/project.sql"
import { createInProcessRequest } from "@/server/in-process-client"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { createTask } from "./fixture/conversation-artifact"
import { copyFixtureGit } from "./fixture/fixture"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conforms, operation, request } from "./fixture/openapi"

let document: Awaited<ReturnType<typeof Server.openapi>>

beforeAll(async () => {
  const response = await Server.App().request("/doc")
  expect(response.status).toBe(200)
  document = await response.json()
}, 90_000)

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
}, 60_000)

function registrations() {
  return Database.use(db => db.select({ id: ProjectTable.id, worktree: ProjectTable.worktree })
    .from(ProjectTable).orderBy(ProjectTable.id).all())
}

function bodyRequired(id: string) {
  const body = operation(document, id).value.requestBody
  if (!body || !("content" in body) || !body.content["application/json"]) throw new Error(`Missing JSON body for ${id}`)
  return body.required ?? false
}

async function createSession(directory: string) {
  const created = await request(directory, "POST", "/session", { kind: "assistant", title: "Fork source" })
  expect(created).toMatchObject({ status: 200, body: { kind: "assistant", directory } })
  return Session.Info.parse(created.body)
}

test("DP-02/04: both attachment reads discover the expected owner passively and publish directory errors", async () => {
  await using owner = await memoryProject("existing attachment owner")
  await using fresh = await memoryProject("unregistered attachment owner")
  const registered = await request(owner.path, "GET", "/project/current")
  expect(registered.status).toBe(200)
  const { project } = await Project.fromDirectory(fresh.path, { persistRegistration: false })
  const missing = path.join(fresh.path, "missing")
  for (const [id, suffix] of [["attachment.reference", "/reference"], ["attachment.get", ""]] as const) {
    const url = `/attachment/${project.id}/missing.txt${suffix}`
    const response = await Server.App().request(`${url}?${new URLSearchParams({ directory: fresh.path })}`)
    expect({ status: response.status, text: await response.text(), rows: registrations() }).toEqual({
      status: 404, text: "Not found", rows: [{ id: registered.body.id, worktree: owner.path }],
    })
    const invalid = await request(missing, "GET", url)
    expect(invalid).toMatchObject({
      status: 400, body: { name: "ProjectDirectoryIntegrityError", data: { reason: "missing", directory: missing } },
    })
    conforms(document, id, invalid)
    const foreign = await request(owner.path, "GET", url)
    expect(foreign).toMatchObject({ status: 403, body: { name: "AttachmentProjectBoundaryError" } })
    conforms(document, id, foreign)
  }
}, 60_000)

test("DP-03: creation validators preserve the registered owners until a valid creation commits", async () => {
  await using existing = await memoryProject("existing project")
  await using fresh = await memoryProject("new project")
  const opened = await request(existing.path, "GET", "/project/current")
  expect(opened.status).toBe(200)
  const initial = [{ id: opened.body.id, worktree: existing.path }]
  for (const [route, input] of [
    ["/pty", { profileID: "" }],
    ["/file/upload", { targetDir: "", files: [] }],
    ["/file/item", { type: "file", path: 1 }],
    ["/attachment/directory-reference", { path: "" }],
    ["/attachment", {}],
    ["/session", { kind: "assistant", title: 42 }],
    ["/session?unexpected=yes", { kind: "assistant" }],
  ] as const) {
    const result = await request(fresh.path, "POST", route, input)
    expect({ route, ...result, rows: registrations() }).toMatchObject({
      route, status: 400, body: { success: false, data: { message: "Request validation failed" } }, rows: initial,
    })
  }
  const upload = (headers: Record<string, string>) => Server.App().request(
    `/attachment?${new URLSearchParams({ directory: fresh.path, filename: "note.txt" })}`,
    { method: "POST", headers, body: new Uint8Array([1]) },
  )
  const invalid = await upload({ "content-type": "invalid" })
  expect([invalid.status, (await invalid.json()).data.message, registrations()]).toEqual([
    400, "Invalid Content-Type media type: invalid", initial,
  ])
  const oversized = await upload({ "content-type": "text/plain", "content-length": "99999999999" })
  expect([oversized.status, registrations()]).toEqual([413, initial])
  const written = await request(fresh.path, "POST", "/file/item", { type: "file", path: "note.txt", content: "ok" })
  expect(written).toMatchObject({ status: 200, body: { type: "file", path: "note.txt" } })
  expect(await fs.readFile(path.join(fresh.path, "note.txt"), "utf8")).toBe("ok")
  expect(registrations().map(row => row.worktree).sort()).toEqual([existing.path, fresh.path].sort())
  const uploaded = await request(fresh.path, "POST", "/file/upload", {
    targetDir: "", files: [{ name: "more.txt", contentBase64: "b2s=" }],
  })
  expect(uploaded).toEqual({ status: 200, body: [{ name: "more.txt", path: "more.txt", bytes: 2 }] })
}, 60_000)

test("DP-05: attachment options validate strictly while directory remains a transport selector", async () => {
  await using project = await memoryProject("attachment query")
  const previous = process.env.OPENCORVUS_SERVER_PASSWORD
  process.env.OPENCORVUS_SERVER_PASSWORD = crypto.randomUUID()
  try {
    async function call(method: string, route: string, body?: string) {
      const url = new URL(route, "http://localhost")
      url.searchParams.set("directory", project.path)
      return Server.App().fetch(createInProcessRequest(url, {
        method, body, headers: { "content-type": route.startsWith("/attachment?") ? "text/plain" : "application/json" },
      }))
    }
    const upload = await call("POST", "/attachment?filename=note.txt", "note")
    expect(upload.status).toBe(200)
    const { url } = AttachmentUploadReceipt.parse(await upload.json())
    for (const [method, route, body] of [
      ["GET", url + "?downlaod=report.txt"],
      ["GET", url + "/reference?downlaod=report.txt"],
      ["POST", "/attachment?filename=note.txt&extra=1", "note"],
      ["POST", "/attachment/directory-reference?extra=1", '{"path":"."}'],
      ["POST", "/attachment/directory-reference", '{"path":".","extra":1}'],
      ["DELETE", url + "?extra=1"],
    ] as const) {
      const response = await call(method, route, body)
      expect({ route, status: response.status, body: await response.json() }).toMatchObject({
        route, status: 400, body: { success: false, error: [{ code: "unrecognized_keys" }] },
      })
    }
    const directory = await call("POST", "/attachment/directory-reference", '{"path":"."}')
    expect(await directory.json()).toMatchObject({ kind: "folder", path: project.path })
    const download = await call("GET", url + "?download=report.txt")
    expect(download.headers.get("content-disposition")).toContain("report.txt")
    expect(await download.text()).toBe("note")
    const deletion = await call("DELETE", url)
    expect(await deletion.json()).toEqual({ status: "deleted", url, bytesFreed: 4 })
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_SERVER_PASSWORD
    else process.env.OPENCORVUS_SERVER_PASSWORD = previous
  }
}, 60_000)

test("DP-08/DN-06: published body presence matches empty bytes, empty objects and malformed JSON", async () => {
  await using project = await memoryProject("body presence")
  const source = await createSession(project.path)
  expect(registrations()).toEqual([{ id: source.projectID, worktree: project.path }])
  for (const [id, method, route, result] of [
    ["session.fork", "POST", `/session/${source.id}/fork`, { metadata: { fork: { sourceSessionID: source.id } } }],
    ["lsp.problems", "POST", "/lsp/problems", { totalErrors: 0, totalWarnings: 0, files: [] }],
    ["session.config.update", "PATCH", `/session/${source.id}/config`, { config: {}, origin: {} }],
  ] as const) {
    expect({ id, required: bodyRequired(id) }).toEqual({ id, required: false })
    for (const input of [undefined, {}]) {
      const actual = await request(project.path, method, route, input)
      expect({ id, ...actual }).toMatchObject({ id, status: 200, body: result })
    }
    const malformed = await Server.App().request(route, {
      method, headers: { "content-type": "application/json", "x-opencorvus-directory": project.path }, body: "{bad",
    })
    const failure = { status: malformed.status, body: await malformed.json() }
    expect(failure).toMatchObject({ status: 400, body: { success: false, data: { message: "Malformed JSON in request body" } } })
    conforms(document, id, failure)
  }
  const conflicting = await request(project.path, "POST", `/session/${source.id}/fork`, {
    purpose: "side-chat", isolation: "worktree",
  })
  expect(conflicting).toMatchObject({ status: 400, body: { error: [{ code: "custom", path: ["isolation"] }] } })
  for (const [id, route] of [["config.update", "/config"], ["global.config.update", "/global/config"]] as const) {
    expect({ id, required: bodyRequired(id) }).toEqual({ id, required: false })
    for (const input of [undefined, {}]) {
      const patched = await request(project.path, "PATCH", route, input)
      expect(patched.status).toBe(200)
      conforms(document, id, patched)
    }
    const malformed = await Server.App().request(route, {
      method: "PATCH", headers: { "content-type": "application/json", "x-opencorvus-directory": project.path }, body: "{bad",
    })
    const failure = { status: malformed.status, body: await malformed.json() }
    expect(failure).toMatchObject({ status: 400, body: { success: false, data: { message: "Malformed JSON in request body" } } })
    conforms(document, id, failure)
  }
  expect({ id: "session.create", required: bodyRequired("session.create") }).toEqual({ id: "session.create", required: true })
  const missingSessionBody = await request(project.path, "POST", "/session")
  expect(missingSessionBody).toMatchObject({ status: 400, body: { success: false, data: { message: "Malformed JSON in request body" } } })
  expect(operation(document, "browser.close").value.requestBody).toBeUndefined()
}, 120_000)

test("DP-08: optional route bodies still reach conversation, automation and Mission handlers", async () => {
  await using project = await memoryProject("intentional optional bodies")
  const source = await createSession(project.path)
  for (const id of ["session.createSideChat", "session.abort", "coding.chat.session.create", "global.automations.run", "mission.dispatch"]) {
    expect({ id, required: bodyRequired(id) }).toEqual({ id, required: false })
  }
  for (const input of [undefined, {}]) {
    const side = await request(project.path, "POST", `/session/${source.id}/side-chat`, input)
    expect(side).toMatchObject({ status: 200, body: { metadata: { sideChat: { sourceSessionID: source.id } } } })
    const chat = await request(project.path, "POST", "/coding/chat/session", input)
    expect(chat).toMatchObject({ status: 201, body: { session: { kind: "assistant" } } })
    const abort = await request(project.path, "POST", `/session/${source.id}/abort`, input)
    expect([abort.status, typeof abort.body]).toEqual([200, "boolean"])
    for (const route of ["/global/automations/missing/run", "/mission/missing/dispatch"]) {
      const lookup = await request(project.path, "POST", route, input)
      expect({ route, ...lookup }).toMatchObject({ route, status: 404, body: { name: "NotFoundError" } })
    }
  }
}, 120_000)

test("DM-07/08: unborn worktree errors and Mission creation authority match the published unions", async () => {
  await using project = await memoryDirectory()
  await copyFixtureGit(project.path, "unborn")
  const mission = await request(project.path, "POST", "/session", { kind: "mission" })
  expect(mission).toMatchObject({
    status: 409, body: { name: "MissionSessionAuthorityError", data: { operation: "session.create", canonicalOperation: "mission.createDraft" } },
  })
  conforms(document, "session.create", mission)
  const source = await createSession(project.path)
  for (const [id, route, input] of [
    ["worktree.create", "/experimental/worktree", {}],
    ["session.provision", "/session/provision", { requestID: "unborn-provision" }],
    ["session.fork", `/session/${source.id}/fork`, { isolation: "worktree" }],
  ] as const) {
    const result = await request(project.path, "POST", route, input)
    expect({ id, ...result }).toMatchObject({ id, status: 400, body: { name: "WorktreeCreateFailedError" } })
    conforms(document, id, result)
  }
}, 90_000)

test("DN-02: every Task record read advertises optional ownership and enforces it against the registered project", async () => {
  const published: string[] = []
  for (const [route, item] of Object.entries(document.paths ?? {})) {
    if (!item.get || !isTaskRecordReadRoute(route, "GET")) continue
    published.push(route)
    const selectors = item.get.parameters?.filter(p => "name" in p && ["directory", "x-opencorvus-directory"].includes(p.name))
    expect({ route, selectors }).toMatchObject({ route, selectors: [
      { name: "directory", in: "query", required: false, description: expect.stringContaining("404") },
      { name: "x-opencorvus-directory", in: "header", required: false, description: expect.stringContaining("404") },
    ] })
  }
  expect(published).toEqual(expect.arrayContaining(
    ["", "/status", "/board", "/progress", "/conversation", "/bindings", "/brief", "/interactions"]
      .map(suffix => "/task/{taskID}" + suffix),
  ))
  await using owner = await memoryProject("task record owner")
  await using other = await memoryProject("other task owner")
  const { taskID } = await createTask(owner.path, "Scoped read")
  expect((await request(other.path, "GET", "/project/current")).status).toBe(200)
  const url = `/task/${taskID}`
  for (const query of ["", "?" + new URLSearchParams({ directory: owner.path })]) {
    const response = await Server.App().request(url + query)
    expect([response.status, (await response.json()).id]).toEqual([200, taskID])
  }
  expect(await request(owner.path, "GET", url)).toMatchObject({ status: 200, body: { id: taskID } })
  for (const suffix of ["", "/status"]) {
    const scoped = await request(other.path, "GET", url + suffix)
    expect(scoped).toMatchObject({ status: 404, body: { name: "NotFoundError" } })
  }
  const foreignPath = process.platform === "win32" ? "/posix-only/project" : "C:\\project"
  const invalid = await request(foreignPath, "GET", url + "/status")
  expect(invalid).toMatchObject({ status: 400, body: { name: "InvalidDirectoryError" } })
  conforms(document, "task.status", invalid)
}, 90_000)

function protocolPipe() {
  let input!: ReadableStreamDefaultController<Uint8Array>
  const readable = new ReadableStream<Uint8Array>({ start(controller) { input = controller } })
  const writable = new WritableStream<Uint8Array>({ write(chunk) { input.enqueue(chunk) } })
  return { readable, writable, close: () => input.close() }
}

test("DP-08: Agent Client Protocol session/fork creates a persisted child through the real SDK and HTTP router", async () => {
  await using project = await memoryProject("acp fork")
  const config = ConfigPaths.projectFile(project.path)
  await fs.mkdir(path.dirname(config), { recursive: true })
  await fs.writeFile(config, JSON.stringify({
    browser: { enabled: false },
    computer: { enabled: false },
    model: "local-fork/primary",
    enabled_providers: ["local-fork"],
    provider: {
      "local-fork": {
        npm: "@ai-sdk/openai-compatible",
        api: "http://127.0.0.1:1/v1",
        options: { apiKey: crypto.randomUUID() },
        models: { primary: { name: "Primary", limit: { context: 10000, output: 1000 } } },
      },
    },
  }))
  const app = Server.App()
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => app.fetch(req) })
  const sdk = createOpenCorvusClient({ baseUrl: server.url.href, directory: project.path })
  const runtime = await ACP.init({ sdk })
  const requests = protocolPipe()
  const responses = protocolPipe()
  const agent = new AgentSideConnection(
    connection => runtime.create(connection, { sdk }),
    ndJsonStream(responses.writable, requests.readable),
  )
  const client = new ClientSideConnection(
    () => ({
      async sessionUpdate() {},
      async requestPermission() { return { outcome: { outcome: "cancelled" } } },
    }),
    ndJsonStream(requests.writable, responses.readable),
  )
  try {
    const initialized = await client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    expect(initialized.agentCapabilities?.sessionCapabilities).toMatchObject({ fork: {} })
    const source = await client.newSession({ cwd: project.path, mcpServers: [] })
    const fork = await client.unstable_forkSession({ sessionId: source.sessionId, cwd: project.path })
    expect(fork.configOptions?.[0]).toMatchObject({ id: "model", currentValue: "local-fork/primary" })
    const persisted = await sdk.session.get({ sessionID: fork.sessionId }, { throwOnError: true })
    expect(persisted.data).toMatchObject({ id: fork.sessionId, metadata: { fork: { sourceSessionID: source.sessionId } } })
  } finally {
    requests.close()
    responses.close()
    await Promise.all([agent.closed, client.closed])
    await server.stop(true)
  }
}, 90_000)
