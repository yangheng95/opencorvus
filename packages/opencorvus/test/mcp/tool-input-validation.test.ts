import { expect, test } from "bun:test"
import { inputSchemaForMcpTool, validatedMcpInputSchema } from "@/mcp/tool-binding"

test("MCP input schema preserves explicit open-dictionary additionalProperties and enforces Ajv validation", async () => {
  const dictTool = {
    name: "set_labels",
    description: "Assign labels",
    inputSchema: {
      type: "object" as const,
      properties: {
        count: { type: "integer" as const },
      },
      required: ["count"],
      additionalProperties: { type: "string" as const },
    },
  }

  const rawSchema = inputSchemaForMcpTool(dictTool)
  expect(rawSchema.additionalProperties).toEqual({ type: "string" })

  const bound = validatedMcpInputSchema(dictTool)
  expect(await bound.validate!({ count: 3, env: "prod" })).toEqual({
    success: true,
    value: { count: 3, env: "prod" },
  })
  expect(await bound.validate!({ count: "blue" })).toMatchObject({
    success: false,
    error: expect.objectContaining({ message: expect.stringContaining("Invalid input for MCP tool set_labels") }),
  })
  expect(await bound.validate!({})).toMatchObject({
    success: false,
    error: expect.objectContaining({ message: expect.stringContaining("Invalid input for MCP tool set_labels") }),
  })

  // Undeclared additionalProperties still defaults to closed object (false)
  const closedTool = {
    name: "ping",
    inputSchema: { type: "object" as const, properties: { host: { type: "string" as const } }, required: ["host"] },
  }
  expect(inputSchemaForMcpTool(closedTool).additionalProperties).toBe(false)
})
