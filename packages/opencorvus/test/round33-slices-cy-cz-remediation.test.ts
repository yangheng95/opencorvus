import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import type { AgentSideConnection, SessionNotification } from "@agentclientprotocol/sdk"
import type { OpenCorvusClient, ToolPart } from "@opencorvus-ai/sdk"
import { AcpEvents } from "@/acp/agent-events"
import { ConfigPaths } from "@/config/paths"
import { Project } from "@/project/project"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Server } from "@/server/server"
import {
  projectRouteAllowsRegistration,
  projectRouteRequiresRegisteredProject,
} from "@/server/project-route-context"
import { REQUIRED_REQUEST_IDENTITY_EXTENSION } from "@/server/error-handler"
import {
  RSI_BUDGET_LIMIT_KEYS,
  RSI_BUDGET_MAX_USD,
  RSI_BUDGET_MIN_USD,
  validateExactRsiBudgetUsd,
} from "@/rsi/types"
import { createMcpSurface } from "@/tool/surface-mcp"
import { createToolExecutionSurface } from "@/tool/execution-surface"
import { MCP } from "@/mcp"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { requireFlatSdkRequestIdentityFromOpenApi } from "../../sdk/js/script/build"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

class ExposedAcpEvents extends AcpEvents {
  public async projectToolForTest(part: ToolPart, directory: string, replay = false) {
    await this.projectTool(part, directory, replay)
  }
}

