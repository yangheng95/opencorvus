import { describe, expect, test } from "bun:test"
import { mcpToolProviderKind } from "../../src/mcp/provider-kind"

describe("MCP tool provider kind", () => {
  test("every external MCP server maps to mcp or mcp_app regardless of server name", () => {
    expect(mcpToolProviderKind({ serverID: "some-package-mcp-server", isMcpApp: false })).toBe("mcp")
    expect(mcpToolProviderKind({ serverID: "some-package-mcp-server", isMcpApp: true })).toBe("mcp_app")
    expect(mcpToolProviderKind({ serverID: "browser", isMcpApp: false })).toBe("mcp")
    expect(mcpToolProviderKind({ serverID: "computer", isMcpApp: false })).toBe("mcp")
    expect(mcpToolProviderKind({ serverID: "browser.v2", isMcpApp: true })).toBe("mcp_app")
  })
})
