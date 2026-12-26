import { LspManager } from "@/lsp/manager"
import { afterEach, expect, spyOn, test } from "bun:test"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Instance } from "@/project/instance"
import { Database } from "@/storage/db"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import type { Message } from "@/session/message"
import { skillExposure } from "@/rsi/skill-exposure"
import { projectMcpRuntimeNames } from "@/mcp/identity"
import { McpConfigSchema } from "@/config/mcp-schema"
import { McpRuntimeNameCollisionError } from "@/mcp/contracts"
import { redactRemoteUrlSummary } from "@/mcp/discovery-candidate"
import { computeWorktreeFileDigest } from "@/session/subagent-worktree-scan"
import { commitWorktreeChanges } from "@/session/subagent-apply"
import fs from "node:fs/promises"
import path from "node:path"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("only later completed dependencies in the loading worker's turn count toward exposure", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const root = await Session.create({ kind: "assistant" })
    const worker = await Session.create({ kind: "assistant", parentID: root.id })
    const sessions = [root.id, worker.id]
    const parts: Message.ToolPart[] = []
    const changes = { effectiveChangedAssets: [
      { kind: "skill", key: "skills/demo/SKILL.md", action: "modified", bytesDelta: 12 } as const,
    ] }
    const genome = { skills: new Map([["demo", { bundleKey: "bundle", requiredTools: ["read"] }]]) }
    const exposure = () => Database.use(db => skillExposure(db, changes, genome, sessions, parts))
    const turn = async (sessionID: string) => {
      const parentID = Identifier.ascending("message"), messageID = Identifier.ascending("message")
      const model = { providerID: "test", modelID: "test" }
      const time = { created: Date.now() }
      await Session.updateMessage({ sessionID, id: parentID, role: "user", author: "user", agent: "coding", time, model })
      await Session.updateMessage({
        ...model, id: messageID, parentID, sessionID, role: "assistant", agent: "coding", author: "agent",
        time, cost: 0, path: { cwd: project.path, root: project.path },
        tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      return async (name: string) => {
        const tool: Message.ToolPart = {
          sessionID, messageID, id: Identifier.ascending("part"), callID: Identifier.ascending("call"),
          tool: name, type: "tool",
          state: {
            status: "completed", input: {}, output: "done", title: name, time: { start: 10, end: 11 },
            metadata: name === "skill" ? { name: "demo", genomeBundle: "bundle", genomeRequirements: ["read"] } : {},
          },
        }
        await Session.persistCompletedToolResult({ tool })
        parts.unshift(tool)
        return tool.id
      }
    }
    const onWorker = await turn(worker.id)
    await onWorker("read")
    const load = await onWorker("skill")
    const onRoot = await turn(root.id)
    await onRoot("read")
    expect(exposure()).toMatchObject([{ load, uses: [], complete: false }])
    const qualifying = await onWorker("read")
    expect(exposure()).toMatchObject([{ load, uses: [qualifying], complete: true }])
  } })
})

test("the MCP projector keeps tuple identities distinct and registration binds the issuer", () => {
  expect(() => projectMcpRuntimeNames({
    ownerRef: "test", separator: "_", capabilities: [
      { serverID: "a:b", capabilityName: "c", value: 1 },
      { serverID: "a", capabilityName: "b:c", value: 2 },
    ],
  })).toThrow(McpRuntimeNameCollisionError)
  const endpoint = { type: "remote", transport: "sse", url: "https://example.org/mcp" }
  for (const oauth of [false, {}, { issuer: "https://accounts.example.org", clientId: "example" }]) {
    expect(McpConfigSchema.Mcp.parse({ ...endpoint, oauth })).toMatchObject({ ...endpoint, oauth })
  }
  expect(redactRemoteUrlSummary("https://example.org/mcp?example=parameter")).toBe(endpoint.url)
})

test("worktree mutations carry executable mode to changed and new files with a rewind receipt", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant" })
    const pending: Array<Parameters<typeof commitWorktreeChanges>[0][number]> = []
    for (const action of ["mode", "create", "replace"]) {
      const targetAbs = path.join(project.path, action)
      const sourceAbs = targetAbs + ".source"
      if (action !== "create") await fs.writeFile(targetAbs, "original", { mode: 0o644 })
      await fs.writeFile(sourceAbs, action === "mode" ? "original" : "updated", { mode: 0o755 })
      pending.push({
        targetAbs, sourceAbs, parentDigest: await computeWorktreeFileDigest(targetAbs),
        worktreeDigest: await computeWorktreeFileDigest(sourceAbs),
      })
    }
    const receipts = await commitWorktreeChanges(pending, {
      sessionID: session.id, messageID: Identifier.ascending("message"), signal: AbortSignal.timeout(10000),
    })
    expect(receipts.map(row => row.existedBefore)).toEqual([true, false, true])
    for (const entry of pending) {
      expect(await fs.readFile(entry.targetAbs, "utf8")).toBe(entry.targetAbs.endsWith("mode") ? "original" : "updated")
      if (process.platform !== "win32") expect((await fs.stat(entry.targetAbs)).mode & 0o111).toBe(0o111)
    }
    if (process.platform !== "win32") expect(receipts.map(row => row.executableAfter)).toEqual([true, true, true])
  } })
})

test("the language server idle sweep retries a failed physical retirement", async () => {
  await using project = await memoryProject()
  const server = `
    let frames = ""
    process.stdin.on("data", chunk => {
      frames += chunk.toString()
      for (;;) {
        const header = /^Content-Length: (\\d+)\\r\\n\\r\\n/i.exec(frames)
        if (!header || frames.length < header[0].length + Number(header[1])) return
        const end = header[0].length + Number(header[1])
        const { method, id } = JSON.parse(frames.slice(header[0].length, end))
        frames = frames.slice(end)
        if (method === "exit") process.exit(0)
        if (id === undefined) continue
        const body = JSON.stringify({ jsonrpc: "2.0", id, result: {} })
        process.stdout.write("Content-Length: " + body.length + "\\r\\n\\r\\n" + body)
      }
    })
  `
  const client = await LspManager.getOrStartClient({
    workspaceRoot: project.path, filePath: "example.test", config: { idle_timeout_ms: 200 },
    resolvedSpec: { id: "idle", command: [process.execPath, "-e", server], extensions: [".test"] },
  })
  if (!client) throw new Error("Expected the language server to initialize")
  const retired = Promise.withResolvers<void>()
  const dispose = client.dispose.bind(client)
  const attempts: string[] = []
  const retirement = spyOn(client, "dispose").mockImplementation(async () => {
    if (!attempts.length) {
      attempts.push("pending")
      throw new Error("Exit receipt pending")
    }
    await dispose()
    attempts.push("exited")
    retired.resolve()
  })
  try {
    await retired.promise
    expect({ attempts, closed: client.isClosed }).toEqual({ attempts: ["pending", "exited"], closed: true })
  } finally {
    retirement.mockRestore()
    await LspManager.disposeWorkspace(project.path)
  }
}, 15000)
