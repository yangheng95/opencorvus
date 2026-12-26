import { describe, expect, test } from "bun:test"
import { toolFailurePresentation } from "../src/utils/tool.failure"

describe("toolFailurePresentation", () => {
  test("surfaces concise readable execution failure reason as headline instead of generic fallback", () => {
    const result = toolFailurePresentation({
      kind: "tool-execution",
      name: "Error",
      message: "Error: oldString not found in content",
      originSite: "tool.edit",
      classification: "tool-execution",
    })
    expect(result.cancelled).toBe(false)
    expect(result.headline).toBe("oldString not found in content")
    expect(result.diagnostic).toContain("oldString not found in content")
  })

  test("preserves full multi-line message in body while keeping first clean line as headline", () => {
    const result = toolFailurePresentation({
      kind: "tool-execution",
      name: "Error",
      message: "\u001b[31mError: HTTP 502 Bad Gateway\u001b[0m\nUpstream closed connection unexpectedly",
      originSite: "tool.webfetch",
      classification: "tool-execution",
    })
    expect(result.headline).toBe("HTTP 502 Bad Gateway")
    expect(result.message).toBe("Error: HTTP 502 Bad Gateway\nUpstream closed connection unexpectedly")
  })

  test("preserves diagnostics for invalid arguments, permission denial and interruption", () => {
    const invalid = toolFailurePresentation({
      kind: "tool-input-invalid",
      name: "ToolInputSchemaError",
      message: "path must be an absolute path",
      originSite: "tool.read",
      classification: "tool-input-invalid",
    })
    expect(invalid.message).toBe("path must be an absolute path")

    const denied = toolFailurePresentation({
      kind: "tool-execution",
      name: "RejectedError",
      message: "User declined permission for bash",
      originSite: "permission.gate",
      classification: "tool-execution",
    })
    expect(denied.message).toBe("User declined permission for bash")

    const interrupted = toolFailurePresentation({
      kind: "llm-activity",
      name: "StreamDisconnectedError",
      message: "Socket reset",
      originSite: "llm.stream",
      classification: "llm-activity",
    })
    expect(interrupted.message).toBe("Socket reset")
  })
})

test.each([
  ['Error: TypeError: {"code":1}\nread interrupted', "read interrupted"],
  ["a".repeat(108) + "🪶xy", "a".repeat(108) + "🪶…"],
  ["🪶".repeat(110), "🪶".repeat(110)],
])("normalizes prefixed diagnostics and truncates by Unicode code point", (message, expected) => {
  const failure = toolFailurePresentation({ kind: "tool-execution", name: "Error", message,
    originSite: "tool.read", classification: "tool-execution" })
  expect(failure.headline).toBe(expected)
  expect(failure.diagnostic).toContain(message)
})
