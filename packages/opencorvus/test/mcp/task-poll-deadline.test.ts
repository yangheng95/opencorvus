import { expect, test } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { CallToolRequestSchema, GetTaskPayloadRequestSchema, GetTaskRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { PermissionAuthority } from "@/permission/authority"
import { callToolWithTaskRecovery } from "@/mcp/tool-binding"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

test("a task exceeding the total poll budget resumes its durable identity and delivers the verified result", async () => {
  await using project = await memoryProject()
  const [remote, local] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "caller", version: "1" })
  const server = new Server({ name: "counter", version: "1" }, {
    capabilities: { tools: {}, tasks: { requests: { tools: { call: {} } } } },
  })
  const task = {
    taskId: "counter-task", status: "working" as const, pollInterval: 15, ttl: null,
    createdAt: new Date().toISOString(), lastUpdatedAt: new Date().toISOString(),
  }
  let ready = false
  const calls: string[] = []
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{
    name: "counter", inputSchema: { type: "object" as const }, execution: { taskSupport: "required" as const },
  }] }))
  server.setRequestHandler(CallToolRequestSchema, async () => {
    calls.push("created")
    return { task }
  })
  server.setRequestHandler(GetTaskRequestSchema, async request => {
    calls.push(request.params.taskId)
    return { ...task, status: ready ? "completed" as const : "working" as const }
  })
  server.setRequestHandler(GetTaskPayloadRequestSchema, async request => ({
    content: [{ type: "text" as const, text: request.params.taskId }],
  }))
  try {
    await server.connect(remote)
    await client.connect(local)
    const [tool] = (await client.listTools()).tools
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Remote task" })
      const input = {
        projectID: Instance.project.id, sessionID: session.id, messageID: "msg_count", toolCallID: "call_count",
        providerKind: "mcp" as const, providerID: "counter", providerDigest: "counter-v1", toolName: tool.name, args: {},
      }
      const run = (timeout: number) => PermissionAuthority.authorizeAndExecute(input,
        () => callToolWithTaskRecovery({ client, tool, args: {}, timeout }))
      await expect(run(180)).rejects.toMatchObject({ code: -32001, data: { taskId: task.taskId } })
      expect(calls.length).toBeGreaterThan(1)
      ready = true
      const result = await run(5000)
      expect(result.content).toEqual([{ type: "text", text: task.taskId }])
      expect(calls).toEqual(["created", ...Array(calls.length - 1).fill(task.taskId)])
      expect((await PermissionAuthority.history()).filter(item => item.outcome_slot).map(item => item.event_type))
        .toEqual(["execution_succeeded"])
    } })
  } finally {
    await client.close()
    await server.close()
    await Instance.disposeAll()
    await resetMemoryDatabase()
  }
}, 30_000)
