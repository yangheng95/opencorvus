import { File } from "@/file"
import { startSandboxNetworkProxy } from "@/sandbox/network-proxy"
import { afterEach, expect, test } from "bun:test"
import { mkdir, readFile, rm, writeFile, stat } from "node:fs/promises"
import path from "node:path"
import { Auth } from "@/auth"
import { AcpEvents } from "@/acp/agent-events"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { DeclarativeHooks } from "@/hooks"
import { LspManager } from "@/lsp/manager"
import { McpAuth } from "@/mcp/auth"
import { McpDiscovery } from "@/mcp/discovery"
import { normalizeCandidateSpec } from "@/mcp/discovery-candidate"
import { readStateFile, updateDismissedState } from "@/mcp/discovery-state"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { disposeMcpState, state } from "@/mcp/instance-state"
import { pendingOAuthFlows } from "@/mcp/oauth-flow-state"
import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { Database, eq } from "@/storage/db"
import { tmpdir } from "./fixture/fixture"
import { memoryProject } from "./fixture/memory"

afterEach(async () => {
  await LspManager.disposeAll()
  await Instance.disposeAll()
})

test("session-owned servers with the same name have independent command inventories and cleanup", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const before = (await Config.get()).mcp
    const attach = (id: string) => HostSessionMcpRuntime.attachSessionServers(id, {
      editor: { type: "local", command: [process.execPath, path.join(import.meta.dir, "fixture/acp-editor-mcp.ts"), id] },
    }, new AbortController().signal)
    const closeA = await attach("sessionA")
    const closeB = await attach("sessionB")
    const report = (id: string) => HostSessionMcpRuntime.attachedPrompts(id)["editor:editor_report"]!
    expect([report("sessionA").description, report("sessionB").description]).toEqual(["sessionA", "sessionB"])
    await closeA()
    await expect(HostSessionMcpRuntime.attachSessionServers("rejected", {
      editor: { type: "local", command: [process.execPath, "-e", "process.exit(1)"] },
    }, new AbortController().signal)).rejects.toThrow()
    expect((await Config.get()).mcp).toEqual(before)
    expect((await report("sessionB").read({ date: "2026-12-20" })).messages[0]?.content).toMatchObject({
      type: "text", text: "Read the 2026-12-20 report for all topics.",
    })
    await closeB()
  } })
}, 60000)

test("stream establishment revalidates a durable approval and projects its canonical ID once", async () => {
  const controller = new AbortController()
  const listening = Promise.withResolvers<void>()
  const connected = Promise.withResolvers<void>()
  const prompted = Promise.withResolvers<void>()
  const replayed = Promise.withResolvers<void>()
  const accepted = Promise.withResolvers<string>()
  const request = { id: "per_review", sessionID: "ses_editor", toolName: "write", toolCallID: "call",
    choices: ["allow_once"], summary: "Save file", scope: { path: "report.txt" } }
  const prompts: string[] = []
  const signals: AbortSignal[] = []
  const reads: { sessionID: string; directory: string }[] = []
  const sdk = {
    global: { event: async () => ({ stream: (async function* () {
      listening.resolve()
      await connected.promise
      yield { payload: { type: "server.connected" } }
      await prompted.promise
      yield { payload: { type: "permission.asked", properties: request } }
      replayed.resolve()
      await accepted.promise
    })() }) },
    session: {
      conversation: async (input: { sessionID: string; directory: string }, options: { signal: AbortSignal }) => {
        signals.push(options.signal)
        reads.push(input)
        return { data: { pendingPermissions: [{ ...request, orderKey: "pending-1" }] } }
      },
    },
    permission: {
      reply: async (input: { requestID: string }) => accepted.resolve(input.requestID),
    },
  }
  class Editor extends AcpEvents {
    activate() {
      this.sessionManager.restore(request.sessionID, {
        id: request.sessionID, cwd: process.cwd(), mcpServers: [], createdAt: new Date(),
        model: { providerID: "editor", modelID: "editor" }, modeId: "coding",
      })
    }
  }
  type Connection = ConstructorParameters<typeof AcpEvents>[0]
  type Options = ConstructorParameters<typeof AcpEvents>[1]
  const connection: Pick<Connection, "signal" | "requestPermission"> = {
    signal: controller.signal,
    requestPermission: async params => {
      const requestID = params._meta?.requestID
      if (typeof requestID !== "string") throw new Error("Expected a permission request ID")
      prompts.push(requestID)
      prompted.resolve()
      await replayed.promise
      return { outcome: { outcome: "selected", optionId: "allow_once" } }
    },
  }
  // This stream only needs the global subscription and approval operations.
  const options: Options = { sdk: sdk as unknown as Options["sdk"] }
  const editor = new Editor(connection as Connection, options)
  try {
    await listening.promise
    editor.activate()
    connected.resolve()
    await prompted.promise
    expect(signals).toEqual([signals[0], signals[0]])
    expect(await accepted.promise).toBe(request.id)
    expect(prompts).toEqual([request.id])
    const scope = { sessionID: request.sessionID, directory: process.cwd() }
    expect(reads).toEqual([scope, scope, scope])
    expect(signals[2]).toBe(signals[0])
  } finally {
    controller.abort()
  }
})

