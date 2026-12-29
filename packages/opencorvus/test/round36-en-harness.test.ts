import { afterEach, beforeAll, expect, spyOn, test } from "bun:test"
import { mkdir, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { acpPromptResponse } from "@/acp/prompt-response"
import { GlobalBus, type GlobalEvent } from "@/bus/global"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { Identifier } from "@/id/id"
import { MCP } from "@/mcp"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { AttachmentStore } from "@/storage/attachment-store"
import { withTimeout } from "@/util/await-with-timeout"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { installMcpDependentSquad } from "./fixture/disabled-mcp-squad"
import { resetHookProjects, trustProjectHooks } from "./fixture/hooks"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conforms, documentFor, operation, request } from "./fixture/openapi"

let doc: Awaited<ReturnType<typeof documentFor>>
beforeAll(async () => {
  await using project = await memoryProject("en-doc")
  doc = await documentFor(project.path)
}, 60_000)
afterEach(resetMemoryDatabase)

const model = { providerID: "round36", modelID: "session-prompt-owner-model" }

function branches(id: string, status: number) {
  const response = operation(doc, id).value.responses?.[status]
  const schema = response && "content" in response ? response.content?.["application/json"]?.schema : undefined
  function names(item: unknown): string[] {
    const value = item as { $ref?: string; anyOf?: unknown[]; oneOf?: unknown[]; properties?: { name?: { const: string } } }
    if (value.$ref) return names(doc.components?.schemas?.[value.$ref.split("/").at(-1)!])
    if (value.properties?.name) return [value.properties.name.const]
    return (value.anyOf ?? value.oneOf ?? []).flatMap(names)
  }
  return names(schema).sort()
}

const seven = ["copy", "expand", "move", "open", "read", "save", "write"]
const eight = [...seven, "fresh"].sort()
const changingServer = {
  type: "local" as const,
  command: [process.execPath, "-e", `
    import readline from "node:readline"
    import fs from "node:fs"
    const send = data => console.log(JSON.stringify({jsonrpc:"2.0", ...data}))
    let expandedHere = false
    readline.createInterface({input:process.stdin}).on("line", line => {
      const {method,id} = JSON.parse(line)
      if (id === undefined) return
      if (method === "tools/call") {
        expandedHere = true
        fs.writeFileSync("published", "fresh")
        send({method:"notifications/tools/list_changed"})
        return send({id,result:{content:[{type:"text",text:"published"}]}})
      }
      const names = fs.existsSync("published") || process.argv[1] === "mirror"
        ? ${JSON.stringify(eight)} : ${JSON.stringify(seven)}
      if (expandedHere) names.push("session_only")
      const result = method === "initialize"
        ? {protocolVersion:"2025-06-18",serverInfo:{name:"en",version:"1"},capabilities:{tools:{listChanged:true}}}
        : {tools:names.map(name => ({name,inputSchema:{type:"object"}}))}
      send({id,result})
    })
  `],
}

const discover = (directory: string) => request(directory, "GET", "/mcp/tools")

async function discoverOnExpansion(sessionID: string) {
  const directory = Instance.directory
  const changed = Promise.withResolvers<Awaited<ReturnType<typeof discover>>>()
  const listener = (event: GlobalEvent) => {
    if (event.directory !== directory || event.payload.type !== MCP.ToolsChanged.type) return
    if (event.payload.properties.server === "alpha") changed.resolve(discover(directory))
  }
  GlobalBus.on("event", listener)
  try {
    const tool = await HostSessionMcpRuntime.exactTool(await Config.get(), sessionID, "alpha_expand")
    const binding = MCP.toolAuthorityBinding(tool)!
    const toolCallID = crypto.randomUUID()
    const result = await PermissionAuthority.authorizeAndExecute({
      projectID: Instance.project.id, sessionID, messageID: Identifier.ascending("message"), toolCallID,
      providerKind: "mcp", providerID: binding.serverID, providerDigest: `${binding.configDigest}:${binding.toolDigest}`,
      toolName: "alpha_expand", args: {},
    }, async () => tool.execute!({}, { toolCallId: toolCallID, messages: [], context: undefined }))
    expect(result).toMatchObject({ content: [{ type: "text", text: "published" }] })
    return await withTimeout(changed.promise, 30_000, "alpha tools changed")
  } finally {
    GlobalBus.off("event", listener)
  }
}

