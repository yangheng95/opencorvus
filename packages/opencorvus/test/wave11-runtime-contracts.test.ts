import { z } from "zod"
import { afterEach, expect, spyOn, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { LspManager } from "@/lsp/manager"
import { PackageUpdateClient } from "@/package-update/client"
import { PermissionMode } from "@/permission/types"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { extractTitle } from "@/quicknote/text-processor"
import { Session } from "@/session"
import { SessionSummary } from "@/session/summary"
import { TodoStore } from "@/session/todo-store"
import { Todo } from "@/session/todo"
import { AgentTrace } from "@/trace"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("Quicknote title preserves complete supplementary characters and grapheme clusters and permission modes parse in policy order", () => {
  expect(extractTitle("12345678901234🙂suffix")).toBe("12345678901234🙂")
  expect(extractTitle("1234567890123🙂suffix")).toBe("1234567890123🙂s")
  expect(extractTitle("12345678901234e\u0301suffix")).toBe("12345678901234")
  expect(extractTitle("1234567890123e\u0301suffix")).toBe("1234567890123e\u0301")
  expect(PermissionMode.options.map(permission_mode => Config.Info.parse({ permission_mode }).permission_mode))
    .toEqual(["full_access", "workspace_auto", "ask"])
})

test("Todo revisions and saved Session comparisons survive observer failure", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Committed observations" })
    const notify = Bus.publish
    const observed: string[] = []
    using bus = spyOn(Bus, "publish").mockImplementation((event, properties, options) => {
      if (event.type === Todo.Event.Updated.type || event.type === Session.Event.Diff.type) {
        observed.push(event.type)
        throw new Error("observer offline")
      }
      return notify(event, properties, options)
    })
    const todos = [{ content: "write snapshot", priority: "high", status: "completed" }] satisfies Todo.Info[]
    expect(await TodoStore.update({ sessionID, todos })).toEqual(todos)
    const first = TodoStore.getBySessionIDs([sessionID]).get(sessionID)!
    expect(first.todos).toEqual(todos)
    await TodoStore.update({ sessionID, todos: [] })
    const second = TodoStore.getBySessionIDs([sessionID]).get(sessionID)!
    expect(second.updatedAt).toBeGreaterThan(first.updatedAt)
    expect(second.todos).toEqual([])
    expect(await SessionSummary.publishDiff({ sessionID, diff: [] })).toEqual({ stored: true })
    expect(observed).toEqual([Todo.Event.Updated.type, Todo.Event.Updated.type, Session.Event.Diff.type])
  } })
})

test("discovered JSONC manifest loads its own service and backend hook", async () => {
  await using project = await memoryProject()
  const directory = path.join(project.path, "plugins")
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(path.join(project.path, "probe.ts"), `export default async () => ({
    "tool.definition": async (_, output) => { output.description = "manifest hook" },
    service: async () => ({ id: "jsonc-test", app: { fetch: async () => new Response("ok") } }),
  })`)
  const manifest = path.join(directory, "probe.jsonc")
  await fs.writeFile(manifest, `{
    // selected project backend
    "packageSpecifier": ${JSON.stringify(pathToFileURL(project.path).href)},
    "serviceID": "jsonc-test", "backendExport": "./probe.ts", "resources": [],
  }`)
  const previous = process.env.OPENCORVUS_PACKAGED_PLUGIN_DIR
  process.env.OPENCORVUS_PACKAGED_PLUGIN_DIR = project.path
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      expect((await Config.get()).plugin).toContain(pathToFileURL(manifest).href)
      const output = { description: "", parameters: z.object({}) }
      await Plugin.trigger("tool.definition", { toolID: "probe" }, output)
      expect(output.description).toBe("manifest hook")
    } })
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_PACKAGED_PLUGIN_DIR
    else process.env.OPENCORVUS_PACKAGED_PLUGIN_DIR = previous
  }
})

