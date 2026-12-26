import { afterEach, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import { PassThrough } from "node:stream"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { ChannelCatalog } from "@opencorvus-ai/channel-config"
import type { OpenCorvusPluginManifest } from "@opencorvus-ai/plugin"
import { McpAppHostEvent, PtyOutputStreamEvent } from "@opencorvus-ai/transport-protocol"
import { Config } from "@/config/config"
import { Bus } from "@/bus"
import { GlobalBus } from "@/bus/global"
import { MCP } from "@/mcp"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { findAppVisibleTool } from "@/interactive-artifact/mcp-app-host"
import { collectMcpResourcePages } from "@/mcp/pagination"
import { SupervisedStdioClientTransport } from "@/mcp/stdio-transport"
import { shellCommandAnalysis, canonicalShellScope } from "@/permission/shell-scope"
import { Instance } from "@/project/instance"
import { readPtyBuffer } from "@/pty/host"
import { Question } from "@/question"
import { serverErrorResponse } from "@/server/error-handler"
import { QuestionRoutes } from "@/server/routes/question"
import { Session } from "@/session"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { captureLaunchOutput, Shell } from "@/shell/shell"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const questions = [
  {
    header: "Target",
    question: "Choose one",
    custom: false,
    options: [{ value: "ok", label: "OK", description: "Confirm" }],
  },
]

test("Question retains an absolute deadline above the timer range and accepts a retry after a numbered 400", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Long deadline" })
      const previous = process.env.OPENCORVUS_QUESTION_TIMEOUT_MS
      const asked = Promise.withResolvers<Question.Request>()
      const unsubscribe = Bus.subscribe(Question.Event.Asked, (event) => asked.resolve(event.properties))
      try {
        for (const bad of ["0", "-3", "1.2", "Infinity", "12ms", "", "1e999"]) {
          process.env.OPENCORVUS_QUESTION_TIMEOUT_MS = bad
          await expect(Question.ask({ sessionID, questions })).rejects.toBeInstanceOf(RangeError)
        }
        const timeoutMs = 3_000_000_000
        process.env.OPENCORVUS_QUESTION_TIMEOUT_MS = String(timeoutMs)
        const answers = Question.ask({ sessionID, questions })
        const request = await asked.promise
        await Question.restore(request)
        await Bun.sleep(25)
        expect((await Question.list()).find((q) => q.id === request.id)?.expiry).toEqual({
          origin: "deadline",
          timeoutMs,
          timeExpires: request.timeCreated + timeoutMs,
        })
        const app = new Hono().onError(serverErrorResponse).route("/question", QuestionRoutes())
        const reply = (value: string) =>
          app.request(`/question/${request.id}/reply`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ answers: [[value]] }),
          })
        const invalid = await reply("unavailable")
        expect(invalid.status).toBe(400)
        expect(await invalid.json()).toMatchObject({
          name: "QuestionAnswerValidationError",
          data: { questionNumber: 1, reason: 'references unavailable option "unavailable"' },
        })
        expect((await reply("ok")).status).toBe(200)
        expect(await answers).toEqual([["ok"]])
        const timeExpires = Date.now() - 5_000
        const settled = await Question.ask({
          sessionID,
          questions,
          timeCreated: timeExpires - 1000,
          expiry: { origin: "deadline", timeoutMs: 1000, timeExpires },
        }).catch((error) => error)
        expect(settled).toBeInstanceOf(Question.ExpiredError)
        expect(settled.timeExpires).toBe(timeExpires)
        expect(settled.timeResolved).toBeGreaterThan(timeExpires)
      } finally {
        unsubscribe()
        if (previous === undefined) delete process.env.OPENCORVUS_QUESTION_TIMEOUT_MS
        else process.env.OPENCORVUS_QUESTION_TIMEOUT_MS = previous
      }
    },
  })
})

