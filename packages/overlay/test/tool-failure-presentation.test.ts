import { describe, expect, test } from "bun:test"
import { toolFailurePresentation } from "../src/utils/tool.failure"
import { installRealOverlayI18n } from "./fixtures/i18n"

installRealOverlayI18n()

describe("toolFailurePresentation", () => {
  test("retains the Mission revision conflict and both version identities in the diagnostic", () => {
    const failure = {
      kind: "tool-execution",
      name: "MissionStateRevisionConflictError",
      message: "Mission state changed after snapshot revision-A. Read revision-B.",
      originSite: "session.processor.tool-error",
      classification: "tool-execution",
    }
    const result = toolFailurePresentation(failure)
    expect(result.diagnostic).toContain(failure.name)
    expect(result.diagnostic).toContain(failure.message)
  })

  test("identifies an execution failure and retains its diagnostic", () => {
    const result = toolFailurePresentation({
      kind: "tool-execution",
      name: "Error",
      message: "Error: oldString not found in content",
      originSite: "tool.edit",
      classification: "tool-execution",
    })
    expect(result.cancelled).toBe(false)
    expect(result.diagnostic).toContain("oldString not found in content")
  })

  test("preserves the full multi-line error message after removing terminal escapes", () => {
    const result = toolFailurePresentation({
      kind: "tool-execution",
      name: "Error",
      message: "\u001b[31mError: HTTP 502 Bad Gateway\u001b[0m\nUpstream closed connection unexpectedly",
      originSite: "tool.webfetch",
      classification: "tool-execution",
    })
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
  'Error: TypeError: {"code":1}\nread interrupted',
  "a".repeat(108) + "🪶xy",
  "🪶".repeat(110),
])("preserves the full diagnostic for prefixed and Unicode errors", (message) => {
  const failure = toolFailurePresentation({ kind: "tool-execution", name: "Error", message,
    originSite: "tool.read", classification: "tool-execution" })
  expect(failure.diagnostic).toContain(message)
})
