import { describe, expect, test } from "bun:test"
import http from "node:http"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { randomUUID } from "node:crypto"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { Instance } from "../src/project/instance"
import { MCP } from "../src/mcp"
import { Session } from "../src/session"
import { SessionShell } from "../src/session/shell-exec"
import { SessionRewind } from "../src/session/rewind"
import { Identifier } from "../src/id/id"
import { registeredCommandNames } from "../src/cli/command-info"
import { tmpdir } from "./fixture/fixture"

async function startStreamableMcpServer(port = 0) {
  const sessions = new Map<string, StreamableHTTPServerTransport>()
  const sockets = new Set<import("node:net").Socket>()
  const makeServer = () => {
    const server = new Server({ name: "ca-test-mcp", version: "1.0.0" }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "echo",
          description: "Echo input",
          inputSchema: { type: "object", properties: { value: { type: "string" } } },
        },
      ],
    }))
    server.setRequestHandler(CallToolRequestSchema, async (req) => ({
      content: [{ type: "text", text: `echo:${String((req.params.arguments as { value?: unknown } | undefined)?.value ?? "")}` }],
    }))
    return server
  }
  const server = http.createServer(async (req, res) => {
    try {
      let raw = ""
      if (req.method === "POST") {
        for await (const chunk of req) raw += chunk
      }
      const body = raw ? JSON.parse(raw) : undefined
      const sessionId = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : undefined
      let transport = sessionId ? sessions.get(sessionId) : undefined
      if (!transport && body?.method === "initialize") {
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          onsessioninitialized: (id) => {
            sessions.set(id, transport!)
          },
        })
        await makeServer().connect(transport)
      }
      if (!transport) {
        res.writeHead(404)
        res.end()
        return
      }
      await transport.handleRequest(req, res, body)
    } catch {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })
  server.on("connection", (socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  const actualPort = typeof address === "object" && address ? address.port : port
  const close = async () => {
    for (const transport of sessions.values()) {
      await transport.close().catch(() => {})
    }
    sessions.clear()
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return { port: actualPort, url: `http://127.0.0.1:${actualPort}/mcp`, close }
}

describe("Harness Slices CA & CB remediation contracts", () => {
  test("CA-01: explicit MCP.connect probes warm connection liveness and fails when remote is offline", async () => {
    const remote1 = await startStreamableMcpServer(0)
    let remote2: Awaited<ReturnType<typeof startStreamableMcpServer>> | undefined
    try {
      await using tmp = await tmpdir({
        git: true,
        config: {
          mcp: {
            webca: {
              type: "remote",
              transport: "streamable-http",
              url: remote1.url,
              oauth: false,
              timeout: 2000,
            },
          },
        },
      })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          await MCP.connect("webca")
          expect((await MCP.status()).webca?.status).toBe("connected")
          expect((await MCP.discoveredTools()).webca?.map((t) => t.name)).toContain("echo")

          // Stop remote MCP endpoint while connection entry is cached warm.
          await remote1.close()

          let connectError: unknown
          try {
            await MCP.connect("webca")
          } catch (error) {
            connectError = error
          }
          expect(connectError).toBeInstanceOf(MCP.ConnectionFailedError)
          expect((await MCP.status()).webca?.status).toBe("failed")
          expect((await MCP.discoveredTools()).webca ?? []).toEqual([])

          // Restart remote MCP endpoint on the same port and reconnect cleanly.
          remote2 = await startStreamableMcpServer(remote1.port)
          await MCP.connect("webca")
          expect((await MCP.status()).webca?.status).toBe("connected")
          expect((await MCP.discoveredTools()).webca?.map((t) => t.name)).toContain("echo")
        },
      })
    } finally {
      await remote1.close().catch(() => {})
      await remote2?.close().catch(() => {})
    }
  })

  test("CA-02: direct SessionShell.shell publishes uncheckpointed snapshot patch disclosed by SessionRewind.preview", async () => {
    await using tmp = await tmpdir({
      git: true,
      config: { snapshot: true },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CA-02 Shell Rewind" })
        const anchorUserMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "coding",
          model: { providerID: "openai", modelID: "gpt-4o" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: anchorUserMsg.id,
          type: "text",
          text: "Baseline turn before direct shell mutation",
        })

        const shellResult = await SessionShell.shell({
          sessionID: session.id,
          agent: "coding",
          command: "node -e \"require('fs').writeFileSync('direct-ca.txt', 'hello from direct shell\\n')\"",
          model: { providerID: "openai", modelID: "gpt-4o" },
        })
        const patchPart = shellResult.parts.find((part) => part.type === "patch")
        expect(patchPart?.type).toBe("patch")
        if (patchPart?.type === "patch") {
          expect(patchPart.files).toEqual([])
          expect(patchPart.uncheckpointedFiles).toContain("direct-ca.txt")
        }

        const preview = await SessionRewind.preview(session.id, anchorUserMsg.id)
        expect(preview.completeness).toBe("partial")
        expect(preview.uncheckpointedFiles).toContain("direct-ca.txt")
      },
    })
  })

  test("CA-04: ACP client keeps question tool unavailable even when OPENCORVUS_ENABLE_QUESTION_TOOL=1", async () => {
    const pkgDir = path.resolve(import.meta.dir, "..")
    const runProbe = async (envPatch: Record<string, string>) => {
      const proc = Bun.spawn(
        [
          process.execPath,
          "-e",
          'import { builtInToolProviderState } from "./src/tool/global-tools.ts"; console.log(builtInToolProviderState("question"));',
        ],
        {
          cwd: pkgDir,
          env: { ...process.env, ...envPatch },
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      const stdout = await new Response(proc.stdout).text()
      const exitCode = await proc.exited
      expect(exitCode).toBe(0)
      return stdout.trim()
    }

    expect(await runProbe({ OPENCORVUS_CLIENT: "acp", OPENCORVUS_ENABLE_QUESTION_TOOL: "1" })).toBe("unavailable")
    expect(await runProbe({ OPENCORVUS_CLIENT: "cli", OPENCORVUS_ENABLE_QUESTION_TOOL: "0" })).toBe("available")
    expect(await runProbe({ OPENCORVUS_CLIENT: "headless", OPENCORVUS_ENABLE_QUESTION_TOOL: "1" })).toBe("available")
  })

  test("CA-05: top-level skill list command is registered and outputs JSON catalog without ghost registration", async () => {
    expect(registeredCommandNames()).toContain("skill")
    const pkgDir = path.resolve(import.meta.dir, "..")
    const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), "oc-ca05-home-"))
    const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-ca05-ws-"))
    try {
      const skillDir = path.join(workspaceDir, ".opencorvus", "skills", "ca-sample-skill")
      await fs.mkdir(skillDir, { recursive: true })
      await fs.writeFile(
        path.join(skillDir, "SKILL.md"),
        "---\nname: ca-sample-skill\ndescription: Sample workspace skill for CA-05\n---\n# CA Sample Skill\n",
        "utf8",
      )

      const proc = Bun.spawn(
        [process.execPath, "run", "src/index.ts", "skill", "list", "--dir", workspaceDir, "--format", "json"],
        {
          cwd: pkgDir,
          env: {
            ...process.env,
            OPENCORVUS_HOME: isolatedHome,
            OPENCORVUS_TEST_ISOLATED: "1",
            OPENCORVUS_DISABLE_EXTERNAL_SKILLS: "1",
            OPENCORVUS_DISABLE_CLAUDE_CODE: "1",
            OPENCORVUS_DISABLE_AUTOUPDATE: "1",
            OPENCORVUS_DISABLE_TELEMETRY: "1",
            OPENCORVUS_DISABLE_DEFAULT_PLUGINS: "1",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ])
      expect(exitCode, stderr).toBe(0)
      const parsed = JSON.parse(stdout) as Array<{ name: string; description: string }>
      expect(Array.isArray(parsed)).toBe(true)
      expect(parsed.some((entry) => entry.name === "ca-sample-skill")).toBe(true)
    } finally {
      await fs.rm(isolatedHome, { recursive: true, force: true }).catch(() => {})
      await fs.rm(workspaceDir, { recursive: true, force: true }).catch(() => {})
    }
  })
})
