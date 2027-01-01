import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { MCP } from "@/mcp"
import { McpAuth } from "@/mcp/auth"
import { McpOAuthProvider } from "@/mcp/oauth-provider"
import { PermissionAuthority } from "@/permission/authority"
import { Session } from "@/session"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { Instance } from "@/project/instance"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function waitForDisconnected(owner: MCP.ScopedConnectionOwner, serverID: string) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const entry = owner.catalogSnapshot().entries.find((candidate) => candidate.server_id === serverID)
    if (entry?.status.status === "disconnected") return
    await Bun.sleep(10)
  }
  throw new Error(`Scoped MCP owner did not observe ${serverID} disconnect`)
}

describe("scoped MCP connection owner recovery", () => {
  test("reconnects the next inventory occurrence after its retained transport closes unexpectedly", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const launches = path.join(project.path, "scoped-owner-launches.log")
        const fixture = path.join(project.path, "scoped-owner-recovery-fixture.mjs")
        await fs.writeFile(
          fixture,
          [
            'import fs from "node:fs";',
            'import readline from "node:readline";',
            'fs.appendFileSync(process.argv[2], `${process.pid}\\n`);',
            'const send = (value) => process.stdout.write(`${JSON.stringify(value)}\\n`);',
            'readline.createInterface({ input: process.stdin }).on("line", (line) => {',
            '  const request = JSON.parse(line);',
            '  if (request.method === "initialize") return send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "scoped-owner-recovery", version: "1" } } });',
            '  if (request.method === "tools/list") return send({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "status", description: "Read fixture status", inputSchema: { type: "object", properties: {}, additionalProperties: false } }] } });',
            '});',
          ].join("\n"),
          { flag: "wx" },
        )
        const owner = MCP.createScopedConnectionOwner("scoped-owner-recovery")
        const input = {
          key: "recovery-fixture",
          mcp: { type: "local" as const, command: [process.execPath, fixture, launches], timeout: 10_000 },
          cwd: project.path,
          connectionOwner: owner,
          connectionIdentity: "session:scoped-owner-recovery",
          processAuthority: MCP.hostProcessAuthority(project.path),
        }
        try {
          const initial = await MCP.inspectScopedCapabilities(input)
          expect(initial.tools).toEqual(["status"])
          const initialPid = Number((await fs.readFile(launches, "utf8")).trim())
          process.kill(initialPid)

          await waitForDisconnected(owner, input.key)
          const recovered = await MCP.inspectScopedCapabilities(input)
          const launchedPids = (await fs.readFile(launches, "utf8")).trim().split(/\r?\n/)

          expect(recovered.tools).toEqual(["status"])
          expect(new Set(launchedPids).size).toBe(2)
          expect(owner.catalogSnapshot().entries).toEqual([
            expect.objectContaining({ server_id: input.key, status: { status: "connected" } }),
          ])
        } finally {
          await owner.close()
        }
      },
    })
  }, 60_000)

  test("publishes failed status and recovers when a remote streamable-http MCP server stops and restarts across prepareCatalog turns", async () => {
    await using project = await memoryProject()
    const startRemoteMcp = (port: number) =>
      Bun.serve({
        hostname: "127.0.0.1",
        port,
        async fetch(request) {
          if (request.method !== "POST") return new Response(null, { status: 405 })
          const message = (await request.json()) as { id?: number | string; method?: string }
          if (message.method === "initialize") {
            return Response.json({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                protocolVersion: "2025-06-18",
                capabilities: { tools: {} },
                serverInfo: { name: "remote-http-recovery", version: "1" },
              },
            })
          }
          if (message.method === "notifications/initialized") {
            return new Response(null, { status: 202 })
          }
          if (message.method === "tools/list") {
            return Response.json({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                tools: [
                  {
                    name: "ping",
                    description: "Check remote server health",
                    inputSchema: { type: "object", properties: {}, additionalProperties: false },
                  },
                ],
              },
            })
          }
          return new Response(null, { status: 404 })
        },
      })

    let server: ReturnType<typeof startRemoteMcp> | undefined = startRemoteMcp(0)
    const port = server.port!
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const sessionID = "ses_remote_http_recovery"
          const config = Config.Info.parse({
            mcp: {
              remote_probe: {
                type: "remote",
                transport: "streamable-http",
                url: `http://127.0.0.1:${port}/mcp`,
                enabled: true,
                oauth: false,
                timeout: 5_000,
              },
            },
          })
          await Config.updateProjectPatch({ mcp: config.mcp })
          try {
            await MCP.connect("remote_probe")
            await HostSessionMcpRuntime.prepareCatalog(config, sessionID, ["remote_probe"])
            const turn1 = HostSessionMcpRuntime.catalogSnapshots(sessionID)[0]!
            expect(turn1.tool_ids).toEqual(["remote_probe_ping"])
            expect(turn1.owner.entries[0]?.status).toEqual({ status: "connected" })
            expect((await MCP.status()).remote_probe).toEqual({ status: "connected" })

            await server!.stop(true)
            server = undefined

            await HostSessionMcpRuntime.prepareCatalog(config, sessionID, ["remote_probe"])
            const turn2 = HostSessionMcpRuntime.catalogSnapshots(sessionID)[0]!
            expect(turn2.tool_ids).toEqual([])
            expect(turn2.owner.entries[0]?.status).toEqual(
              expect.objectContaining({ status: "failed", error: expect.any(String) }),
            )
            expect((await MCP.status()).remote_probe).toEqual({ status: "disconnected" })

            server = startRemoteMcp(port)
            await HostSessionMcpRuntime.prepareCatalog(config, sessionID, ["remote_probe"])
            const turn3 = HostSessionMcpRuntime.catalogSnapshots(sessionID)[0]!
            expect(turn3.tool_ids).toEqual(["remote_probe_ping"])
            expect(turn3.owner.entries[0]?.status).toEqual({ status: "connected" })
            expect((await MCP.status()).remote_probe).toEqual({ status: "connected" })
            expect((await MCP.discoveredTools()).remote_probe?.map(tool => tool.name)).toEqual(["ping"])
          } finally {
            await HostSessionMcpRuntime.dispose(sessionID)
          }
        },
      })
    } finally {
      await server?.stop(true)
    }
  }, 60_000)

  test("reconnects in the same inspection when a stateful remote streamable-http server expires its session", async () => {
    await using project = await memoryProject()
    let activeSession = "sess-epoch-1"
    let initializeCount = 0
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (request.method !== "POST") return new Response(null, { status: 405 })
        const message = (await request.json()) as { id?: number | string; method?: string }
        if (message.method === "initialize") {
          initializeCount++
          return Response.json(
            {
              jsonrpc: "2.0",
              id: message.id,
              result: {
                protocolVersion: "2025-06-18",
                capabilities: { tools: {} },
                serverInfo: { name: "stateful-http-recovery", version: "1" },
              },
            },
            { headers: { "mcp-session-id": activeSession } },
          )
        }
        if (request.headers.get("mcp-session-id") !== activeSession) {
          return new Response("Session not found", { status: 404 })
        }
        if (message.method === "notifications/initialized") {
          return new Response(null, { status: 202 })
        }
        if (message.method === "tools/list") {
          return Response.json({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              tools: [
                {
                  name: "ping",
                  description: "Verify stateful reconnect",
                  inputSchema: { type: "object", properties: {}, additionalProperties: false },
                },
              ],
            },
          })
        }
        return new Response(null, { status: 404 })
      },
    })
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const owner = MCP.createScopedConnectionOwner("stateful-http-owner-recovery")
          const input = {
            key: "stateful_probe",
            mcp: Config.Mcp.parse({
              type: "remote",
              transport: "streamable-http",
              url: `http://127.0.0.1:${server.port}/mcp`,
              enabled: true,
              oauth: false,
              timeout: 5_000,
            }),
            cwd: project.path,
            connectionOwner: owner,
            connectionIdentity: "session:stateful-http-owner-recovery",
            processAuthority: MCP.hostProcessAuthority(project.path),
          }
          try {
            const first = await MCP.inspectScopedCapabilities(input)
            expect(first.tools).toEqual(["ping"])
            expect(initializeCount).toBe(1)

            activeSession = "sess-epoch-2"
            const recovered = await MCP.inspectScopedCapabilities(input)
            expect(recovered.tools).toEqual(["ping"])
            expect(initializeCount).toBe(2)
            expect(owner.catalogSnapshot().entries).toEqual([
              expect.objectContaining({ server_id: input.key, status: { status: "connected" } }),
            ])
          } finally {
            await owner.close()
          }
        },
      })
    } finally {
      await server.stop(true)
    }
  }, 60_000)
})

