import { expect, test } from "bun:test"
import { capabilityRecoveryGuidance } from "../../src/capability/recovery-guidance"

test.each([
  {
    tools: ["capability_search", "request_orchestrator_decision", "question"],
    route: "Use the callable request_orchestrator_decision",
  },
  {
    tools: ["capability_search", "question"],
    route: "Use the callable question",
  },
  {
    tools: ["capability_search"],
    route: "this occurrence has no callable permission-request tool",
  },
])("recovery guidance includes discovery and callable coordination routes when capability_search is present for $tools", ({ tools, route }) => {
  const guidance = capabilityRecoveryGuidance(tools)
  expect(guidance).toContain(route)
  expect(guidance).toContain("Refine the query if search_window.complete is false. Search cannot expand role grants.")
  expect(guidance).toContain("Operation approval is requested by invoking an already granted tool")
  expect(guidance).toContain(
    "Filesystem EPERM/EACCES, browser launch, timeout and artifact publication errors are execution failures",
  )
  expect(guidance).toContain("preserve the returned settings target")
})

test("recovery guidance stays scoped to permission and execution failures when capability_search is absent", () => {
  const guidance = capabilityRecoveryGuidance(["read", "edit", "write", "bash", "glob", "search_code", "process"])
  expect(guidance).toBe(
    [
      "Operation approval is requested by invoking an already granted tool: its permission runtime presents the real request when needed. Respect a rejected operation; do not retry to bypass it or invent an escalation flag.",
      "Filesystem EPERM/EACCES, browser launch, timeout and artifact publication errors are execution failures, not evidence of a missing role grant or operator approval; inspect their exact operation and diagnostics.",
      "Report the exact capability, operation, error and missing authority in your visible response to the current owner; this occurrence has no callable permission-request tool.",
    ].join(" "),
  )
})
