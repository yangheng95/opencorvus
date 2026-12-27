import { expect, spyOn, test } from "bun:test"
import { z } from "zod"
import { ChannelIngress } from "@/channel/ingress"
import { ProjectMemory } from "@/memory/project-memory"
import { Database } from "@/storage/db"
import { GlobalRoutes } from "@/server/routes/global"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { ExperimentalRoutes } from "@/server/routes/experimental"
import { GatewayRoutes } from "@/server/routes/gateway"
import { Tool } from "@/tool/tool"
import { memoryDirectory } from "../fixture/memory"

test("tool.list projects real Glob inputs and dynamically registered union declarations", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    async fn() {
      const host = await Plugin.extensionHost()
      const probe = Tool.define("schema_probe", {
        description: "Select a file by name or number",
        parameters: z.union([z.object({ name: z.string() }), z.object({ index: z.number().int() })]),
        async execute() {
          return { title: "probe", output: "ok", metadata: {} }
        },
      })
      const id = "test:schema-probe"
      await host.register({
        id,
        kind: "tool-group",
        register(ctx) {
          ctx.registerToolProvider(id, { id, listToolIDs: () => [probe.id], resolveTools: () => [probe] })
        },
      })
      try {
        const response = await ExperimentalRoutes().request("/tool")
        expect(response.status).toBe(200)
        const tools = (await response.json()) as { id: string; parameters: unknown }[]
        const schemas = new Map(tools.map((tool) => [tool.id, tool.parameters]))
        expect(schemas.get("glob")).toMatchObject({
          type: "object",
          properties: {
            pattern: { type: "string" },
            patterns: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 16 },
            path: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 1000 },
            offset: { type: "integer", minimum: 0 },
          },
        })
        expect(schemas.get("schema_probe")).toMatchObject({
          anyOf: [
            { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
            { type: "object", properties: { index: { type: "integer" } }, required: ["index"] },
          ],
        })
      } finally {
        await host.unregister(id)
      }
    },
  })
}, 60_000)

test("gateway uses the validated channel path for ingress and returns request issues for invalid platforms", async () => {
  const app = GatewayRoutes()
  const input = { request_id: "gateway-test", channel: "general", thread: "123", text: "hello" }
  const message = spyOn(ChannelIngress, "message").mockImplementation(async (payload, options) => ({
    kind: "panel_response" as const,
    message: [payload.platform, payload.source ?? "none", options?.defaultSource ?? "none", payload.text].join(" "),
  }))
  const post = (platform: string, body = input) =>
    app.request("/channel/" + platform + "/message", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  try {
    const delivered = await post("slack")
    expect({ status: delivered.status, body: await delivered.json() }).toEqual({
      status: 200,
      body: { kind: "panel_response", message: "slack none gateway:slack hello" },
    })
    const invalid = await post("unknown-channel")
    expect({ status: invalid.status, body: await invalid.json() }).toMatchObject({
      status: 400,
      body: { success: false, error: [{ path: ["platform"], code: "invalid_value" }] },
    })
    const duplicate = await post("slack", Object.assign({ platform: "discord" }, input))
    expect({ status: duplicate.status, body: await duplicate.json() }).toMatchObject({
      status: 400,
      body: { success: false, error: [{ code: "unrecognized_keys" }] },
    })
  } finally {
    message.mockRestore()
  }
})

test("global health reports the process database and the memory route acknowledges the stored generation", async () => {
  const health = await GlobalRoutes().request("/health")
  expect({ status: health.status, body: await health.json() }).toMatchObject({
    status: 200,
    body: { healthy: true, version: expect.any(String), paths: { database: Database.Path() } },
  })
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    async fn() {
      const projectID = Instance.project.id
      const generation = "route-test"
      Database.immediateTransaction((db) =>
        ProjectMemory.setStatusInTransaction(db, {
          projectID,
          generation,
          status: "capacity_reached",
          message: "Project memory capacity reached",
        }),
      )
      const result = await ExperimentalRoutes().request("/project-memory/notice/acknowledge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ generation }),
      })
      expect({ status: result.status, body: await result.json() }).toEqual({
        status: 200,
        body: { acknowledged: true },
      })
      expect(ProjectMemory.read(projectID).notice).toMatchObject({ generation, acknowledged: true })
    },
  })
}, 30_000)
