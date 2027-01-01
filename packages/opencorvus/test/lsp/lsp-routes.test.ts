import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Server } from "@/server/server"
import { LspManager } from "@/lsp/manager"
import { canonicalDocumentUri, filePathToUri } from "@/lsp/client"
import { tmpdir } from "../fixture/fixture"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await LspManager.disposeAll()
})

test("language server file URIs resolve to the open document identity", () => {
  const uri = filePathToUri(path.resolve("workspace", "app.ts"))
  const encoded = uri.replace(/\/[A-Z]:\//, drive => drive.toLowerCase().replace(":", "%3A")).replace("app.ts", "a%70p.ts")
  expect(canonicalDocumentUri(encoded)).toBe(uri)
})

test("JavaScript default checking and config reload follow project boundaries", async () => {
  await using project = await tmpdir()
  const workspaceRoot = project.path
  const file = path.join(workspaceRoot, "example.js")
  await fs.writeFile(file, "/** @type {number} */\nconst value = 'text'\n")
  const input = { workspaceRoot, path: "example.js" }
  expect(await LspManager.diagnosticsForEditor(input)).toMatchObject({
    file: "example.js",
    diagnostics: [{ line: 2, code: 2322, source: "ts" }],
  })
  await fs.writeFile(path.join(workspaceRoot, "jsconfig.json"), JSON.stringify({ compilerOptions: { checkJs: false } }))
  expect(await LspManager.workspaceProblems(input)).toMatchObject({ totalErrors: 0, totalWarnings: 0 })
  await fs.writeFile(path.join(workspaceRoot, "ignored.ts"), "const bad: number = 'text'")
  await fs.writeFile(path.join(workspaceRoot, ".gitignore"), "ignored.ts\n")
  await fs.writeFile(path.join(workspaceRoot, "include.ts"), "const first: number = 'a'\nconst second: string = 4\n")
  expect(await LspManager.workspaceProblems({ workspaceRoot, limit: 1 })).toMatchObject({
    totalErrors: 2,
    truncated: true,
    files: [{ path: "include.ts", errors: 2, truncated: true }],
  })
}, 30_000)

test("editor endpoints check saved and draft TypeScript and resolve real imports", async () => {
  await using project = await tmpdir({ git: true })
  const write = (name: string, value: string) => fs.writeFile(path.join(project.path, name), value)
  await write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { strict: true, target: "ES2022" }, include: ["*.ts"] }),
  )
  await write("numbers.ts", "/** An integer. */\nexport const total: number = 4\n")
  const file = "main.ts"
  await write(file, 'import { total } from "./numbers"\nconst bad: string = total\n')
  async function post(endpoint: string, body: object, status = 200) {
    const response = await runOutsideInstanceContext(() =>
      Server.App().request("/lsp/" + endpoint, {
        method: "POST",
        headers: { "x-opencorvus-directory": project.path, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    )
    const result = await response.json()
    if (response.status !== status) throw new Error(response.status + " " + JSON.stringify(result))
    return result
  }
  const issue = { severity: "error", code: 2322, source: "ts", character: 7 }
  expect(await post("diagnostics", { path: file })).toMatchObject({ file, diagnostics: [{ ...issue, line: 2 }] })
  expect(await post("diagnostics", { path: file, content: "const value: number = 'draft'" })).toMatchObject({
    diagnostics: [{ ...issue, line: 1 }],
  })
  const at = { path: file, line: 2, character: 22 }
  expect(await post("hover", at)).toMatchObject({ found: true, contents: expect.stringContaining("total: number") })
  expect(await post("definition", at)).toMatchObject({ locations: [{ path: "numbers.ts", line: 2, character: 14 }] })
  expect(await post("problems", { paths: ["numbers.ts", "main.ts"] })).toMatchObject({
    totalErrors: 1,
    totalWarnings: 0,
    files: [{ path: file, errors: 1, diagnostics: [{ ...issue, line: 2 }] }],
  })
  await write("desk.csv", "line,seats\nNorth,27\n")
  await write("route.ts", "export const seats: number = '27'\n")
  expect(await post("problems", { paths: [file] })).toMatchObject({
    totalErrors: 1, files: [{ path: file, errors: 1 }],
  })
  expect(await post("problems", { paths: ["desk.csv", "route.ts"], includeWorkspace: true })).toMatchObject({
    totalErrors: 2,
    incomplete: false,
    files: [
      { path: "route.ts", errors: 1, diagnostics: [{ code: 2322, line: 1 }] },
      { path: file, errors: 1, diagnostics: [{ ...issue, line: 2 }] },
    ],
  })
  expect(await post("problems", { paths: ["removed.ts"], includeWorkspace: true })).toMatchObject({
    totalErrors: 2,
    incomplete: true,
    skippedFiles: [{ path: "removed.ts", reason: "unavailable" }],
  })
  expect(await post("problems", { paths: ["route.ts"], includeWorkspace: true, limit: 1 })).toMatchObject({
    totalErrors: 2,
    truncated: true,
    files: [{ path: "route.ts", errors: 1, diagnostics: [{ code: 2322, line: 1 }] }],
  })
  for (const operation of ["diagnostics", "hover", "definition", "problems"]) {
    const escape = "../outside.ts"
    const body =
      operation === "problems"
        ? { paths: [escape] }
        : operation === "diagnostics"
          ? { path: escape }
          : { ...at, path: escape }
    expect(await post(operation, body, 400)).toMatchObject({ data: { message: "Expected a workspace-relative path" } })
  }
}, 60_000)