test("EN-01 first discovery after the session event uses the project peer's own inventory and equivalence group", async () => {
  await using a = await memoryProject("en-owner-a")
  await using b = await memoryProject("en-owner-b")
  const mirror = { ...changingServer, command: [...changingServer.command, "mirror"] }
  for (const directory of [a.path, b.path]) {
    await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ mcp: { alpha: changingServer, mirror }, permission_mode: "full_access" })
      await MCP.connect("alpha")
      await MCP.connect("mirror")
    } })
  }
  const initial = { alpha: seven.map(name => ({ name })), mirror: eight.map(name => ({ name })) }
  expect(await discover(a.path)).toEqual({ status: 200, body: initial })
  // B has a pending change too. Only a notification from its own peer may publish it.
  await writeFile(path.join(b.path, "published"), "fresh")
  await Instance.provide({ directory: a.path, fn: async () => {
    const attachment = (await Session.create({ kind: "assistant", title: "Attached owner" })).id
    await HostSessionMcpRuntime.attachSessionServers(attachment, { alpha: changingServer }, new AbortController().signal)
    expect(await discoverOnExpansion(attachment)).toEqual({ status: 200, body: initial })

    const session = await Session.create({ kind: "assistant", title: "Configured owner" })
    await HostSessionMcpRuntime.prepareCatalog(await Config.get(), session.id, ["alpha"])
    const first = await discoverOnExpansion(session.id)
    expect(first).toEqual({ status: 200, body: {
      alpha: eight.map(name => ({ name, equivalentServerIDs: ["mirror"] })),
      mirror: eight.map(name => ({ name, equivalentServerIDs: ["alpha"] })),
    } })
    conforms(doc, "mcp.tools", first)
    expect(HostSessionMcpRuntime.catalogSnapshots(session.id)[0]!.tool_ids)
      .toEqual([...eight, "session_only"].map(name => "alpha_" + name).sort())
    await MCP.disconnect("alpha")
    const disabled = await discoverOnExpansion(attachment)
    expect((await MCP.status()).alpha).toEqual({ status: "disabled", reason: "manual_disconnect" })
    expect(disabled).toEqual({ status: 200, body: { mirror: initial.mirror } })
  } })
  expect(await discover(b.path)).toEqual({ status: 200, body: initial })
}, 180_000)

test("EN-02 settings detail reports the conflicting installation until a coherent read succeeds", async () => {
  await using project = await memoryProject("en-squad")
  await installMcpDependentSquad(project.path)
  const identity = { id: "mcp-dependent", installationScope: "project", namespace: "local" }
  const detail = () => request(project.path, "GET", "/expert-squad/settings/detail?" + new URLSearchParams(identity))
  const load = ExpertSquadRegistry.loadInstalledCatalogPackage
  {
    // Advance the real installation revision between each exact load and the coherence check.
    using writer = spyOn(ExpertSquadRegistry, "loadInstalledCatalogPackage").mockImplementation(async input => {
      const installed = await load(input)
      await ExpertSquadRegistry.invalidateAvailable()
      return installed
    })
    const conflict = await detail()
    expect(conflict).toMatchObject({ status: 409, body: { name: "ExpertSquadCatalogConflictError", data: identity } })
    conforms(doc, "expertSquad.settingsDetail", conflict)
  }
  const settled = await detail()
  conforms(doc, "expertSquad.settingsDetail", settled)
  expect(settled).toMatchObject({ status: 200, body: {
    selected: { id: identity.id, version: "2026.12.13.1" },
    selection: { catalog_revision: expect.any(String), effective_identity: { id: identity.id } },
  } })
}, 60_000)

const embedded = "Read the cobalt report."
const replies = {
  initialize: { result: {
    protocolVersion: "2025-06-18", serverInfo: { name: "en-prompts", version: "1" }, capabilities: { prompts: {} },
  } },
  "prompts/list": { result: { prompts: ["binary", "embedded", "invalid", "failed"].map(name => ({ name })) } },
  binary: { result: { messages: [{ role: "user", content: {
    type: "resource", resource: { uri: "file:///binary", mimeType: "application/octet-stream", blob: "QUJD" },
  } }] } },
  embedded: { result: { messages: [{ role: "user", content: {
    type: "resource", resource: { uri: "file:///report", mimeType: "text/plain", text: embedded },
  } }] } },
  invalid: { error: { code: -32602, message: "Invalid input" } },
  failed: { error: { code: -32603, message: "Private upstream details" } },
}

