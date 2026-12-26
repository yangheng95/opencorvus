import { Ripgrep } from "@/file/ripgrep"
import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import { Server } from "../../src/server/server"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function find(directory: string, params: Record<string, string>) {
  const response = await runOutsideInstanceContext(() =>
    Server.App().request(`/find?${new URLSearchParams(params)}`, {
      headers: { "x-opencorvus-directory": directory },
    }),
  )
  return { status: response.status, body: Ripgrep.Match.shape.data.array().parse(await response.json()) }
}

test("GET /find supports explicit limit, caseSensitive, fixedStrings, wholeWord, and glob filters", async () => {
  await using project = await memoryProject("file-find-options")
  await fs.writeFile(
    path.join(project.path, "alpha.ts"),
    ["const needleValue = 1", "const NEEDLEValue = 2", "const regexLiteral = '(foo+)'", "const needle = 3"].join("\n") + "\n",
  )
  await fs.writeFile(path.join(project.path, "beta.md"), "needleValue in markdown\n")
  await fs.writeFile(path.join(project.path, "many.txt"), "hit-line\n".repeat(15))

  const caseInsensitive = await find(project.path, {
    pattern: "needlevalue",
    caseSensitive: "false",
    glob: "*.ts",
  })
  expect(caseInsensitive.status).toBe(200)
  expect(caseInsensitive.body).toHaveLength(2)
  expect(caseInsensitive.body.map((item) => [item.path.text, item.line_number])).toEqual([
    ["alpha.ts", 1],
    ["alpha.ts", 2],
  ])

  const caseSensitive = await find(project.path, {
    pattern: "NEEDLEValue",
    caseSensitive: "true",
  })
  expect(caseSensitive.status).toBe(200)
  expect(caseSensitive.body.map((item) => [item.path.text, item.line_number])).toEqual([["alpha.ts", 2]])

  const fixed = await find(project.path, {
    pattern: "(foo+)",
    fixedStrings: "true",
  })
  expect(fixed.status).toBe(200)
  expect(fixed.body.map((item) => [item.path.text, item.line_number])).toEqual([["alpha.ts", 3]])

  const wholeWord = await find(project.path, {
    pattern: "needle",
    wholeWord: "true",
  })
  expect(wholeWord.status).toBe(200)
  expect(wholeWord.body.map((item) => [item.path.text, item.line_number])).toEqual([["alpha.ts", 4]])

  const higherLimit = await find(project.path, {
    pattern: "hit-line",
    limit: "15",
  })
  expect(higherLimit.status).toBe(200)
  expect(higherLimit.body).toHaveLength(15)

  const excludedGlob = await find(project.path, {
    pattern: "needleValue",
    glob: "*.ts,!beta.md",
  })
  expect(excludedGlob.status).toBe(200)
  expect(excludedGlob.body.map((item) => item.path.text)).toEqual(["alpha.ts"])

  const braceGlob = await find(project.path, {
    pattern: "needleValue",
    glob: "*.{ts,md},!beta.md",
  })
  expect(braceGlob.status).toBe(200)
  expect(braceGlob.body.map((item) => item.path.text)).toEqual(["alpha.ts"])
}, 60_000)

test("GET /find supports wholeWord matching combined with fixedStrings and glob", async () => {
  await using project = await memoryProject("file-find-whole-word")
  await fs.writeFile(
    path.join(project.path, "words.ts"),
    ["const port = 8080", "const importPath = 'a'", "const report = port + 1"].join("\n") + "\n",
  )

  const wholeWord = await find(project.path, {
    pattern: "port",
    fixedStrings: "true",
    wholeWord: "true",
    glob: "words.ts",
  })
  expect(wholeWord.status).toBe(200)
  expect(wholeWord.body.map((item) => item.line_number)).toEqual([1, 3])
}, 30_000)
