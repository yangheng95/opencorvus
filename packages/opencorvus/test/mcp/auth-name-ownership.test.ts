import { expect, test } from "bun:test"
import { McpAuth } from "@/mcp/auth"

const PROJECT = "project-credential-names"
const OTHER = "project-other-credential-names"
const NORMAL = "review"
const PADDED = " review "

test("credential scope round-trips the project and every exact connection name", () => {
  const scopes = [
    { projectID: PROJECT, mcpName: NORMAL },
    { projectID: PROJECT, mcpName: PADDED },
    { projectID: PROJECT, mcpName: "" },
    { projectID: PROJECT, mcpName: " :service: " },
    { projectID: OTHER, mcpName: NORMAL },
  ]
  const keys = scopes.map(McpAuth.scopedKey)
  expect(new Set(keys).size).toBe(scopes.length)
  expect(keys.map(McpAuth.parseScopedKey)).toEqual(scopes)
})
