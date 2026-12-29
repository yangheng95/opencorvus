import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { coerceSingleChoice } from "@/cli/cmd/attach-options"
import { Instance } from "@/project/instance"
import { workspaceProblems } from "@/lsp/typescript-service"
import { createIgnoreMatcher } from "@/file/paths"

describe("Round 38 Backend Astra Remediation (Wave 198)", () => {
  test("EW-05: coerceSingleChoice rejects repeated --format flags", () => {
    const coerce = coerceSingleChoice(["text", "json"] as const, "--format")
    expect(coerce("json")).toBe("json")
    expect(coerce("text")).toBe("text")
    expect(() => coerce(["json", "json"])).toThrow(/may only be specified once/i)
  })

  test("EX-04: createIgnoreMatcher skips an .ignore directory without throwing EISDIR", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "oc-r38-ignore-dir-"))
    try {
      mkdirSync(path.join(dir, ".ignore"))
      writeFileSync(path.join(dir, "after.txt"), "hello\n")
      const matcher = await Instance.provide({
        directory: dir,
        fn: () => createIgnoreMatcher(dir, dir, false),
      })
      expect(matcher("after.txt", false)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("EX-05: workspaceDiagnostics discovers errors in referenced TypeScript projects", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "oc-r38-ts-refs-"))
    try {
      writeFileSync(
        path.join(dir, "tsconfig.json"),
        JSON.stringify({ files: [], references: [{ path: "./app" }] }),
      )
      mkdirSync(path.join(dir, "app"))
      writeFileSync(
        path.join(dir, "app", "tsconfig.json"),
        JSON.stringify({ compilerOptions: { composite: true, strict: true, noEmit: true }, include: ["*.ts"] }),
      )
      writeFileSync(path.join(dir, "app", "bad.ts"), 'export const wrong: number = "bad";\n')
      const result = await workspaceProblems(dir)
      expect(result.totalErrors).toBeGreaterThanOrEqual(1)
      expect(result.files.some((f) => f.path.replace(/\\/g, "/") === "app/bad.ts")).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
