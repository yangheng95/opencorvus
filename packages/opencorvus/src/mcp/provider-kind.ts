export type McpToolProviderKind = "mcp_app" | "mcp"

export function mcpToolProviderKind(input: { serverID: string; isMcpApp: boolean }): McpToolProviderKind {
  return input.isMcpApp ? "mcp_app" : "mcp"
}
