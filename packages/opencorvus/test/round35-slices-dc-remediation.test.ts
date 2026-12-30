import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { McpRuntimeNameCollisionError, type McpConnection } from "@/mcp/contracts"
import { emptyInventory, refreshConnectionCapabilityInventory } from "@/mcp/inventory"
import { unavailableMcpServerReason } from "@/tool/catalog-mcp-publications"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { Server } from "@/server/server"
import { serverErrorResponse } from "@/server/error-handler"
import { SessionMessageRoutes } from "@/server/routes/session/messages"
import { compactionRequestControlID } from "@/server/routes/session/shared"
import { BinaryTextFileError } from "@/tool/text-file"
import { ReadTool } from "@/tool/read"
import { WriteTool } from "@/tool/write"
import { Tool } from "@/tool/tool"
import { conversationAuthority } from "./fixture/conversation-authority"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

// Minimal valid 1x1 transparent PNG (67 bytes, contains NUL bytes)
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
)

afterEach(async () => {
  await resetMemoryDatabase()
})

function mockMcpConnection(prompts: Array<{ name: string; description?: string }>): McpConnection {
  return {
    key: "dcpair",
    serverID: "dcpair",
    type: "local",
    client: {
      getServerCapabilities: () => ({ tools: {}, prompts: {} }),
      listTools: async () => ({
        tools: [
          { name: "echo", description: "promptpair fixture echo", inputSchema: { type: "object", properties: {} } },
          { name: "second", description: "promptpair fixture second", inputSchema: { type: "object", properties: {} } },
        ],
      }),
      listPrompts: async () => ({ prompts }),
      listResources: async () => ({ resources: [] }),
      listResourceTemplates: async () => ({ resourceTemplates: [] }),
    } as unknown as McpConnection["client"],
    capabilitySnapshot: emptyInventory,
    toolInventoryVerified: false,
    listChangeGeneration: 0,
    catalogOwnerRef: "mcp-config",
    transport: {} as McpConnection["transport"],
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    configIdentity: "dcpair:v1",
  }
}

describe("Round 35 Slice DC backend remediation", () => {
  test("DC-01: full-family MCP capability verification rejects prompt name collisions and surfaces actionable reason", async () => {
    const colliding = mockMcpConnection([
      { name: "test_greet", description: "first" },
      { name: "test:greet", description: "second" },
    ])
    let caught: unknown
    try {
      await refreshConnectionCapabilityInventory(colliding, 5_000, "tool_and_prompt")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(McpRuntimeNameCollisionError)
    const message = (caught as Error).message
    expect(message).toContain("dcpair:test_greet")
    expect(colliding.toolInventoryVerified).toBe(false)
    expect(colliding.capabilitySnapshot.tool_definitions).toHaveLength(0)

    const reason = unavailableMcpServerReason("dcpair", { status: "failed", error: message })
    expect(reason).toContain("MCP server dcpair is unavailable:")
    expect(reason).toContain("dcpair:test_greet")

    const distinct = mockMcpConnection([
      { name: "other_greet", description: "first" },
      { name: "test:greet", description: "second" },
    ])
    await refreshConnectionCapabilityInventory(distinct, 5_000, "tool_and_prompt")
    expect(distinct.toolInventoryVerified).toBe(true)
    expect(distinct.capabilitySnapshot.tool_definitions).toHaveLength(2)
    expect(distinct.capabilitySnapshot.prompt_definitions).toHaveLength(2)
  })

  test("DC-02: POST /session/{sessionID}/summarize OpenAPI 403 schema includes DeclarativeHookBlockedError and RequestOriginForbiddenError", async () => {
    const spec = (await Server.openapi()) as {
      paths?: Record<
        string,
        { post?: { responses?: Record<string, { content?: { "application/json"?: { schema?: unknown } } }> } }
      >
      components?: { schemas?: Record<string, unknown> }
    }
    const summarize403 = spec.paths?.["/session/{sessionID}/summarize"]?.post?.responses?.["403"]
    expect(summarize403).toBeDefined()
    const serialized = JSON.stringify(summarize403?.content?.["application/json"]?.schema)
    expect(serialized).toContain("DeclarativeHookBlockedError")
    expect(serialized).toContain("RequestOriginForbiddenError")

    await using project = await memoryProject("r35-dc02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "DC-02 summarize 403" })
        const userMsgID = Identifier.ascending("message")
        const model = { providerID: "dc", modelID: "priced" }
        await Session.updateMessage({
          id: userMsgID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "chat",
          model,
        })
        const requestID = "dc02-precompact-block"
        const control = SessionControl.create({
          sessionID: session.id,
          id: compactionRequestControlID(session.id, requestID),
          kind: "manual_summarize",
          payload: {
            source_user_message_id: userMsgID,
            model,
            overflow: false,
            focus: "",
          },
        })
        SessionControl.fail({
          id: control.id,
          sessionID: session.id,
          error: "Request blocked by a declarative hook on PreCompact.",
          payload: {
            source_user_message_id: userMsgID,
            model,
            overflow: false,
            focus: "",
            error_name: "DeclarativeHookBlockedError",
            error_data: {
              event: "PreCompact",
              causeClass: "policy",
              message: "Request blocked by a declarative hook on PreCompact.",
            },
          },
        })

        const app = new Hono()
        app.onError((err, c) => serverErrorResponse(err, c))
        app.route("/session", SessionMessageRoutes())

        const res = await app.request(`http://localhost/session/${session.id}/summarize`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": requestID,
          },
          body: JSON.stringify({ ...model, auto: false }),
        })
        expect(res.status).toBe(403)
        const body = (await res.json()) as { name?: string; data?: { event?: string; causeClass?: string } }
        expect(body.name).toBe("DeclarativeHookBlockedError")
        expect(body.data?.event).toBe("PreCompact")
        expect(body.data?.causeClass).toBe("policy")
      },
    })
  })

  test("DC-03: text write on a binary file returns typed BinaryTextFileError naming attachment parameters instead of reread loop", async () => {
    await using project = await memoryProject("r35-dc03")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "DC-03 binary write" })
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          executionAuthority: await conversationAuthority(session.id),
          executionSurface: Tool.executionSurface(["read", "write"], []),
          metadata() {},
        }
        const pngPath = path.join(project.path, "binary-out.png")
        const txtPath = path.join(project.path, "notes.txt")
        await fs.writeFile(pngPath, TINY_PNG)
        await fs.writeFile(txtPath, "hello\n", "utf8")

        const [readTool, writeTool] = await Promise.all([ReadTool.init(), WriteTool.init()])
        const readResult = await readTool.execute({ filePath: pngPath }, ctx)
        expect(readResult.output).toContain("Image read successfully")

        let binaryErr: unknown
        try {
          await writeTool.execute({ filePath: pngPath, content: "temporary text\n" }, ctx)
        } catch (error) {
          binaryErr = error
        }
        expect(binaryErr).toBeInstanceOf(BinaryTextFileError)
        expect((binaryErr as BinaryTextFileError).code).toBe("BINARY_TEXT_FILE")
        expect((binaryErr as Error).message).toContain("attachmentUrl")
        expect((binaryErr as Error).message).toContain("expectedAttachmentUrl")

        // Existing text file without prior read still enforces FileTime.assert.
        let textErr: unknown
        try {
          await writeTool.execute({ filePath: txtPath, content: "updated\n" }, ctx)
        } catch (error) {
          textErr = error
        }
        expect(textErr).toBeInstanceOf(Error)
        expect((textErr as Error).message).toContain("You must read file")
      },
    })
  })
})
