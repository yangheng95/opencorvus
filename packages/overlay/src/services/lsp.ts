import { createSignal } from "solid-js"
import type {
  EditorDiagnostic,
  WorkspaceProblems,
  LspDiagnosticsData,
  LspDiagnosticsResponse,
  LspHoverData,
  LspHoverResponse,
  LspDefinitionResponse,
  LspProblemsData,
} from "@opencorvus-ai/sdk"
import { apiJson, captureApiAuthority, type ApiAuthority } from "./api"
import { projectScopedPath } from "./project-directory"
import { countDiagnosticSeverities } from "../utils/lsp-diagnostics"

export type EditorLocation = { path: string; line: number; character: number }
type Document = LspDiagnosticsData["body"]
type Position = LspHoverData["body"]

function request<T>(
  directory: string,
  operation: string,
  data: object,
  signal?: AbortSignal,
  authority: ApiAuthority = captureApiAuthority(),
) {
  return apiJson<T>(projectScopedPath("lsp/" + operation, directory), {
    authority,
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  })
}

export const fetchLspDiagnostics = (directory: string, input: Document, signal?: AbortSignal, authority?: ApiAuthority) =>
  request<LspDiagnosticsResponse>(directory, "diagnostics", input, signal, authority)
export const fetchLspHover = (directory: string, input: Position, signal?: AbortSignal, authority?: ApiAuthority) =>
  request<LspHoverResponse>(directory, "hover", input, signal, authority)
export const fetchLspDefinition = (directory: string, input: Position, signal?: AbortSignal, authority?: ApiAuthority) =>
  request<LspDefinitionResponse>(directory, "definition", input, signal, authority)
export const fetchWorkspaceProblems = (
  directory: string,
  input: LspProblemsData["body"],
  signal?: AbortSignal,
  authority?: ApiAuthority,
) => request<WorkspaceProblems>(directory, "problems", input, signal, authority)

// One record per path. A live buffer owns its slot even when it has zero issues.
type Entry = WorkspaceProblems["files"][number] & { owner?: symbol }
type ScanCoverage = Pick<WorkspaceProblems, "truncated" | "incomplete" | "skippedFiles">

const [workspace, setWorkspace] = createSignal<{
  scope: string
  entries: Map<string, Entry>
  coverage: ScanCoverage
}>({ scope: "", entries: new Map(), coverage: {} })

export interface ProblemsCoverageSummary {
  incomplete: boolean
  truncated: boolean
  skippedCount: number
  disabledCount: number
  unavailableCount: number
  samplePaths: string[]
}

export function summarizeProblemsCoverage(problems: WorkspaceProblems): ProblemsCoverageSummary {
  const skipped = problems.skippedFiles ?? []
  let disabledCount = 0
  let unavailableCount = 0
  for (const item of skipped) {
    if (item.reason === "disabled") disabledCount += 1
    else if (item.reason === "unavailable") unavailableCount += 1
  }
  return {
    incomplete: Boolean(problems.incomplete || skipped.length > 0),
    truncated: Boolean(problems.truncated),
    skippedCount: skipped.length,
    disabledCount,
    unavailableCount,
    samplePaths: skipped.slice(0, 6).map((item) => item.path),
  }
}

export function diagnosticScope(directory: string, authority: ApiAuthority = captureApiAuthority()) {
  return JSON.stringify([authority.revision, directory])
}

function update(scope: string, fn: (entries: Map<string, Entry>) => void, coverage?: ScanCoverage) {
  setWorkspace((previous) => {
    const sameScope = previous.scope === scope
    const entries = new Map(sameScope ? previous.entries : undefined)
    fn(entries)
    return {
      scope,
      entries,
      coverage: coverage ?? (sameScope ? previous.coverage : {}),
    }
  })
}

export function editorDiagnostics(scope: string, path: string) {
  const state = workspace()
  return state.scope === scope ? state.entries.get(path) : undefined
}

export function claimEditorDiagnostics(scope: string, path: string) {
  const owner = Symbol()
  function publish(diagnostics: EditorDiagnostic[]) {
    update(scope, (entries) =>
      entries.set(path, { path, owner, diagnostics, ...countDiagnosticSeverities(diagnostics) }),
    )
  }
  publish([])
  return {
    publish,
    release() {
      setWorkspace((state) => {
        if (state.scope !== scope || state.entries.get(path)?.owner !== owner) return state
        const entries = new Map(state.entries)
        entries.delete(path)
        return { ...state, entries }
      })
    },
  }
}

export function publishWorkspaceProblems(scope: string, result: WorkspaceProblems) {
  const coverage: ScanCoverage = {
    ...(result.truncated ? { truncated: true } : {}),
    ...(result.incomplete ? { incomplete: true } : {}),
    ...(result.skippedFiles?.length ? { skippedFiles: [...result.skippedFiles] } : {}),
  }
  update(
    scope,
    (entries) => {
      for (const [file, item] of entries) if (!item.owner) entries.delete(file)
      for (const file of result.files) if (!entries.has(file.path)) entries.set(file.path, file)
    },
    coverage,
  )
}

export function workspaceProblems(directory: string): WorkspaceProblems {
  const state = workspace()
  const sameScope = state.scope === diagnosticScope(directory)
  const files = sameScope ? [...state.entries.values()].filter((item) => item.diagnostics.length) : []
  const coverage = sameScope ? state.coverage : {}
  return {
    files,
    totalErrors: files.reduce((n, file) => n + file.errors, 0),
    totalWarnings: files.reduce((n, file) => n + file.warnings, 0),
    ...(coverage.truncated ? { truncated: true } : {}),
    ...(coverage.incomplete ? { incomplete: true } : {}),
    ...(coverage.skippedFiles?.length ? { skippedFiles: coverage.skippedFiles } : {}),
  }
}
