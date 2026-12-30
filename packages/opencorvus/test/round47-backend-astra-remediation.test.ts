import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Session } from "@/session"
import { Instance } from "@/project/instance"
import { planReplace } from "@/file/replace-plan"
import { File } from "@/file"
import * as tsService from "@/lsp/typescript-service"
import { LspManager } from "@/lsp/manager"
import type { Provider } from "@/provider/provider"

const tempDirs: string[] = []

function makeTempDir(prefix: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  tsService.disposeAll()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe("Round 47 backend Astra remediation contracts (GG/GH)", () => {
  test("GH-01: replace-plan rejects zero-width byte spans inside multi-byte UTF-8 characters and accepts valid boundaries", async () => {
    const dir = makeTempDir("opencorvus-r47-gh01-")
    mkdirSync(path.join(dir, "text"), { recursive: true })
    writeFileSync(path.join(dir, "text", "cat.txt"), Buffer.from("猫\n", "utf8"))

    await Instance.provide({
      directory: dir,
      fn: async () => {
        await expect(
          planReplace(
            {
              scope: "matches",
              pattern: "x?",
              path: "text/cat.txt",
              caseSensitive: true,
              regex: true,
              preserveCase: false,
              replacement: "|",
              targets: [
                {
                  path: "text/cat.txt",
                  excludedLines: [],
                  matches: [
                    { lineNumber: 1, startByte: 0, endByte: 0, text: "" },
                    { lineNumber: 1, startByte: 1, endByte: 1, text: "" },
                    { lineNumber: 1, startByte: 2, endByte: 2, text: "" },
                    { lineNumber: 1, startByte: 3, endByte: 3, text: "" },
                  ],
                },
              ],
            },
            dir,
          ),
        ).rejects.toBeInstanceOf(File.InvalidPathError)

        const validPlan = await planReplace(
          {
            scope: "matches",
            pattern: "x?",
            path: "text/cat.txt",
            caseSensitive: true,
            regex: true,
            preserveCase: false,
            replacement: "|",
            targets: [
              {
                path: "text/cat.txt",
                excludedLines: [],
                matches: [
                  { lineNumber: 1, startByte: 0, endByte: 0, text: "" },
                  { lineNumber: 1, startByte: 3, endByte: 3, text: "" },
                ],
              },
            ],
          },
          dir,
        )
        expect(validPlan.totalReplacements).toBe(2)
        expect(validPlan.files[0]?.nextContent).toBe("|猫|\n")
      },
    })
  })

  test("GH-02: empty raw usage object yields unknown billing while explicit zero counts yield priced", () => {
    const mockModel = {
      id: "astra",
      providerID: "gh",
      api: {
        id: "astra",
        url: "http://127.0.0.1:19242/v1",
        npm: "@ai-sdk/openai-compatible",
        protocol: "openai-compatible",
      },
      name: "Astra",
      capabilities: {
        temperature: true,
        reasoning: false,
        attachment: false,
        toolcall: true,
        input: { text: true, audio: false, image: false, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      cost: {
        input: 1,
        output: 2,
        cache: { read: 0, write: 0 },
        available: true,
      },
      limit: { context: 128_000, output: 8192 },
      status: "active",
      options: {},
      headers: {},
      release_date: "2026-01-01",
    } as unknown as Provider.Model

    const emptyRaw = Session.getUsage({
      model: mockModel,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        outputTokenDetails: { textTokens: 0, reasoningTokens: 0 },
        raw: {},
      },
    })
    expect(emptyRaw.billing).toBeUndefined()

    const explicitZeros = Session.getUsage({
      model: mockModel,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        outputTokenDetails: { textTokens: 0, reasoningTokens: 0 },
        raw: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      },
    })
    expect(explicitZeros.billing).toEqual({ status: "priced" })
  })

  test("GH-03: embedded TypeScript service resolves a newly created external dependency on demand without restart", () => {
    const dir = makeTempDir("opencorvus-r47-gh03-")
    const onlyDir = path.join(dir, "only")
    mkdirSync(onlyDir, { recursive: true })
    writeFileSync(path.join(onlyDir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true }, files: ["use.ts"] }))
    const useFile = path.join(onlyDir, "use.ts")
    writeFileSync(useFile, 'import { a } from "./dep"\nexport const b: string = a\n')

    const before = tsService.diagnostics(dir, useFile)
    expect(before.some((item) => item.code === 2307)).toBe(true)

    writeFileSync(path.join(onlyDir, "dep.ts"), 'export const a = "ok";\n')

    const after = tsService.diagnostics(dir, useFile)
    expect(after.some((item) => item.code === 2307)).toBe(false)
    const defs = tsService.definition(dir, useFile, 2, 26)
    expect(defs.some((loc) => loc.path.endsWith("dep.ts"))).toBe(true)
  })

  test("GH-04: embedded TypeScript service canonicalizes path casing and avoids spurious TS1261", () => {
    const dir = makeTempDir("opencorvus-r47-gh04-")
    const srcDir = path.join(dir, "src")
    mkdirSync(srcDir, { recursive: true })
    writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, forceConsistentCasingInFileNames: true } }),
    )
    writeFileSync(path.join(srcDir, "values.ts"), 'export const value = "ok"\n')
    const mainFile = path.join(srcDir, "main.ts")
    writeFileSync(mainFile, 'import { value } from "./values"\nexport const out: string = value\n')

    const lower = tsService.diagnostics(dir, mainFile)
    expect(lower.filter((item) => item.severity === "error")).toEqual([])

    const upperAlias = path.join(dir, "SRC", "main.ts")
    const alias = tsService.diagnostics(dir, upperAlias)
    expect(alias.filter((item) => item.code === 1261)).toEqual([])
  })

  test("GH-05: code_intel diagnostics and hover read UTF-16 LE BOM TypeScript files via encoding-aware disk reader", async () => {
    const dir = makeTempDir("opencorvus-r47-gh05-")
    const srcDir = path.join(dir, "src")
    mkdirSync(srcDir, { recursive: true })
    const wideFile = path.join(srcDir, "wide.ts")
    const utf16Bom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("export const total: number = 42;\r\n", "utf16le")])
    writeFileSync(wideFile, utf16Bom)

    const diagRes = await LspManager.queryCodeIntelligence({
      workspaceRoot: dir,
      filePath: wideFile,
      action: "diagnostics",
    })
    const diags = (diagRes.result as { diagnostics: Array<{ code?: number }> }).diagnostics
    expect(diags.filter((d) => d.code === 1490)).toEqual([])

    const hoverRes = await LspManager.queryCodeIntelligence({
      workspaceRoot: dir,
      filePath: wideFile,
      action: "hover",
      line: 1,
      character: 15,
    })
    expect((hoverRes.result as { contents?: { value?: string } } | null)?.contents?.value).toContain("const total: number")
  })
})
