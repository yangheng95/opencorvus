import { expect, test } from "bun:test"
import { assertCompleteWorkArtifactBatch, WorkArtifactBatchError, WorkArtifactRuntimeError, parseWorkArtifactRuntimeJson, assertWorkArtifactRuntimeIssues, assertZeroWorkArtifactRuntimeIssueCount } from "../../src/work-artifact/office-runtime-base"
import {
  ToolFailureCause,
  renderToolFailureCause,
  toolFailureCauseFromUnknown,
} from "../../src/session/tool-failure-cause"

test("a complete native batch authorizes the entire typed plan", () => {
  const result = {
    success: true,
    data: {
      results: [
        { index: 0, success: true },
        { index: 1, success: true },
      ],
      summary: { total: 2, executed: 2, succeeded: 2, failed: 0, skipped: 0 },
    },
  }
  const admit = (plan: readonly string[]) => {
    assertCompleteWorkArtifactBatch(result, plan.length)
    return result.data.results.map(item => ({ operation: plan[item.index], succeeded: item.success }))
  }
  expect(admit(["create", "save"])).toEqual([{operation:"create", succeeded:true}, {operation:"save", succeeded:true}])
})
test("a partial native batch returns the explicit authoring error with repair evidence", () => {
  const result = {
    success: true,
    data: {
      results: [{ index: 0, success: false, error: "Invalid cell type" }],
      summary: { total: 2, executed: 1, succeeded: 0, failed: 1, skipped: 1 },
    },
  }
  expect(() => assertCompleteWorkArtifactBatch(result, 2)).toThrow(WorkArtifactBatchError)
  expect(() => assertCompleteWorkArtifactBatch(result, 2)).toThrow("Invalid cell type")
})

test("native exit diagnostics retain actual standard output, error output and the original cause", () => {
  const cause = new Error("Original process failure")
  const error = new WorkArtifactRuntimeError(
    "OfficeCLI batch failed",
    { exit_code: 1, stdout: '{"success":false,"error":"Actual native save error"}', stderr: "Native error detail" },
    cause,
  )
  expect({ name: error.name, cause: error.cause, message: error.message }).toEqual({
    name: "WorkArtifactRuntimeError",
    cause,
    message:
      'WorkArtifactRuntimeError: OfficeCLI batch failed: {"exit_code":1,"stdout":"{\\"success\\":false,\\"error\\":\\"Actual native save error\\"}","stderr":"Native error detail"}',
  })
})

function persistedModelFailure(run: () => void) {
  let error: unknown
  try {
    run()
  } catch (cause) {
    error = cause
  }
  const cause = toolFailureCauseFromUnknown({
    error,
    originSite: "work-artifact.native-diagnostic",
    classification: "tool-execution",
  })
  const persisted = ToolFailureCause.parse(JSON.parse(JSON.stringify(cause)))
  const rendered = renderToolFailureCause(persisted)
  return { persisted, modelData: JSON.parse(rendered.slice(rendered.indexOf("; data=") + 7)) }
}

test("all native issue paths and repair suggestions survive persistence and the actual model error renderer", () => {
  const report = {
    count: 31,
    issues: Array.from({ length: 31 }, (_, index) => ({
      id: `O${index + 1}`,
      type: 0,
      severity: 1,
      path: `/slide[1]/shape[@id=${100000 + index}]`,
      message: `Native diagnostic ${index + 1}: ${"Detailed font and frame evidence. ".repeat(8)}suggest.height=${index + 1}cm`,
    })),
  }
  const { persisted, modelData } = persistedModelFailure(() =>
    assertWorkArtifactRuntimeIssues({ data: report }, "OfficeCLI issues"),
  )
  expect({ name: persisted.name, evidence: modelData.canonical_error_metadata.evidence }).toEqual({
    name: "WorkArtifactRuntimeError",
    evidence: { report },
  })
})

test("structural validation preserves its complete current error report in the shared failure contract", () => {
  const report = {
    count: 2,
    errors: [
      { path: "/slide[1]", message: "Unresolved relationship", detail: "Actual relationship evidence. ".repeat(200) },
      { path: "/slide[2]", message: "Invalid native text body", detail: "Final current structural repair" },
    ],
  }
  const { modelData } = persistedModelFailure(() =>
    assertZeroWorkArtifactRuntimeIssueCount({ data: report }, "OfficeCLI validation"),
  )
  expect(modelData.canonical_error_metadata.evidence).toEqual({ report })
})

test("an incomplete native batch keeps every command outcome and the complete execution summary", () => {
  const evidence = {
    results: Array.from({ length: 40 }, (_, index) => ({
      index,
      success: false,
      error: `Command ${index}: ${"actual native repair details ".repeat(20)}`,
    })),
    summary: { total: 40, executed: 40, succeeded: 0, failed: 40, skipped: 0 },
  }
  const { persisted, modelData } = persistedModelFailure(() => assertCompleteWorkArtifactBatch({ data: evidence }, 40))
  expect({ name: persisted.name, evidence: modelData.canonical_error_metadata.evidence }).toEqual({
    name: "WorkArtifactBatchError",
    evidence,
  })
})

test("native process failure keeps complete standard streams and its original cause", () => {
  const originalCause = new Error("Native process exited with actual code 7")
  const evidence = {
    exit_code: 7,
    stdout: "Original native stdout. ".repeat(300),
    stderr: "Final native stderr repair",
  }
  const error = new WorkArtifactRuntimeError("OfficeCLI failed", evidence, originalCause)
  const { modelData } = persistedModelFailure(() => {
    throw error
  })
  expect({ cause: error.cause, evidence: modelData.canonical_error_metadata.evidence }).toEqual({
    cause: originalCause,
    evidence,
  })
})

test("a JSON runtime failure returns its current error class and actual diagnostic", () => {
  expect(() =>
    parseWorkArtifactRuntimeJson(Buffer.from('{"success":false,"error":"Invalid native column width"}'), "OfficeCLI"),
  ).toThrow('OfficeCLI did not report success: {"success":false,"error":"Invalid native column width"}')
})
