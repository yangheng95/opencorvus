import { afterEach, expect, test } from "bun:test"
import { ApiAuthorityChangedError, captureApiAuthority, configure as configureApi } from "../src/services/api"
import { HOST_CAPABILITIES, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  diagnosticScope,
  fetchWorkspaceProblems,
  publishWorkspaceProblems,
  workspaceProblems,
} from "../src/services/lsp"
import { countDiagnosticSeverities, filterWorkspaceProblems, lineColToOffset } from "../src/utils/lsp-diagnostics"

afterEach(() => {
  __setHostTransportForTest(undefined)
  configureApi({ serverUrl: "http://127.0.0.1:7878", directory: "" })
})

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

test("fetchWorkspaceProblems forwards explicit authority and signal and diagnosticScope isolates published problems by authority", async () => {
  const directory = "D:/projects/lsp-scope"
  const requests: TransportRequest[] = []
  const sample = {
    files: [
      {
        path: "src/index.ts",
        errors: 1,
        warnings: 0,
        diagnostics: [
          {
            severity: "error" as const,
            code: 2797,
            message: "Import path error",
            line: 1,
            character: 31,
            endLine: 1,
            endCharacter: 44,
            source: "ts",
          },
        ],
      },
    ],
    totalErrors: 1,
    totalWarnings: 0,
  }
  __setHostTransportForTest({
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      requests.push(request)
      return { status: 200, ok: true, headers: {}, body: sample as T }
    },
    openStream() {
      throw new Error("unexpected stream")
    },
    async native() {
      throw new Error("unexpected native")
    },
  })
  configureApi({ serverUrl: "http://127.0.0.1:7878", directory })
  const authority = captureApiAuthority()
  const controller = new AbortController()

  const result = await fetchWorkspaceProblems(directory, { paths: ["src/index.ts"] }, controller.signal, authority)
  expect(result).toEqual(sample)
  expect(requests[0]).toMatchObject({
    path: "lsp/problems",
    method: "POST",
    query: { directory },
    authority,
    signal: controller.signal,
  })

  publishWorkspaceProblems(diagnosticScope(directory, authority), result)
  expect(workspaceProblems(directory)).toEqual(sample)

  configureApi({ serverUrl: "http://127.0.0.1:7879", directory })
  expect(workspaceProblems(directory)).toEqual({ files: [], totalErrors: 0, totalWarnings: 0 })

  const retired = await fetchWorkspaceProblems(directory, { paths: ["src/index.ts"] }, controller.signal, authority).catch(
    (error: unknown) => error,
  )
  expect(retired).toBeInstanceOf(ApiAuthorityChangedError)
  expect((retired as ApiAuthorityChangedError).expectedRevision).toBe(authority.revision)
})