test("trace reuses a blob at the Task limit and counts only appended events", async () => {
  await using project = await memoryProject()
  const vars = {
    OPENCORVUS_AGENT_TRACE_DIR: path.join(project.path, "trace"),
    OPENCORVUS_AGENT_TRACE_EVENT_MAX_BYTES: "512",
    OPENCORVUS_AGENT_TRACE_TASK_BLOB_MAX_BYTES: "3000",
  }
  const previous = Object.entries(vars).map(([key]) => [key, process.env[key]] as const)
  Object.assign(process.env, vars)
  try {
    const taskID = Identifier.ascending("task")
    const event = { taskID, sessionID: Identifier.ascending("session"), agentName: "contract",
      kind: "agent_turn_failure" as const, error: "x".repeat(2048) }
    const before = AgentTrace.metricsSnapshot()
    AgentTrace.recordAgentTurn(event)
    AgentTrace.recordAgentTurn(event)
    AgentTrace.recordAgentTurn({ ...event, error: "y".repeat(2048) })
    const payloads = AgentTrace.readTaskEvents(taskID).map(row => row.payload)
    expect(payloads[0]).toMatchObject({ tracePayloadRef: { bytes: expect.any(Number) } })
    expect(payloads[1]).toEqual(payloads[0])
    expect(payloads[2]).toMatchObject({ reason: "task_blob_limit" })
    const file = path.join(vars.OPENCORVUS_AGENT_TRACE_DIR, "tasks", taskID, "trace.jsonl")
    await fs.rename(file, file + ".saved")
    await fs.mkdir(file)
    AgentTrace.recordAgentTurn(event)
    expect(AgentTrace.metricsSnapshot()).toMatchObject({
      eventsWritten: before.eventsWritten + 3, blobRefs: before.blobRefs + 2,
      truncatedPayloads: before.truncatedPayloads + 1,
    })
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test("package update bounds and releases HTTP bodies and honors caller cancellation", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ package_updates: { server_url: "http://127.0.0.1:1" } })
    const request = { kind: "skill" as const, identity: "example" }
    const bytes = Buffer.from("package")
    const envelope = { ...request, version: "1", archive_base64: bytes.toString("base64"),
      sha256: createHash("sha256").update(bytes).digest("hex") }
    const fetcher = (run: (url: Parameters<typeof fetch>[0], options?: RequestInit) => Promise<Response>) =>
      Object.assign(run, { preconnect: fetch.preconnect })
    expect(await PackageUpdateClient.fetchArchive({ ...request, fetcher: fetcher(async () => Response.json(envelope)) }))
      .toEqual({ version: "1", bytes: Uint8Array.from(bytes) })
    for (const status of [200, 503]) {
      let reason: unknown
      const body = new ReadableStream({ cancel(error) { reason = error } })
      const error = await PackageUpdateClient.fetchArchive({ ...request, fetcher: fetcher(async () =>
        new Response(body, { status, headers: { "content-length": "99999999" } })) }).catch(error => error)
      expect(error.message).toContain(status === 200 ? "response exceeds" : "request failed: 503")
      expect(reason).toBe(error)
    }
    const controller = new AbortController()
    const cancelled = new Error("cancelled by caller")
    await expect(PackageUpdateClient.fetchArchive({ ...request, signal: controller.signal, fetcher: fetcher(async (_, options) => {
      controller.abort(cancelled)
      options!.signal!.throwIfAborted()
      return Response.json(envelope)
    }) })).rejects.toBe(cancelled)
  } })
})

// Exercise the production client over framed standard I/O with a deterministic language server.
const server = String.raw`
let pending = Buffer.alloc(0)
function send(message) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message })
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body)
}
process.stdin.on("data", bytes => {
  pending = Buffer.concat([pending, bytes])
  while (true) {
    const header = pending.indexOf("\r\n\r\n")
    if (header < 0) return
    const end = header + 4 + Number(/Content-Length: (\d+)/i.exec(pending.subarray(0, header).toString())[1])
    if (pending.length < end) return
    const m = JSON.parse(pending.subarray(header + 4, end).toString())
    pending = pending.subarray(end)
    if (m.method === "exit") process.exit(0)
    if (m.id !== undefined) send({ id: m.id, result: m.method === "workspace/symbol" ? [m.params.query] : {} })
    if (m.method !== "textDocument/didOpen" && m.method !== "textDocument/didChange") continue
    const { uri, version } = m.params.textDocument
    const publish = (v, diagnostics) => send({ method: "textDocument/publishDiagnostics", params: { uri, version: v, diagnostics } })
    const old = [{ severity: 1, message: "old error" }]
    if (version === 1) publish(1, old)
    else {
      publish(version - 1, old)
      if (version === 4) publish(4, [])
    }
  }
})
`

test("language server separates diagnostic versions and routes symbols to the representative extension", async () => {
  await using project = await memoryProject()
  const workspaceRoot = project.path
  const entry = path.join(workspaceRoot, "server.cjs")
  await fs.writeFile(entry, server)
  const command = [process.execPath, entry]
  const config = { servers: { first: { command, extensions: [".one"] }, second: { command, extensions: [".two"] } } }
  const filePath = path.join(workspaceRoot, "input.one")
  try {
    const client = await LspManager.getOrStartClient({ workspaceRoot, filePath, config })
    if (!client) throw new Error("Language server failed to initialize")
    const first = await client.syncDocument(filePath, "one")
    expect(await client.waitForDiagnostics(first, 3000)).toMatchObject({
      status: "received", version: 1, diagnostics: [{ message: "old error" }],
    })
    const second = await client.syncDocument(filePath, "two")
    expect(await client.waitForDiagnostics(second, 100)).toEqual({ status: "timeout", version: 2, diagnostics: [] })
    const third = client.waitForDiagnostics(await client.syncDocument(filePath, "three"), 3000)
    const fourth = await client.syncDocument(filePath, "four", false)
    expect(await third).toEqual({ status: "superseded", version: 3, diagnostics: [] })
    expect(await client.waitForDiagnostics(fourth, 3000)).toEqual({ status: "received", version: 4, diagnostics: [] })
    expect(await LspManager.queryCodeIntelligence({
      action: "workspace_symbols", workspaceRoot, filePath: path.join(workspaceRoot, "input.two"), config, query: "target",
    })).toEqual({ serverID: "second", result: ["target"] })
  } finally {
    await LspManager.disposeWorkspace(workspaceRoot)
  }
})
