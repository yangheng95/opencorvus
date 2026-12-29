import { describe, expect, test } from "bun:test"
import { validateRawAcpMcpServers } from "../src/acp/mcp-servers"
import { ModelsDev } from "../src/provider/models"
import { isModelReference } from "../src/provider/model-ref"

describe("Round 35 Astra remediation — Wave 193 positive contracts", () => {
  test("EL-02: validateRawAcpMcpServers rejects invalid MCP env names containing '=' and duplicate env names", () => {
    const invalidEq = validateRawAcpMcpServers([
      {
        name: "peer-a",
        command: "node",
        args: ["server.js"],
        env: [{ name: "EL_BAD=alias", value: "blue" }],
      },
    ])
    expect(invalidEq).toBeDefined()
    expect(invalidEq?.path).toBe("mcpServers[0].env[0].name")

    const duplicate = validateRawAcpMcpServers([
      {
        name: "peer-b",
        command: "node",
        args: ["server.js"],
        env: [
          { name: "EL_COLOR", value: "red" },
          { name: "EL_COLOR", value: "blue" },
        ],
      },
    ])
    expect(duplicate).toBeDefined()
    expect(duplicate?.path).toBe("mcpServers[0].env[1].name")
    expect(duplicate?.indices).toEqual([0, 1])

    const valid = validateRawAcpMcpServers([
      {
        name: "peer-ok",
        command: "node",
        args: ["server.js"],
        env: [{ name: "EL_COLOR", value: "green" }],
      },
    ])
    expect(valid).toBeUndefined()
  })

  test("EL-05: isModelReference rejects model IDs with spaces while accepting nested IDs", () => {
    expect(isModelReference("el/alpha beta")).toBe(false)
    expect(isModelReference("el/trailing ")).toBe(false)
    expect(isModelReference("el/probe")).toBe(true)
    expect(isModelReference("openrouter/anthropic/claude-3.7-sonnet")).toBe(true)
    expect(ModelsDev).toBeDefined()
  })
})
