import { expect, test } from "bun:test"
import { MCP_TOOL_RESULT_METADATA_FIELD, McpToolResultMetadataSchema, mcpToolResultMetadata } from "../src/index"

test.each([false, true])("reads the producer's MCP execution result (is_error: %s)", (is_error) => {
  const result = { is_error }
  const metadata = { [MCP_TOOL_RESULT_METADATA_FIELD]: result, source: "original-producer" }
  expect(McpToolResultMetadataSchema.parse(result)).toEqual(result)
  expect(mcpToolResultMetadata(metadata)).toEqual(result)
  expect(metadata).toEqual({ mcp_tool_result: result, source: "original-producer" })
})