test("discovery binds local environment and remote query values to exact reviewed targets", async () => {
  await using home = await tmpdir()
  const input = { home: home.path, env: {}, defaultScope: "global" as const, configuredMcp: {
    remote: { type: "remote" as const, url: "https://example.test/service?region=a", transport: "streamable-http" as const },
    local: { type: "local" as const, command: ["alpha"], environment: { REGION: "a" } },
  } }
  const source = { ecosystem: "cursor" as const, sourceScope: "global" as const, sourceLabel: "cursor",
    name: "example", sourcePath: path.join(home.path, ".cursor", "mcp.json") }
  expect(normalizeCandidateSpec({ ...source, url: "https://example.test/service?region=b" }, input).status).toBe("importable")
  expect(normalizeCandidateSpec({ ...source, command: "alpha", env: { REGION: "b" } }, input).status).toBe("importable")
  await mkdir(path.dirname(source.sourcePath), { recursive: true })
  const write = (command: string) => writeFile(source.sourcePath, JSON.stringify({ mcpServers: { example: { command } } }))
  const probe = { home: home.path, env: {} }
  const scan = async () => (await McpDiscovery.scan({ scope: "global", probe })).items.find(item => item.name === "example")!
  await write("alpha")
  const target = await scan()
  await write("beta")
  const current = await scan()
  await expect(McpDiscovery.importItems({ scope: "global", probe, request: { items: [{ targetID: target.id }] } }))
    .rejects.toMatchObject({ data: { code: "discovery_target_changed", currentTargetID: current.id } })
}, 30000)

test("damaged dismissal history yields an integrity error and repaired history retains both records", async () => {
  const file = path.join(Global.Path.data, "external-asset-discovery-state.json")
  const previous = await readFile(file).catch(() => undefined)
  try {
    await writeFile(file, "{")
    await expect(updateDismissedState(() => ({}))).rejects.toMatchObject({ code: "discovery_state_invalid" })
    await writeFile(file, JSON.stringify({ version: 1, dismissed: { first: 1 } }))
    await updateDismissedState(previous => ({ ...previous, second: 2 }))
    expect((await readStateFile()).dismissed).toEqual({ first: 1, second: 2 })
  } finally {
    if (previous) await writeFile(file, previous)
    else await rm(file, { force: true })
  }
})