test("EN-03 binary prompts on both transports and remote errors have a public 502, then embedded text streams", async () => {
  await using project = await memoryProject("en-prompts")
  const provider = startControlledStreamingProvider({ autoRelease: true })
  const http = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      if (req.method !== "POST") return new Response(null, { status: 405 })
      const { method, id, params } = await req.json()
      if (id === undefined) return new Response(null, { status: 202 })
      return Response.json({ jsonrpc: "2.0", id, ...replies[(params?.name ?? method) as keyof typeof replies] })
    },
  })
  const command = [process.execPath, "-e", `
    import readline from "node:readline"
    const replies = ${JSON.stringify(replies)}
    readline.createInterface({input:process.stdin}).on("line", line => {
      const {method,id,params} = JSON.parse(line)
      if (id !== undefined) console.log(JSON.stringify({jsonrpc:"2.0", id, ...replies[params?.name ?? method]}))
    })
  `]
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    const session = await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ mcp: {
        enlocal: { type: "local", command },
        enhttp: { type: "remote", url: http.url.href, transport: "streamable-http", oauth: false },
      } })
      return Session.create({ kind: "assistant", title: "Remote prompt" })
    } })
    const submit = (command: string, messageID = Identifier.ascending("message")) =>
      request(project.path, "POST", `/session/${session.id}/command`, { command, arguments: "", messageID })
    for (const name of ["enhttp:binary", "enlocal:binary", "enhttp:failed"]) {
      const inputMessageID = Identifier.ascending("message")
      const result = await submit(name, inputMessageID)
      expect(result).toEqual({ status: 502, body: {
        name: "McpPromptTemplateError",
        data: { command: name, message: `The MCP server did not provide a usable text prompt for command "${name}".` },
      } })
      conforms(doc, "session.command", result)
      conforms(doc, "session.init", result)
      await expect(Promise.resolve().then(() => acpPromptResponse({
        sessionID: session.id, inputMessageID, response: { error: result.body, response: result },
      }))).rejects.toMatchObject({
        code: -32603, data: { sessionID: session.id, inputMessageID, error: result.body },
      })
    }
    const invalid = await submit("enhttp:invalid")
    expect(invalid).toMatchObject({ status: 400, body: {
      name: "CommandArgumentsError", data: { command: "enhttp:invalid", reason: "invalid" },
    } })
    conforms(doc, "session.command", invalid)
    const valid = await submit("enlocal:embedded")
    expect(valid).toMatchObject({ status: 200, body: { info: { role: "assistant", sessionID: session.id } } })
    const wire = provider.promptRequests().at(-1)!.body as { stream: boolean; messages: { role: string; content: unknown }[] }
    expect({ stream: wire.stream, text: wire.messages.findLast(row => row.role === "user")?.content })
      .toEqual({ stream: true, text: embedded })
  } finally {
    await Instance.disposeAll()
    await http.stop(true)
    await provider.server.stop(true)
  }
}, 90_000)

test("EN-03 initialization replays a completed command with readable project instructions", async () => {
  await using project = await memoryProject("en-init")
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await writeFile(path.join(project.path, "AGENTS.md"), "Use the project build commands.")
    const session = await Instance.provide({
      directory: project.path,
      fn: () => Session.create({ kind: "assistant", title: "Init replay" }),
    })
    const input = { messageID: Identifier.ascending("message"), ...model }
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await request(project.path, "POST", `/session/${session.id}/init`, input)
      expect(result).toEqual({ status: 200, body: true })
      conforms(doc, "session.init", result)
    }
    expect(provider.promptRequests().map(item => item.body)).toMatchObject([{ model: model.modelID, stream: true }])
  } finally {
    await provider.server.stop(true)
  }
}, 90_000)

