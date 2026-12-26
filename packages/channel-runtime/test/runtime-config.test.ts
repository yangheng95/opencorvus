import { describe, expect, test } from "bun:test"
import { resolveRuntimeConfig } from "../src/runtime-config"

describe("runtime config", () => {
  test("merges operator rules without dropping restrictions or duplicating entries", () => {
    const input = {
      model: "alibaba-cn/qwen3.5-plus",
      permission_rules: { ask: ["bash"], deny: ["question", "edit"], allow: ["read"] },
    }
    const result = resolveRuntimeConfig(JSON.stringify(input), "standard")
    expect(result.profile).toBe("standard")
    expect(resolveRuntimeConfig(JSON.stringify(result.config), "standard")).toEqual(result)
    expect(result.config).toMatchObject({
      model: input.model,
      security_preset: "auto",
      permission_mode: "workspace_auto",
      permission_rules: {
        ask: ["bash"],
        deny: ["question", "edit"],
        allow: expect.arrayContaining(["read", "search_code", "external_code_search", "vision_inspect"]),
      },
    })
  })

  test("passthrough preserves explicit server settings", () => {
    const input = { security_preset: "read-only", permission_mode: "ask", permission_rules: { deny: ["edit"] } }
    expect(resolveRuntimeConfig(JSON.stringify(input), "passthrough").config).toEqual(input)
  })

  test("reports invalid policy shape and malformed permission rule syntax across all profiles", () => {
    expect(() => resolveRuntimeConfig('{"permission":{}}', "standard")).toThrow("permission is retired")
    expect(() => resolveRuntimeConfig('{"permission_rules":{"deny":"edit"}}', "standard")).toThrow("Invalid permission_rules.deny")
    expect(() => resolveRuntimeConfig('{"permission_rules":{"deny":["Read("]}}', "passthrough")).toThrow("Invalid permission_rules.deny")
    expect(() => resolveRuntimeConfig('{"permission_rules":{"deny":["   "]}}', "restricted")).toThrow("Invalid permission_rules.deny")
  })

  test("rejects invalid JSON and unknown profile instead of using defaults", () => {
    expect(() => resolveRuntimeConfig("{bad", "standard")).toThrow()
    expect(() => resolveRuntimeConfig(undefined, "unknown_profile")).toThrow(
      "Unknown OPENCORVUS_CHANNEL_PERMISSION_PROFILE",
    )
  })
})