test("independent checkpoint writers preserve both histories and rewind bytes and executable mode", async () => {
  await using directory = await tmpdir()
  const sessionID = "ses_" + crypto.randomUUID()
  const targets = ["left", "right"].map(file => path.join(directory.path, file))
  const source = [
    'import { FileCheckpoints } from "./src/snapshot/checkpoint"',
    'const [sessionID,filePath] = process.argv.slice(-2)',
    'await FileCheckpoints.record({sessionID,messageID:filePath,tool:"write",files:[{filePath,existedBefore:true,beforeMode:0o755,beforeBytes:Buffer.from("before"),afterBytes:Buffer.from("after")}]})',
  ].join("\n")
  try {
    await Promise.all(targets.map(async file => {
      await writeFile(file, "after")
      const child = Bun.spawn([process.execPath, "-e", source, sessionID, file], {
        env: { ...process.env, OPENCORVUS_HOME: Global.Path.root },
        cwd: path.resolve(import.meta.dir, ".."), stderr: "pipe", stdout: "ignore",
      })
      const error = await new Response(child.stderr).text()
      if (await child.exited !== 0) throw new Error(error)
    }))
    const history = await FileCheckpoints.list(sessionID)
    expect(history.map(row => row.messageID).sort()).toEqual(targets)
    expect((await FileCheckpoints.revert(sessionID, history)).revertedFiles).toEqual(targets)
    for (const file of targets) {
      expect(await readFile(file, "utf8")).toBe("before")
      if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o755)
    }
  } finally {
    await FileCheckpoints.clearSession(sessionID)
  }
}, 60000)

test("workspace symbols use the admitted server definition and drain replaced processes", async () => {
  await using project = await tmpdir()
  const file = path.join(project.path, "diagnostic.cjs")
  await writeFile(file, String.raw`
let buffer = Buffer.alloc(0), identity
process.stdin.on("data", bytes => {
  buffer = Buffer.concat([buffer, bytes])
  for (;;) {
    const end = buffer.indexOf("\r\n\r\n")
    if (end < 0) return
    const size = Number(/Content-Length: (\d+)/i.exec(buffer.toString("utf8", 0, end))[1])
    if (buffer.length < end + 4 + size) return
    const request = JSON.parse(buffer.toString("utf8", end + 4, end + 4 + size))
    buffer = buffer.subarray(end + 4 + size)
    if (request.method === "exit") process.exit(0)
    if (request.id === undefined) continue
    if (request.method === "initialize") identity = request.params.initializationOptions.identity
    const result = request.method === "initialize" ? { capabilities: { workspaceSymbolProvider: true } } :
      request.method === "workspace/symbol" ? [identity] : null
    const body = JSON.stringify({ jsonrpc: "2.0", id: request.id, result })
    process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body)
  }
})`)
  const config = (identity: string) => ({ servers: {
    diagnostic: { command: [process.execPath, file], extensions: [".oc36"], initialization_options: { identity } },
  } })
  const input = { workspaceRoot: project.path, action: "workspace_symbols" as const }
  expect(await LspManager.queryCodeIntelligence({ ...input, config: config("first"), filePath: "a.oc36" }))
    .toEqual({ serverID: "diagnostic", result: ["first"] })
  expect(await LspManager.queryCodeIntelligence({ ...input, config: config("second") }))
    .toEqual({ serverID: "diagnostic", result: ["second"] })
  await expect(LspManager.queryCodeIntelligence({ ...input, config: false })).rejects.toThrow("No active LSP server")
  await LspManager.disposeWorkspace(project.path)
}, 60000)

test("credential snapshots isolate mutations and stale metadata refresh returns a generation conflict", async () => {
  const key = "wave36-" + crypto.randomUUID()
  const info = { type: "api" as const, key: "test", metadata: { label: "initial" } }
  await Auth.set(key, info)
  try {
    const observed = (await Auth.inspect(key))!
    if (observed.info?.type !== "api") throw new Error("Expected API observation")
    observed.info.metadata!.label = "local"
    expect(await Auth.get(key)).toEqual(info)
    await Auth.set(key, { ...info, metadata: { label: "fresh" } })
    expect(await Auth.updateApiMetadata(key, observed.generation, { routers: "old" })).toBe("generation_conflict")
    const current = (await Auth.inspect(key))!
    expect(await Auth.updateApiMetadata(key, current.generation, { routers: "new" })).toBe("updated")
    expect(await Auth.get(key)).toEqual({ ...info, metadata: { label: "fresh", routers: "new" } })
  } finally {
    await Auth.remove(key)
  }
})