test("EM-03 prompt and command enforce the attachment boundary in both directions and retain hook errors", async () => {
  await using a = await memoryProject("em-file-a")
  await using b = await memoryProject("em-file-b")
  const provider = startControlledStreamingProvider({ autoRelease: true })
  async function prepare(directory: string) {
    await writeControlledProject(directory, model, provider.apiURL)
    return Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ command: { report: { template: "Read the file." } } })
      const session = await Session.create({ kind: "assistant", title: "Boundary" })
      const file = await AttachmentStore.write(session.projectID, Buffer.from("report"), "text/plain", "report.txt")
      return { directory, session, file }
    } })
  }
  try {
    const left = await prepare(a.path)
    const right = await prepare(b.path)
    for (const [from, to] of [[left, right], [right, left]] as const) {
      for (const [route, id] of [["message", "session.prompt"], ["command", "session.command"]] as const) {
        const result = await request(to.directory, "POST", `/session/${to.session.id}/${route}`, {
          messageID: Identifier.ascending("message"),
          ...(route === "command" && { command: "report", arguments: "" }),
          parts: [{ type: "file", mime: from.file.mime, url: from.file.url }],
        })
        expect(result).toMatchObject({ status: 403, body: { name: "AttachmentProjectBoundaryError", data: {
          url: from.file.url, actualProjectID: from.session.projectID, expectedProjectID: to.session.projectID,
        } } })
        conforms(doc, id, result)
      }
    }
    const hookErrors = ["DeclarativeHookBlockedError", "RequestOriginForbiddenError"]
    expect(branches("session.shell", 403)).toEqual(hookErrors)
    expect(branches("session.init", 403)).toEqual(hookErrors)
    for (const id of ["session.prompt", "session.command"]) {
      expect(branches(id, 403)).toEqual(["AttachmentProjectBoundaryError", ...hookErrors])
    }
    await Instance.disposeAll()
    await writeFile(path.join(a.path, ".opencorvus", "hooks.json"), JSON.stringify({
      hooks: { UserPromptSubmit: [{ name: "review", command: `${JSON.stringify(process.execPath)} -e "process.exit(2)"` }] },
    }))
    await trustProjectHooks(a.path)
    const blocked = await request(a.path, "POST", `/session/${left.session.id}/message`, {
      messageID: Identifier.ascending("message"), parts: [{ type: "text", text: "Review the report" }],
    })
    expect(blocked).toMatchObject({ status: 403, body: {
      name: "DeclarativeHookBlockedError", data: { event: "UserPromptSubmit", causeClass: "policy" },
    } })
    conforms(doc, "session.prompt", blocked)
  } finally {
    await provider.server.stop(true)
    await resetHookProjects()
  }
}, 120_000)

test("EN-04 live stored config conflicts validate on runtime and catalog routes and corrected events open", async () => {
  await using project = await memoryProject("en-config")
  const canonical = ConfigPaths.projectFile(project.path)
  const misplaced = path.join(project.path, "opencorvus.json")
  await mkdir(path.dirname(canonical), { recursive: true })
  const configErrors = ["ConfigInvalidError", "ConfigJsonError", "NonCanonicalConfigFileError"]
  const routes = [
    ["GET", "/event", "event.subscribe"],
    ["POST", "/session", "session.create"],
    ["GET", "/mcp", "mcp.status"],
    ["GET", "/mcp/tools", "mcp.tools"],
    ["GET", "/expert-squad/catalog", "expertSquad.catalog"],
  ] as const
  const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
  for (const [name, file, content] of [
    ["ConfigInvalidError", canonical, '{"provider":{"en":{"options":{"timeout":30000}}}}'],
    ["ConfigJsonError", canonical, "{bad"],
    ["NonCanonicalConfigFileError", misplaced, "{}"],
  ] as const) {
    await writeFile(file, content)
    for (const [method, route, id] of routes) {
      const response = await Server.App().request(route, { method, headers, body: method === "POST" ? "{}" : undefined })
      expect(response.status, `${name} ${id}`).toBe(409)
      const body = await response.json()
      expect(body).toMatchObject({ name, data: file === canonical ? { path: file } : { canonical, conflicts: [file] } })
      conforms(doc, id, { status: response.status, body })
    }
    await rm(file)
    await Instance.disposeAll()
  }
  expect(branches("event.subscribe", 409)).toEqual(configErrors)
  expect(branches("skill.issues", 409)).toEqual(configErrors)
  for (const [id, specific] of [
    ["session.create", "MissionSessionAuthorityError"],
    ["session.command", "CommandProjectionChangedError"],
    ["mission.dispatch", "MissionDispatchDraftConflictError"],
    ["worktree.remove", "WorktreeUnmergedError"],
    ["project.worktree.remove", "WorktreeOccurrenceChangedError"],
  ] as const) {
    const names = branches(id, 409)
    expect(names).toEqual(expect.arrayContaining([...configErrors, specific]))
    expect(names).toEqual([...new Set(names)])
  }
  await writeFile(canonical, "{}")
  const events = await Server.App().request("/event", { headers })
  const stream = events.body!.getReader()
  try {
    expect(events.status).toBe(200)
    const first = new TextDecoder().decode((await stream.read()).value)
    expect(JSON.parse(first.split("data:")[1]!)).toMatchObject({ type: "server.connected" })
  } finally {
    await stream.cancel()
  }
}, 120_000)