describe("Round 33 Slice CY backend remediation contracts", () => {
  test("CY-01: MCP connection and OAuth control routes require an already-registered project and retain connections once opened", async () => {
    for (const [method, route] of [
      ["POST", "/mcp/connect"],
      ["POST", "/mcp/disconnect"],
      ["POST", "/mcp/auth"],
      ["POST", "/mcp/auth/callback"],
      ["POST", "/mcp/auth/authenticate"],
      ["DELETE", "/mcp/auth"],
    ] as const) {
      expect(projectRouteRequiresRegisteredProject(route, method)).toBe(true)
      expect(projectRouteAllowsRegistration(route, method)).toBe(false)
    }

    await using nongit = await memoryDirectory()
    let mcpHits = 0
    const peers = new Set<McpServer>()
    const listener = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        mcpHits += 1
        const server = new McpServer({ name: "cy01-http", version: "1.0.0" })
        peers.add(server)
        server.registerTool("ping_cy", {}, async () => ({ content: [{ type: "text", text: "pong" }] }))
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        })
        await server.connect(transport)
        return transport.handleRequest(req)
      },
    })

    try {
      const configPath = ConfigPaths.projectFile(nongit.path)
      await fs.mkdir(path.dirname(configPath), { recursive: true })
      await fs.writeFile(
        configPath,
        JSON.stringify({
          mcp: {
            cyhttp: {
              type: "remote",
              url: `${listener.url.origin}/mcp`,
              transport: "streamable-http",
              oauth: false,
            },
          },
        }),
      )

      const app = Server.App()
      const headers = { "x-opencorvus-directory": nongit.path, "content-type": "application/json" }

      for (const [method, route, body] of [
        ["POST", "/mcp/connect", { name: "cyhttp" }],
        ["POST", "/mcp/disconnect", { name: "cyhttp" }],
        ["POST", "/mcp/auth", { name: "cyhttp" }],
        ["POST", "/mcp/auth/authenticate", { name: "cyhttp" }],
        ["DELETE", "/mcp/auth", { name: "cyhttp" }],
      ] as const) {
        const res = await runOutsideInstanceContext(() =>
          app.request(route, { method, headers, body: JSON.stringify(body) }),
        )
        expect(res.status).toBe(404)
        expect(await res.json()).toMatchObject({
          name: "NotFoundError",
          data: { message: `Project not found: ${nongit.path}` },
        })
      }
      expect(mcpHits).toBe(0)
      expect(Project.findByRegisteredDirectory(nongit.path)).toBeUndefined()

      // Explicitly open/register the non-Git directory, then verify connect retains live tools.
      const openRes = await runOutsideInstanceContext(() => app.request("/project/current", { headers }))
      expect(openRes.status).toBe(200)
      expect(Project.findByRegisteredDirectory(nongit.path)).toBeDefined()

      const connectRes = await runOutsideInstanceContext(() =>
        app.request("/mcp/connect", { method: "POST", headers, body: JSON.stringify({ name: "cyhttp" }) }),
      )
      expect(connectRes.status).toBe(200)
      expect(await connectRes.json()).toBe(true)

      const statusRes = await runOutsideInstanceContext(() => app.request("/mcp", { headers }))
      expect(statusRes.status).toBe(200)
      expect(await statusRes.json()).toMatchObject({ cyhttp: { status: "connected" } })

      const toolsRes = await runOutsideInstanceContext(() => app.request("/mcp/tools", { headers }))
      expect(toolsRes.status).toBe(200)
      expect(await toolsRes.json()).toMatchObject({
        cyhttp: [{ name: "ping_cy" }],
      })
    } finally {
      await Instance.disposeAll()
      await Promise.all([...peers].map((peer) => peer.close()))
      await listener.stop(true)
    }
  }, 30_000)

  test("CY-02 & CY-05: ACP terminal updates map MCP is_error to failed and preserve stable tool titles across live and replay", async () => {
    const notifications: SessionNotification[] = []
    const controller = new AbortController()
    const connection = {
      signal: controller.signal,
      async sessionUpdate(payload: SessionNotification) {
        notifications.push(payload)
      },
    } as unknown as AgentSideConnection
    const sdk = {
      event: {
        async subscribe() {
          return {
            stream: (async function* () {
              await new Promise<void>((resolve) => {
                controller.signal.addEventListener("abort", () => resolve(), { once: true })
              })
            })(),
          }
        },
      },
    } as unknown as OpenCorvusClient

    const acp = new ExposedAcpEvents(connection, {
      sdk,
      defaultModel: { providerID: "mock", modelID: "fixture" },
    })

    try {
      const mcpErrorPart: ToolPart = {
        id: "prt_cy02_err",
        sessionID: "ses_cy02",
        messageID: "msg_cy02",
        type: "tool",
        callID: "call_cy_71",
        tool: "cywire_echo",
        state: {
          status: "completed",
          input: { label: "unavailable" },
          output: "http received unavailable",
          title: "",
          metadata: {
            mcp_tool_result: {
              is_error: true,
            },
          },
          time: { start: 1, end: 2 },
        },
      }
      const mcpOkPart: ToolPart = {
        id: "prt_cy02_ok",
        sessionID: "ses_cy02",
        messageID: "msg_cy02",
        type: "tool",
        callID: "call_cy_70",
        tool: "cywire_echo",
        state: {
          status: "completed",
          input: { label: "ok" },
          output: "http received ok",
          title: "cywire_echo",
          metadata: {
            mcp_tool_result: {
              is_error: false,
            },
          },
          time: { start: 1, end: 2 },
        },
      }

      // Live delivery
      await acp.projectToolForTest(mcpErrorPart, "D:/fake/project", false)
      await acp.projectToolForTest(mcpOkPart, "D:/fake/project", false)
      // Replay via session/load
      await acp.projectToolForTest(mcpErrorPart, "D:/fake/project", true)
      await acp.projectToolForTest(mcpOkPart, "D:/fake/project", true)

      const terminalUpdates = notifications
        .map((n) => n.update)
        .filter((u): u is Extract<SessionNotification["update"], { sessionUpdate: "tool_call_update" }> =>
          u.sessionUpdate === "tool_call_update",
        )

      expect(terminalUpdates).toHaveLength(4)
      expect(terminalUpdates[0]).toMatchObject({
        status: "failed",
        title: "cywire_echo",
        rawOutput: {
          output: "http received unavailable",
          metadata: { mcp_tool_result: { is_error: true } },
        },
      })
      expect(terminalUpdates[1]).toMatchObject({
        status: "completed",
        title: "cywire_echo",
      })
      expect(terminalUpdates[2]).toMatchObject({
        status: "failed",
        title: "cywire_echo",
      })
      expect(terminalUpdates[3]).toMatchObject({
        status: "completed",
        title: "cywire_echo",
      })
    } finally {
      controller.abort()
    }

    // Verify direct MCP tool materialization sets title to the registered tool key (not "").
    await using project = await memoryProject("cy05-mcp-title")
    const peers = new Set<McpServer>()
    const listener = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const server = new McpServer({ name: "cy05-wire", version: "1.0.0" })
        peers.add(server)
        server.registerTool("echo", {}, async () => ({
          content: [{ type: "text", text: "wire ok" }],
        }))
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        })
        await server.connect(transport)
        return transport.handleRequest(req)
      },
    })
    try {
      const configPath = ConfigPaths.projectFile(project.path)
      await fs.mkdir(path.dirname(configPath), { recursive: true })
      await fs.writeFile(
        configPath,
        JSON.stringify({
          mcp: {
            cywire: {
              type: "remote",
              url: `${listener.url.origin}/mcp`,
              transport: "streamable-http",
              oauth: false,
            },
          },
        }),
      )
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Instance.ensureRegistered()
          await MCP.connect("cywire")
          const session = await Session.create({ kind: "assistant", title: "CY05 Title" })
          const observed = await MCP.observedCatalogSnapshot(await (await import("@/config/config")).Config.get())
          const binding = observed.tool_bindings["cywire_echo"]
          expect(binding).toBeDefined()
          const rawTool = await MCP.exactCatalogTool({
            config: await (await import("@/config/config")).Config.get(),
            binding: binding!,
            processAuthority: MCP.hostProcessAuthority(project.path),
          })
          const messageID = Identifier.ascending("message")
          const toolPartID = Identifier.ascending("part")
          const tools: Record<string, any> = {}
          const surface = createMcpSurface(
            {
              session,
              processor: {
                message: { id: messageID } as any,
                registerMcpAppToolLifecycle: (_k: string, l: any) => l,
              } as any,
              config: await (await import("@/config/config")).Config.get(),
              model: { id: "fixture", providerID: "mock", api: { id: "fixture", npm: "@ai-sdk/openai-compatible" } } as any,
            } as any,
            true,
            { kind: "host", directory: project.path } as any,
            tools,
            new Map(),
            new Map(),
            () => createToolExecutionSurface({ toolIDs: ["cywire_echo"], permission: [{ permission: "*", pattern: "*", action: "allow" }] }),
            async (_key, _opts, args) => ({
              effectiveArgs: args,
              toolPart: { id: toolPartID } as any,
            }),
          )
          const prepared = surface.prepareMcpTool("cywire_echo", rawTool as any)
          expect(prepared).toBeDefined()
          const output = (await prepared!.tool.execute!(
            {},
            { toolCallId: "call_cy05", messages: [], abortSignal: new AbortController().signal },
          )) as { title?: string; output?: string }
          expect(output.title).toBe("cywire_echo")
          expect(output.output).toContain("wire ok")
        },
      })
    } finally {
      await Instance.disposeAll()
      await Promise.all([...peers].map((peer) => peer.close()))
      await listener.stop(true)
    }
  }, 30_000)

  test("CY-03: Continuous Goal and Session Provision expose required request-identity metadata in OpenAPI and enforce union types in SDK generation", async () => {
    await using project = await memoryProject("cy03-goal-identity")
    const app = Server.App()
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    expect((await runOutsideInstanceContext(() => app.request("/project/current", { headers }))).status).toBe(200)

    const docRes = await app.request("/doc")
    expect(docRes.status).toBe(200)
    const spec = (await docRes.json()) as {
      paths: Record<string, Record<string, Record<string, unknown>>>
    }

    for (const [routePath, method] of [
      ["/continuous-goal/{kind}/{ownerID}", "post"],
      ["/continuous-goal/{kind}/{ownerID}", "patch"],
      ["/session/provision", "post"],
    ] as const) {
      const op = spec.paths[routePath]?.[method]
      expect(op?.[REQUIRED_REQUEST_IDENTITY_EXTENSION]).toBe(true)
      const params = (op?.parameters ?? []) as Array<{ name?: string; in?: string }>
      const headerNames = params.filter((p) => p.in === "header").map((p) => p.name)
      expect(headerNames).toEqual(
        expect.arrayContaining(["x-opencorvus-request-id", "Idempotency-Key", "X-Request-Id"]),
      )
    }

    const sessionRes = await runOutsideInstanceContext(() =>
      app.request("/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "assistant", title: "CY03 Session" }),
      }),
    )
    expect(sessionRes.status).toBe(200)
    const session = (await sessionRes.json()) as { id: string }

    const missingCreate = await runOutsideInstanceContext(() =>
      app.request(`/continuous-goal/chat/${session.id}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ objective: "Require identity", turnBudget: 1 }),
      }),
    )
    expect(missingCreate.status).toBe(400)
    expect(JSON.stringify(await missingCreate.json())).toContain("x-opencorvus-request-id")

    const withHeader = await runOutsideInstanceContext(() =>
      app.request(`/continuous-goal/chat/${session.id}`, {
        method: "POST",
        headers: { ...headers, "X-Request-Id": "cy03-x-req-id" },
        body: JSON.stringify({ objective: "Header identity works", turnBudget: 1 }),
      }),
    )
    expect(withHeader.status).toBe(200)
    const goal = (await withHeader.json()) as { id: string; revision: string }

    const missingUpdate = await runOutsideInstanceContext(() =>
      app.request(`/continuous-goal/chat/${session.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          goalID: goal.id,
          expectedRevision: goal.revision,
          status: "paused",
          reason: "Missing identity",
        }),
      }),
    )
    expect(missingUpdate.status).toBe(400)
    expect(JSON.stringify(await missingUpdate.json())).toContain("Idempotency-Key")

    const missingProvision = await runOutsideInstanceContext(() =>
      app.request("/session/provision", {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "No id" }),
      }),
    )
    expect(missingProvision.status).toBe(400)
    expect(JSON.stringify(await missingProvision.json())).toContain("x-opencorvus-request-id")

    // Verify SDK generator post-pass tightens parameters with required union carriers.
    const tmpDir = path.join(project.path, ".tmp-sdk-cy03")
    await fs.mkdir(tmpDir, { recursive: true })
    const openapiFile = path.join(tmpDir, "openapi.json")
    const sdkFile = path.join(tmpDir, "sdk.gen.ts")
    await fs.writeFile(openapiFile, JSON.stringify(spec))
    await fs.writeFile(
      sdkFile,
      [
        "export class ContinuousGoal {",
        "  public create<ThrowOnError extends boolean = false>(",
        "    parameters: {",
        '      "x-opencorvus-request-id"?: string',
        '      "Idempotency-Key"?: string',
        '      "X-Request-Id"?: string',
        '      kind: "chat" | "task" | "mission"',
        "      ownerID: string",
        "      objective: string",
        "      requestID?: string",
        "    },",
        "    options?: Options<never, ThrowOnError>,",
        "  ) {",
        "    const params = buildClientParams([parameters], [{ args: [",
        '      { in: "headers", key: "x-opencorvus-request-id" },',
        '      { in: "headers", key: "Idempotency-Key" },',
        '      { in: "headers", key: "X-Request-Id" },',
        '      { in: "body", key: "requestID" },',
        "    ] }])",
        '    return client.post<R, E, ThrowOnError>({ url: "/continuous-goal/{kind}/{ownerID}", ...options, ...params })',
        "  }",
        "  public update<ThrowOnError extends boolean = false>(",
        "    parameters: {",
        '      "x-opencorvus-request-id"?: string',
        '      "Idempotency-Key"?: string',
        '      "X-Request-Id"?: string',
        '      kind: "chat" | "task" | "mission"',
        "      ownerID: string",
        "      requestID?: string",
        "    },",
        "    options?: Options<never, ThrowOnError>,",
        "  ) {",
        "    const params = buildClientParams([parameters], [{ args: [",
        '      { in: "headers", key: "x-opencorvus-request-id" },',
        '      { in: "headers", key: "Idempotency-Key" },',
        '      { in: "headers", key: "X-Request-Id" },',
        '      { in: "body", key: "requestID" },',
        "    ] }])",
        '    return client.patch<R, E, ThrowOnError>({ url: "/continuous-goal/{kind}/{ownerID}", ...options, ...params })',
        "  }",
        "}",
        "",
        "export class Session {",
        "  public provision<ThrowOnError extends boolean = false>(",
        "    parameters?: {",
        '      "x-opencorvus-request-id"?: string',
        '      "Idempotency-Key"?: string',
        '      "X-Request-Id"?: string',
        "      requestID?: string",
        "    },",
        "    options?: Options<never, ThrowOnError>,",
        "  ) {",
        "    const params = buildClientParams([parameters], [{ args: [",
        '      { in: "headers", key: "x-opencorvus-request-id" },',
        '      { in: "headers", key: "Idempotency-Key" },',
        '      { in: "headers", key: "X-Request-Id" },',
        '      { in: "body", key: "requestID" },',
        "    ] }])",
        '    return client.post<R, E, ThrowOnError>({ url: "/session/provision", ...options, ...params })',
        "  }",
        "}",
      ].join("\n"),
    )
    await requireFlatSdkRequestIdentityFromOpenApi({ openapiPath: openapiFile, sdkPath: sdkFile })
    const rewritten = await fs.readFile(sdkFile, "utf8")
    const expectedUnion =
      '({ requestID: string } | { "x-opencorvus-request-id": string } | { "Idempotency-Key": string } | { "X-Request-Id": string })'
    expect(rewritten.split(expectedUnion).length - 1).toBe(3)
    expect(rewritten).not.toContain("parameters?:")
  }, 30_000)

  test("CY-04: RSI budget validation distinguishes negative, above-max, and fractional microdollar inputs across domain and HTTP", async () => {
    expect(RSI_BUDGET_MIN_USD).toBe(0)
    expect(RSI_BUDGET_MAX_USD).toBe(100_000)
    expect([...RSI_BUDGET_LIMIT_KEYS]).toEqual([
      "dailyBudgetUsd",
      "operationLimitUsd",
      "planLimitUsd",
      "gatewayDailyLimitUsd",
    ])

    expect(validateExactRsiBudgetUsd("-1")).toEqual({
      ok: false,
      reason: "negative",
      message: "Budget limits must be at least 0 USD",
    })
    expect(validateExactRsiBudgetUsd("100001")).toEqual({
      ok: false,
      reason: "above_max",
      message: "Budget limits must be at most 100000 USD",
    })
    expect(validateExactRsiBudgetUsd("0.0000001")).toEqual({
      ok: false,
      reason: "precision",
      message: "Budget limits must be whole microdollars",
    })
    expect(validateExactRsiBudgetUsd("1.250001")).toEqual({
      ok: true,
      microUsd: 1_250_001,
    })

    await using project = await memoryProject("cy04-rsi-budget")
    const app = Server.App()
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    expect((await runOutsideInstanceContext(() => app.request("/project/current", { headers }))).status).toBe(200)

    const overviewRes = await runOutsideInstanceContext(() =>
      app.request("/gateway/rsi/overview?scope=project", { headers }),
    )
    expect(overviewRes.status).toBe(200)
    const overview = (await overviewRes.json()) as {
      project?: { projectID: string; deployment: Record<string, unknown> }
    }
    expect(overview.project?.projectID).toBeTruthy()
    expect(overview.project?.deployment).toBeDefined()

    const cases = [
      { value: "-1", expected: "dailyBudgetUsd: Budget limits must be at least 0 USD" },
      { value: "100001", expected: "dailyBudgetUsd: Budget limits must be at most 100000 USD" },
      { value: "0.0000001", expected: "dailyBudgetUsd: Budget limits must be whole microdollars" },
    ] as const

    for (const [index, entry] of cases.entries()) {
      const rawBody = JSON.stringify({
        scope: "project",
        projectID: overview.project!.projectID,
        expected: overview.project!.deployment,
        idempotencyKey: `cy04-case-${index}`,
        autoEvolveEnabled: false,
      }).replace(/\}$/, `,"dailyBudgetUsd":${entry.value}}`)

      const res = await runOutsideInstanceContext(() =>
        app.request("/gateway/rsi/policy", {
          method: "PATCH",
          headers,
          body: rawBody,
        }),
      )
      expect(res.status).toBe(400)
      const body = (await res.json()) as { error?: { code?: string; message?: string } }
      expect(body.error?.code).toBe("invalid_request")
      expect(body.error?.message).toBe(entry.expected)
    }
  }, 30_000)
})