test("project credentials follow the configured server through scoped and exact tool generations", async () => {
  await using project = await memoryProject()
  const token = crypto.randomUUID()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.method !== "POST") return new Response(null, { status: 405 })
      if (req.headers.get("authorization") !== `Bearer ${token}`) return new Response(null, { status: 401 })
      const { id, method } = await req.json() as { id: number; method: string }
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result })
      if (method === "initialize") {
        return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1" } })
      }
      if (method === "tools/list") {
        return reply({ tools: [{ name: req.headers.get("x-version") ?? "first", inputSchema: { type: "object" } }] })
      }
      if (method === "tools/call") {
        started.resolve()
        await release.promise
        return reply({ content: [{ type: "text", text: "authorized" }] })
      }
      return new Response(null, { status: 202 })
    },
  })
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mcp = {
          type: "remote" as const, transport: "streamable-http" as const,
          url: `http://127.0.0.1:${server.port}/mcp`, oauth: false as const, credential: { type: "bearer" as const },
        }
        await MCP.configure("probe", mcp, token)
        const config = await Config.get()
        const session = (await Session.create({ kind: "assistant", title: "Scoped project credentials" })).id
        const authority = MCP.hostProcessAuthority(Instance.directory)
        await HostSessionMcpRuntime.prepareCatalog(config, session, ["probe"])
        const scoped = await HostSessionMcpRuntime.exactTool(config, session, "probe_first")
        expect(MCP.toolAuthorityBinding(scoped)?.serverID).toBe("probe")
        const count = (await MCP.connectionStats()).remote
        const active = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id, sessionID: session, messageID: "msg_probe", toolCallID: "call_probe",
            providerKind: "mcp", providerID: "probe", providerDigest: "scoped-probe-v1", toolName: "first", args: {},
          },
          async () => scoped.execute!({}, { toolCallId: "call_probe", messages: [], context: {} }),
        )
        await Promise.race([started.promise, active])
        const rotation = Config.updateProjectPatch({ mcp: { probe: { ...mcp, headers: { "x-version": "second" } } } })
        release.resolve()
        expect(await active).toMatchObject({ content: [{ type: "text", text: "authorized" }] })
        await rotation
        await MCP.connect("probe")
        await HostSessionMcpRuntime.prepareCatalog(await Config.get(), session, ["probe"])
        const [current] = HostSessionMcpRuntime.catalogSnapshots(session)
        expect(current?.tool_ids).toEqual(["probe_second"])
        expect(current?.owner.entries).toHaveLength(1)
        expect((await MCP.connectionStats()).remote).toBe(count)
        await expect(MCP.exactToolAssertion(scoped)!()).rejects.toThrow("is closed")
        await HostSessionMcpRuntime.dispose(session)
        await Config.updateProjectPatchAtomic(() => ({ mcp: { probe: { ...mcp, headers: null } } }))

        const owner = MCP.createScopedConnectionOwner("default-tools")
        try {
          const scope = { key: "probe", mcp, cwd: Instance.directory, processAuthority: authority, connectionOwner: owner,
            connectionIdentity: "default/mcp/probe", toolName: "first" }
          const tool = await MCP.exactScopedTool({ ...scope, credentialAuthority: { kind: "project", serverID: "probe" } })
          expect(MCP.toolAuthorityBinding(tool)?.serverID).toBe("probe")
          await expect(MCP.exactScopedTool({ ...scope, credentialAuthority: { kind: "independent" } }))
            .rejects.toThrow("Independent MCP declarations require their own credentials")
        } finally {
          await owner.close()
        }
        await MCP.connect("probe")
        const binding = (await MCP.observedCatalogSnapshot(config)).tool_bindings.probe_first!
        const exact = await MCP.exactCatalogTool({ config, binding, processAuthority: authority })
        const check = MCP.exactToolAssertion(exact)!
        await check()
        await MCP.disconnect("probe")
        await MCP.connect("probe")
        await expect(check()).rejects.toBeInstanceOf(MCP.CatalogBindingStaleError)
        await expect(exact.execute!({}, { toolCallId: "stale", messages: [], context: {} })).rejects.toBeInstanceOf(MCP.CatalogBindingStaleError)

        const oauth = { issuer: new URL(mcp.url).origin, clientId: "test-client" }
        const secured = { type: "remote" as const, transport: mcp.transport, url: mcp.url, oauth }
        await Config.updateProjectPatchAtomic(() => ({ mcp: { secured } }))
        const key = McpAuth.scopedKey({ projectID: Instance.project.id, mcpName: "secured" })
        const identity = McpOAuthProvider.credentialIdentity(secured.url, oauth)
        const revision = await McpAuth.beginCredentialLease(key, secured.url, identity)
        await McpAuth.updateTokens(key, { issuer: oauth.issuer, accessToken: token }, secured.url, revision, identity)
        await HostSessionMcpRuntime.prepareCatalog(await Config.get(), session, ["secured"])
        expect(HostSessionMcpRuntime.catalogSnapshots(session)[0]?.tool_ids).toEqual(["secured_first"])
        await HostSessionMcpRuntime.dispose(session)
      },
    })
  } finally {
    release.resolve()
    server.stop(true)
  }
})

test("bounds empty MCP pages with distinct cursors", async () => {
  let pages = 0
  await expect(MCP.TestHooks.collectToolDefinitionPages(async () => ({ tools: [], nextCursor: String(++pages) })))
    .rejects.toThrow("128 page limit")
  expect(pages).toBe(128)
})

test("a transport failure on an OAuth-enabled server reports the transport diagnostic", async () => {
  await using project = await memoryProject()
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("unavailable", { status: 503 }) })
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      const remote = { type: "remote" as const, transport: "streamable-http" as const, url: `http://127.0.0.1:${server.port}/mcp` }
      await Config.updateProjectPatchAtomic(() => ({ mcp: { unavailable: remote } }))
      const result = await MCP.add("unavailable", remote)
      expect(result.status.unavailable).toMatchObject({ status: "failed", error: expect.stringContaining("Error POSTing to endpoint: unavailable") })
    } })
  } finally {
    server.stop(true)
  }
})
