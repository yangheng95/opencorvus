import { describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { Identifier } from "@/id/id"
import { observeRelocationTree, verifyRelocationTargets } from "@/util/file-relocation"
import { Log } from "@/util/log"
import { buildLogSupportBundle } from "@/util/log-support-bundle"
import { tmpdir } from "./fixture/fixture"

describe("Round 40: Identifier compact timestamp overflow non-poisoning contract", () => {
  test("preserves per-prefix counter state when compact timestamp overflows so subsequent Date.now() calls succeed", () => {
    const compactOverflowTs = Number(62n ** 8n)
    expect(() => Identifier.create("note", false, compactOverflowTs)).toThrow(
      `ID timestamp exceeds compact field: ${compactOverflowTs}`,
    )
    const ascAfterOverflow = Identifier.create("note", false)
    expect(Identifier.isCanonical("note", ascAfterOverflow)).toBe(true)
    expect(Identifier.timestamp(ascAfterOverflow)).toBeGreaterThan(1_700_000_000_000)

    expect(() => Identifier.create("brief", true, compactOverflowTs)).toThrow(
      `ID timestamp exceeds compact field: ${compactOverflowTs}`,
    )
    const descAfterOverflow = Identifier.create("brief", true)
    expect(Identifier.isCanonical("brief", descAfterOverflow)).toBe(true)
  })
})

describe("Round 40: buildLogSupportBundle prototype safety, deterministic totals, and vanished log resilience", () => {
  test("preserves __proto__ log keys safely, sorts total levelCounts deterministically, and skips vanished rotated logs", async () => {
    await Log.init({ print: false, dev: true, level: "INFO" })
    const logDir = Log.directory()
    const currentFile = Log.file()
    const rotatedPath = path.join(logDir, `2026-12-11T000001-${crypto.randomUUID().slice(0, 8)}.log`)
    const vanishedPath = path.join(logDir, `2026-12-11T000000-${crypto.randomUUID().slice(0, 8)}.log`)
    const protoLine =
      '{"time":"2026-12-11T00:00:01.000Z","level":"warn","service":"round40","message":"proto-test","__proto__":{"polluted":true},"zebra":1}\n'
    const infoLine =
      '{"time":"2026-12-11T00:00:02.000Z","level":"info","service":"round40","message":"info-test"}\n'

    await fs.writeFile(rotatedPath, protoLine + infoLine, "utf8")
    await fs.writeFile(vanishedPath, infoLine, "utf8")

    const originalReadFile = fs.readFile.bind(fs)
    const readFileSpy = spyOn(fs, "readFile").mockImplementation((async (filePath: Parameters<typeof fs.readFile>[0], options?: Parameters<typeof fs.readFile>[1]) => {
      if (typeof filePath === "string" && path.resolve(filePath) === path.resolve(vanishedPath)) {
        throw Object.assign(new Error(`ENOENT: vanished rotated log ${vanishedPath}`), { code: "ENOENT" })
      }
      return originalReadFile(filePath, options as never)
    }) as typeof fs.readFile)

    try {
      const bundle = await buildLogSupportBundle()
      const controlled = new Set([currentFile, rotatedPath, vanishedPath].map((file) => path.basename(file)))
      const included = bundle.manifest.files.filter((entry) => controlled.has(entry.name))
      expect(included.map((entry) => entry.name).sort()).toEqual([path.basename(currentFile), path.basename(rotatedPath)].sort())
      const rotatedManifest = included.find((entry) => entry.name === path.basename(rotatedPath))!
      expect(rotatedManifest).toMatchObject({ lineCount: 2, parsedLineCount: 2, levelCounts: { INFO: 1, WARN: 1 } })
      const files = bundle.manifest.files
      expect(bundle.manifest.totals).toMatchObject({
        fileCount: files.length,
        lineCount: files.reduce((sum, file) => sum + file.lineCount, 0),
        byteCount: files.reduce((sum, file) => sum + file.size, 0),
      })
      expect(Object.keys(bundle.manifest.totals.levelCounts)).toEqual(
        [...Object.keys(bundle.manifest.totals.levelCounts)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      )

      const zip = new ZipReader(new Uint8ArrayReader(bundle.bytes))
      let formattedRotated = ""
      try {
        const entries = await zip.getEntries()
        const expected = ["README.txt", "manifest.json", ...files.flatMap((file) => [file.rawPath, file.formattedPath])]
        expect(entries.map((entry) => entry.filename).sort()).toEqual(expected.sort())
        for (const entry of entries) {
          if (!("getData" in entry) || typeof entry.getData !== "function") continue
          if (entry.filename === rotatedManifest.rawPath) {
            expect(await entry.getData(new TextWriter())).toBe(protoLine + infoLine)
          }
          if (entry.filename === rotatedManifest.formattedPath) formattedRotated = await entry.getData(new TextWriter())
        }
      } finally {
        await zip.close()
      }
      expect(formattedRotated).toContain('"__proto__": {')
      expect(formattedRotated).toContain('"polluted": true')
      expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
    } finally {
      readFileSpy.mockRestore()
      await fs.rm(rotatedPath, { force: true }).catch(() => undefined)
      await fs.rm(vanishedPath, { force: true }).catch(() => undefined)
    }
  })
})

describe("Round 40: verifyRelocationTargets tree verification", () => {
  test("verifies source and future relocation trees cleanly within allowed roots", async () => {
    await using root = await tmpdir()
    const sourceDir = path.join(root.path, "source-dir")
    const targetDir = path.join(root.path, "target-dir")
    await fs.mkdir(sourceDir, { recursive: true })
    await fs.writeFile(path.join(sourceDir, "hello.txt"), "world", "utf8")

    const tree = await observeRelocationTree(sourceDir)
    const rootReal = await fs.realpath(root.path)
    const allowed = (position: string) => {
      const normalizedRoot = process.platform === "win32" ? rootReal.toLowerCase() : rootReal
      const normalizedPos = process.platform === "win32" ? position.toLowerCase() : position
      return normalizedPos === normalizedRoot || normalizedPos.startsWith(normalizedRoot + path.sep)
    }

    await verifyRelocationTargets({
      file: sourceDir,
      tree,
      phase: "source",
      allowed,
      fail: (error) => new Error(`relocation failed: ${error.reason}`),
    })
    await verifyRelocationTargets({
      file: targetDir,
      tree,
      phase: "future",
      targetRoot: targetDir,
      allowed,
      fail: (error) => new Error(`relocation failed: ${error.reason}`),
    })
    expect(tree.members.size).toBe(2)
  })
})
