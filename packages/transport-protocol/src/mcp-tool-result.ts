import z from "zod"

/** Producer-owned MCP execution result; the protocol call may still be completed. */
export const MCP_TOOL_RESULT_METADATA_FIELD = "mcp_tool_result" as const
export const McpToolResultMetadataSchema = z
  .object({
    is_error: z.boolean(),
  })
  .strict()
export type McpToolResultMetadata = z.infer<typeof McpToolResultMetadataSchema>

export function mcpToolResultMetadata(input: unknown): McpToolResultMetadata | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined
  const parsed = McpToolResultMetadataSchema.safeParse(
    (input as Record<string, unknown>)[MCP_TOOL_RESULT_METADATA_FIELD],
  )
  return parsed.success ? parsed.data : undefined
}
