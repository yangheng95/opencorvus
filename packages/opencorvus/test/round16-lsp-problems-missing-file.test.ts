import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { EditorFileNotFoundError, EditorPathError, LspManager } from "@/lsp/manager"
import { tmpdir } from "./fixture/fixture"

afterEach(async () => {
  await LspManager.disposeAll()
})

test("R16-03: workspaceProblems skips missing in-workspace open tabs and still diagnoses remaining live files", async () => {
  await using project = await tmpdir()
  const workspaceRoot = project.path
  await fs.mkdir(path.join(workspaceRoot, "src"), { recursive: true })
  await fs.mkdir(path.join(workspaceRoot, "docs"), { recursive: true })
  await fs.writeFile(
    path.join(workspaceRoot, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true, target: "ES2022", noEmit: true }, include: ["src/**/*.ts"] }),
  )
  await fs.writeFile(
    path.join(workspaceRoot, "src", "calculator.ts"),
    'export const bad: number = "r16"\n',
  )

  const result = await LspManager.workspaceProblems({
    workspaceRoot,
    paths: ["src/calculator.ts", "docs/deleted-brief.docx"],
  })

  expect(result.totalErrors).toBe(1)
  expect(result.totalWarnings).toBe(0)
  expect(result.incomplete).toBe(true)
  expect(result.files).toEqual([
    expect.objectContaining({
      path: "src/calculator.ts",
      errors: 1,
      diagnostics: [expect.objectContaining({ line: 1, code: 2322, source: "ts", severity: "error" })],
    }),
  ])
  expect(result.skippedFiles).toContainEqual({ path: "docs/deleted-brief.docx", reason: "unavailable" })
}, 30_000)

test("R16-03: workspaceProblems returns empty incomplete result when all requested in-workspace tabs are missing", async () => {
  await using project = await tmpdir()
  const result = await LspManager.workspaceProblems({
    workspaceRoot: project.path,
    paths: ["docs/gone.docx", "nested/missing/report.pdf"],
  })

  expect(result).toEqual({
    files: [],
    totalErrors: 0,
    totalWarnings: 0,
    truncated: false,
    incomplete: true,
    skippedFiles: [
      { path: "docs/gone.docx", reason: "unavailable" },
      { path: "nested/missing/report.pdf", reason: "unavailable" },
    ],
  })
}, 30_000)

test("R16-03: workspaceProblems still rejects escaping paths and single-file diagnostics still reject missing files", async () => {
  await using project = await tmpdir()
  await expect(
    LspManager.workspaceProblems({ workspaceRoot: project.path, paths: ["../outside.ts"] }),
  ).rejects.toBeInstanceOf(EditorPathError)

  await expect(
    LspManager.diagnosticsForEditor({ workspaceRoot: project.path, path: "docs/gone.docx" }),
  ).rejects.toBeInstanceOf(EditorFileNotFoundError)
}, 30_000)