test("scoped stdio notifications publish the logical server and atomically replace inventory and bindings", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const sessionID = "ses_wave22"
      const serverID = "calendar"
      const script = `
      import readline from "node:readline"
      import fs from "node:fs"
      let version = "before"
      const send = message => console.log(JSON.stringify({jsonrpc:"2.0", ...message}))
      const timer = setInterval(() => {
        if (!fs.existsSync("refresh.catalog")) return
        clearInterval(timer)
        version = "after"
        for (const kind of ["tools","prompts","resources"]) send({method:"notifications/"+kind+"/list_changed"})
      }, 15)
      const lines = readline.createInterface({input:process.stdin})
      lines.on("close", () => clearInterval(timer))
      lines.on("line", line => {
        const {method,id} = JSON.parse(line)
        if (id === undefined) return
        const result = {
          initialize: {protocolVersion:"2025-06-18",serverInfo:{name:"wave",version:"1"},
            capabilities:{tools:{listChanged:true},prompts:{listChanged:true},resources:{listChanged:true}}},
          "tools/list": { tools: [{name:version,inputSchema:{type:"object"}}] },
          "prompts/list": { prompts: [{name:version}] },
          "resources/list": { resources: ["a","b"].map(key=>({uri:"ui://"+version+"/"+key,name:"Panel"})) },
        }[method]
        send({id,result})
      })
    `
      const config = {
        ...(await Config.get()),
        mcp: { [serverID]: { type: "local" as const, command: [process.execPath, "-e", script] } },
      }
      await Config.updateProjectPatch({ mcp: config.mcp })
      const events = new Map<string, string>()
      const changed = Promise.withResolvers<void>()
      const kinds = [MCP.ToolsChanged.type, MCP.PromptsChanged.type, MCP.ResourcesChanged.type]
      const listener = ({ payload }: { payload: { type: string; properties: Record<string, unknown> } }) => {
        if (typeof payload.properties.server === "string" && kinds.some((type) => type === payload.type)) events.set(payload.type, payload.properties.server)
        if (events.size === kinds.length) changed.resolve()
      }
      GlobalBus.on("event", listener)
      try {
        await HostSessionMcpRuntime.prepareCatalog(config, sessionID, [serverID])
        const initial = HostSessionMcpRuntime.catalogSnapshots(sessionID)[0]!
        expect(initial.tool_ids).toEqual(["calendar_before"])
        await writeFile(path.join(project.path, "refresh.catalog"), "refresh")
        await ProcessSupervisor.awaitWithTimeout(changed.promise, 10_000, "missing scoped catalog notification")
        expect(kinds.map((kind) => events.get(kind))).toEqual([serverID, serverID, serverID])
        const current = HostSessionMcpRuntime.catalogSnapshots(sessionID)[0]!
        const entry = current.owner.entries[0]!
        expect(entry.inventory_revision).toBe(entry.inventory.inventory_revision)
        expect(entry.inventory.tool_definitions.map((t) => t.name)).toEqual(["after"])
        expect(current.tool_ids).toEqual(["calendar_after"])
        expect(Object.keys(current.prompt_bindings)).toEqual(["calendar_after"])
        expect(Object.values(current.resource_bindings).map((r) => [r.capability_name, r.uri])).toEqual([
          ["Panel", "ui://after/a"],
          ["Panel", "ui://after/b"],
        ])
        expect(initial.owner.entries[0]!.inventory.tool_definitions[0]!.name).toBe("before")
      } finally {
        GlobalBus.off("event", listener)
        await HostSessionMcpRuntime.dispose(sessionID)
      }
    },
  })
})

test("shared paging reads page 101 with timeout and propagates cancellation through an outstanding request", async () => {
  const owner = new AbortController()
  const tool = await findAppVisibleTool(
    {
      async listTools(params, options) {
        const page = Number(params?.cursor ?? 1)
        if (page === 101) {
          expect(options?.timeout).toBe(2500)
          expect(options?.signal).toBe(owner.signal)
          return { tools: [{ name: "last", inputSchema: { type: "object" as const } }] }
        }
        return { tools: [], nextCursor: String(page + 1) }
      },
    },
    2500,
    "last",
    owner.signal,
  )
  expect(tool.name).toBe("last")
  const pending = collectMcpResourcePages(
    {
      listResources: async (_, options) => {
        expect(options?.signal).toBe(owner.signal)
        return new Promise<never>(() => {})
      },
    },
    2500,
    owner.signal,
  )
  owner.abort(new Error("cancel inventory"))
  await expect(pending).rejects.toThrow("cancel inventory")
  await expect(
    collectMcpResourcePages(
      {
        listResources: async () => ({
          resources: [
            { name: "first", uri: "ui://a" },
            { name: "second", uri: "ui://a" },
          ],
        }),
      },
      2500,
    ),
  ).rejects.toThrow("repeats resource capability")
})

test("an SSE endpoint that never announces its message endpoint reaches the connection deadline", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": waiting\n\n"))
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      )
    },
  })
  try {
    const cwd = process.cwd()
    const pending = MCP.inspectScopedCapabilitySnapshot({
      key: "waiting",
      cwd,
      processAuthority: MCP.hostProcessAuthority(cwd),
      mcp: { type: "remote", transport: "sse", oauth: false, url: String(server.url), timeout: 150 },
    })
    await expect(ProcessSupervisor.awaitWithTimeout(pending, 5000, "connection hung")).rejects.toThrow(
      "establishment timed out",
    )
  } finally {
    await server.stop(true)
  }
})

