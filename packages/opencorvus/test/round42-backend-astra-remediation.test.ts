import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Patch } from "@/patch"
import { createTextFileDecoder } from "@/tool/text-file"
import { documentDiagnostics } from "@/lsp/typescript-service"
import { PURE_MEMORY_WEB_GLOBALS_JS } from "@/tool/run-script-web-globals"

describe("Round 42 Wave 206 backend Astra remediation contracts", () => {
  test("FP-05: TypeScript LSP reflects unsaved draft buffer diagnostics immediately before saving", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "r42-fp05-"))
    try {
      const target = path.join(tmp, "reconcile.ts")
      await fs.writeFile(target, "export const expected: number = 1240;\n", "utf8")

      const validDisk = documentDiagnostics(tmp, target)
      expect(validDisk.filter((d) => d.code === 2322)).toEqual([])

      const invalidDraft = documentDiagnostics(tmp, target, 'export const expected: number = "not final";\n')
      expect(invalidDraft.some((d) => d.code === 2322)).toBe(true)

      const validDraftAgain = documentDiagnostics(tmp, target, "export const expected: number = 1240;\n")
      expect(validDraftAgain.filter((d) => d.code === 2322)).toEqual([])
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test("FN-01: Patch.parsePatch preserves trailing NBSP in filenames instead of collapsing to sibling", () => {
    const parsed = Patch.parsePatch(
      "*** Begin Patch\n*** Update File: sales.txt\u00a0\n@@\n-old\n+new\n*** End Patch",
    )
    expect(parsed.hunks).toHaveLength(1)
    expect(parsed.hunks[0]?.path).toBe("sales.txt\u00a0")
  })

  test("FN-03: createTextFileDecoder permits .dat filename when declared mime is decodable text/csv", () => {
    const decode = createTextFileDecoder("prices.dat", { mime: "text/csv" })
    const bytes = new TextEncoder().encode("name,price\r\ndesk,8\r\n")
    expect(decode(bytes, false)).toBe("name,price\r\ndesk,8\r\n")
  })

  test("FN-05: run-script TextDecoder polyfill decodes UTF-8 sequences split across { stream: true } chunks", () => {
    const sandboxGlobal: Record<string, unknown> = {}
    const init = new Function("globalThis", PURE_MEMORY_WEB_GLOBALS_JS)
    init(sandboxGlobal)
    const TD = sandboxGlobal.TextDecoder as new () => {
      decode: (input?: Uint8Array, options?: { stream?: boolean }) => string
    }
    const decoder = new TD()
    const out = decoder.decode(Uint8Array.of(226), { stream: true }) + decoder.decode(Uint8Array.of(130, 172))
    expect(out).toBe("€")
  })
})
