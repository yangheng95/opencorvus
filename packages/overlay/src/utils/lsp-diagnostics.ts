import type { EditorDiagnostic, WorkspaceProblems } from "@opencorvus-ai/sdk"

export type ProblemSeverity = "all" | "error" | "warning"

export function countDiagnosticSeverities(diagnostics: readonly EditorDiagnostic[]) {
  let errors = 0
  let warnings = 0
  for (const item of diagnostics) {
    if (item.severity === "error") errors++
    if (item.severity === "warning") warnings++
  }
  return { errors, warnings }
}

export function filterWorkspaceProblems(
  problems: WorkspaceProblems,
  severity: ProblemSeverity,
  search = "",
): WorkspaceProblems {
  const term = search.trim().toLowerCase()
  const result: WorkspaceProblems = { totalErrors: 0, totalWarnings: 0, files: [] }
  for (const file of problems.files) {
    const diagnostics = file.diagnostics.filter(
      (item) =>
        (severity === "all" || item.severity === severity) &&
        (!term || [file.path, item.message, item.code, item.source].join(" ").toLowerCase().includes(term)),
    )
    if (!diagnostics.length) continue
    const counts = countDiagnosticSeverities(diagnostics)
    result.files.push({ path: file.path, diagnostics, ...counts })
    result.totalErrors += counts.errors
    result.totalWarnings += counts.warnings
  }
  return result
}

type DocumentLines = { lines: number; line(number: number): { from: number; to: number } }

/** One-based UTF-16 coordinates. CodeMirror supplies its indexed document for bulk queries. */
export function lineColToOffset(doc: string | DocumentLines, line: number, character: number) {
  const row = Math.max(1, Math.trunc(line) || 1)
  const column = Math.max(0, (Math.trunc(character) || 1) - 1)
  if (typeof doc !== "string") {
    const { from, to } = doc.line(Math.min(row, doc.lines))
    return Math.min(from + column, to)
  }
  const lines = doc.split(/\r\n|\r|\n/)
  const index = Math.min(row, lines.length) - 1
  let start = 0
  let remaining = index
  for (const match of doc.matchAll(/\r\n|\r|\n/g)) {
    if (remaining-- <= 0) break
    start = match.index + match[0].length
  }
  return start + Math.min(column, lines[index]!.length)
}