test("stdio retries an unsettled process cleanup and shares each in-flight close", async () => {
  const transport = new SupervisedStdioClientTransport(
    {
      command: process.execPath,
      args: ["-e", "process.stdin.resume()"],
    },
    MCP.hostProcessAuthority(process.cwd()),
  )
  await transport.start()
  const dispose = spyOn(ProcessSupervisor, "disposeAndWaitForExit").mockRejectedValueOnce(new Error("cleanup pending"))
  try {
    await expect(transport.close()).rejects.toThrow("cleanup pending")
    await Promise.all([transport.close(), transport.close()])
    expect(dispose).toHaveBeenCalledTimes(2)
  } finally {
    dispose.mockRestore()
    await transport.close()
  }
})

test.each(["stop", "exit"])(
  "a persistent shell %s reports cleanup failure and a verified retry settles that shell",
  async (action) => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Shell cleanup" })
        let attempts = 0
        const command = PersistentShellRegistry.execute({
          sessionID,
          shellID: "worker",
          command: action === "exit" ? "exit 0" : "echo ready",
          timeoutMs: 15000,
          abort: new AbortController().signal,
          spawnInput: {
            shell: Shell.preferred(),
            cwd: project.path,
            env: process.env,
            spawn: (options) => ProcessSupervisor.spawnHostShell(options),
            async closeResources() {
              if (++attempts === 1) throw new Error("lease release failed")
            },
          },
        })
        const settlement =
          action === "exit" ? command : command.then(() => PersistentShellRegistry.stop(sessionID, "worker"))
        await expect(settlement).rejects.toMatchObject({
          name: "AggregateError",
          errors: [expect.objectContaining({ message: "lease release failed" })],
        })
        expect(await PersistentShellRegistry.stop(sessionID, "worker")).toBe("worker")
        expect(attempts).toBe(2)
      },
    })
  },
)

test("startup capture keeps a bounded prefix and leaves both pipes flowing", () => {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const capture = captureLaunchOutput({ stdout, stderr })
  stdout.write("a".repeat(1800))
  stderr.write("b".repeat(500_000))
  expect(capture.finish()).toBe("a".repeat(1800) + "b".repeat(200))
  expect([stdout.readableFlowing, stderr.readableFlowing]).toEqual([true, true])
})

test("PTY reports process exit separately from stream closure and preserves UTF-16 cursor boundaries", () => {
  for (const event of [
    { type: "exit", exitCode: 3 },
    { type: "exit", exitCode: null },
    { type: "close", code: 1000, reason: "done" },
  ] as const) {
    expect(PtyOutputStreamEvent.parse(event)).toEqual(event)
  }
  expect(readPtyBuffer({ buffer: "a🚀b", bufferCursor: 20, cursor: 24 }, 22)).toEqual({
    from: 23,
    data: "b",
    cursor: 24,
    truncated: false,
  })
})

test("MCP App event identities are specific to their event type", () => {
  expect(McpAppHostEvent.parse({ type: "mcp-app.connected" })).toEqual({ type: "mcp-app.connected" })
  expect(McpAppHostEvent.parse({ type: "tools/list_changed", serverID: "alpha" })).toMatchObject({ serverID: "alpha" })
  for (const [type, field] of [
    ["mcp-app.lifecycle_changed", "artifactID"],
    ["resources/list_changed", "serverID"],
  ] as const) {
    const parsed = McpAppHostEvent.safeParse({ type })
    expect(parsed.error?.issues[0]).toMatchObject({ code: "invalid_type", path: [field] })
  }
  expect(McpAppHostEvent.safeParse({ type: "mcp-app.heartbeat", artifactID: "extra" }).error?.issues[0]?.code).toBe(
    "unrecognized_keys",
  )
})

test("shell analysis is immutable and shared by canonical permission scope and execution", async () => {
  const command = "echo ready > output.txt"
  const shell = "/bin/bash"
  const analysis = await shellCommandAnalysis(command, { shell })
  const scope = await canonicalShellScope({ command, shell, workingDirectory: process.cwd() })
  expect(await shellCommandAnalysis(command, { shell })).toBe(analysis)
  expect(Object.isFrozen(analysis.invocations[0]!.arguments)).toBe(true)
  expect(scope.safety_tier).toBe(analysis.safetyTier)
  expect(analysis.fileWriteRedirectTargets).toEqual(["output.txt"])
})

test("native channels link to product tutorials and a backend-only manifest is valid", () => {
  const ids = [
    "slack",
    "telegram",
    "discord",
    "feishu",
    "whatsapp",
    "googlechat",
    "msteams",
    "line",
    "matrix",
    "mattermost",
    "signal",
  ]
  expect(ChannelCatalog.filter((c) => ids.includes(c.id)).map((c) => c.docsUrl)).toEqual(
    ids.map((id) => `https://opencorvus.com/channels/${id}/`),
  )
  const plugin: OpenCorvusPluginManifest = {
    packageSpecifier: "calendar",
    serviceID: "calendar",
    backendExport: "./service.ts",
    resources: [],
  }
  expect(plugin.backendExport).toBe("./service.ts")
})