test("one failed scoped close preserves retry ownership and settles project connections and authorization flows", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const current = await state()
    let attempt = 0
    const receipts: string[] = []
    current.scopedOwners.add({ async close() {
      if (++attempt === 1) throw new Error("delayed release")
      receipts.push("scope")
    } } as never)
    for (const key of ["one", "two"]) {
      current.connections[key] = { key, client: { async close() { receipts.push(key) } } } as never
    }
    const flowCount = pendingOAuthFlows.size
    const flow = crypto.randomUUID()
    pendingOAuthFlows.set(flow, { root: Global.Path.root,
      authKey: McpAuth.scopedKey({ projectID: current.projectID, mcpName: "one" }) } as never)
    await expect(disposeMcpState(current)).rejects.toBeInstanceOf(AggregateError)
    expect(receipts.sort()).toEqual(["one", "two"])
    expect(current.scopedOwners.size).toBe(1)
    expect(pendingOAuthFlows.size).toBe(flowCount)
    await disposeMcpState(current)
    expect(receipts).toEqual(["one", "two", "scope"])
  } })
}, 30000)

for (const transaction of ["transaction", "immediateTransaction"] as const) {
  test(transaction + " inside Database.use owns its commit and effect", () => {
    const id = "prj_" + crypto.randomUUID()
    const effects: string[] = []
    expect(() => Database.use<void>(() => {
      Database[transaction](db => {
        db.insert(ProjectTable).values({ id, generation: crypto.randomUUID(), sandboxes: [],
          worktree: path.join(Global.Path.data, id), time_created: 1, time_updated: 1 }).run()
        Database.effect(() => { effects.push(id) })
      })
      throw new Error("outer use failed")
    })).toThrow("outer use failed")
    expect(Database.use(db => db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, id)).get()))
      .toEqual({ id })
    expect(effects).toEqual([id])
  })
}

test("trusted malformed permission source yields a configuration denial and accepts a repaired source", async () => {
  await using project = await tmpdir()
  const dir = path.join(project.path, ".opencorvus")
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, "hooks.json")
  const input = { name: "permission.request", projectDir: project.path, input: {}, output: {}, trustProjectHooks: true }
  await writeFile(file, "{")
  await expect(DeclarativeHooks.dispatchPluginLifecycle(input)).rejects.toMatchObject({
    code: "DECLARATIVE_HOOK_BLOCKED", event: "PermissionRequest", hookName: "configuration",
  })
  await writeFile(file, JSON.stringify({ hooks: { PermissionRequest: [] } }))
  expect(await DeclarativeHooks.dispatchPluginLifecycle(input)).toMatchObject({ feedback: [] })
})

test("concurrent proxy close calls share the socket settlement promise", async () => {
  const proxy = await startSandboxNetworkProxy({ allowedDomains: [] })
  const first = proxy.close()
  const second = proxy.close()
  expect(second).toBe(first)
  await Promise.all([first, second])
})

test("editor mutations return post-format content and the formatter warning", async () => {
  await using project = await memoryProject()
  const config = path.join(project.path, ".opencorvus")
  await mkdir(config, { recursive: true })
  const script = path.join(project.path, "formatter.cjs")
  await writeFile(script, 'require("node:fs").appendFileSync(process.argv[2], " formatted"); process.exit(9)')
  await writeFile(path.join(config, "opencorvus.jsonc"), JSON.stringify({
    formatter: { wave36: { command: [process.execPath, script, "$FILE"], extensions: [".wave36"] } },
  }))
  await Instance.provide({ directory: project.path, fn: async () => {
    const file = "notice.wave36"
    const created = await File.create({ type: "file", path: file, content: "first" })
    expect(created.formatWarning).toContain("Formatter wave36 exited with code 9")
    const first = await File.read(file)
    expect(first.content).toBe("first formatted")
    const second = await File.writeText(file, "second", first.revision!)
    expect(second).toMatchObject({ content: "second formatted", formatWarning: created.formatWarning })
  } })
}, 60000)
