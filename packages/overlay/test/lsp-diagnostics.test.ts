import { expect, test } from "bun:test"
import { countDiagnosticSeverities, filterWorkspaceProblems, lineColToOffset } from "../src/utils/lsp-diagnostics"

test("filters grouped diagnostics by severity and file, source, message or code", () => {
  const error = {
    severity: "error" as const,
    code: 2322,
    message: "Type mismatch",
    line: 3,
    character: 2,
    endLine: 3,
    endCharacter: 6,
    source: "ts",
  }
  const warning = { ...error, code: 6133, severity: "warning" as const, message: "Unused" }
  const diagnostics = [error, warning]
  const files = [{ path: "src/app.ts", errors: 1, warnings: 1, diagnostics }]
  const problems = { files, totalErrors: 1, totalWarnings: 1 }
  expect(countDiagnosticSeverities(diagnostics)).toEqual({ errors: 1, warnings: 1 })
  expect(filterWorkspaceProblems(problems, "warning", "unused")).toEqual({
    files: [{ path: "src/app.ts", errors: 0, warnings: 1, diagnostics: [warning] }],
    totalWarnings: 1,
    totalErrors: 0,
  })
  expect(filterWorkspaceProblems(problems, "all", "APP")).toEqual(problems)
  expect(filterWorkspaceProblems(problems, "error", "2322").files[0]?.diagnostics).toEqual([error])
})

test("clamps one-based UTF-16 positions across mixed line endings and empty lines", () => {
  const doc = "a\r\n🪶b\nx"
  expect(lineColToOffset(doc, -1, 0)).toBe(0)
  expect(lineColToOffset(doc, 2, 3)).toBe(5)
  expect(lineColToOffset(doc, 2, 100)).toBe(6)
  expect(lineColToOffset(doc, 99, 99)).toBe(doc.length)
  expect(lineColToOffset("", 0, 2)).toBe(0)
  expect(lineColToOffset({ lines: 3, line: () => ({ from: 10, to: 14 }) }, 5, 10)).toBe(14)
})
