import { describe, expect, test } from "bun:test"
import type { McpLocalConfig } from "../src/gen/types.gen"

describe("McpLocalConfig variadic command tuple contract", () => {
  test("accepts executable-only, single-arg, and multi-arg command arrays", () => {
    const bare: McpLocalConfig = { type: "local", command: ["mcp-server"] }
    const singleArg: McpLocalConfig = { type: "local", command: ["node", "server.js"] }
    const multiArg: McpLocalConfig = { type: "local", command: ["node", "server.js", "--stdio", ""] }

    expect(bare.command).toEqual(["mcp-server"])
    expect(singleArg.command).toEqual(["node", "server.js"])
    expect(multiArg.command).toEqual(["node", "server.js", "--stdio", ""])
  })
})
