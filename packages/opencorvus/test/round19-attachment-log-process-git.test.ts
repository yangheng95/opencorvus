import { afterAll, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "../src/project/instance"
import { AttachmentStore } from "../src/storage/attachment-store"
import { GitTimeout, resolveGitTimeoutMs } from "../src/util/git"
import { Log } from "../src/util/log"
import { Process } from "../src/util/process"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

describe("Round 19: AttachmentStore extension validation, MIME parsing, and path containment", () => {
  test("unsafe filename extensions fall back to canonical MIME media types and remain readable", async () => {
    await using project = await memoryProject("round19-attachment-ext")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const cases = [
          { filename: "report.png?v=1", mime: "image/png", expectedExt: "png", preservedDisplay: false },
          { filename: "notes.txt#anchor", mime: "text/plain; charset=utf-8", expectedExt: "txt", preservedDisplay: false },
          { filename: "secret.txt:ads", mime: "text/plain", expectedExt: "txt", preservedDisplay: false },
          { filename: "photo.png ", mime: "image/png; profile=srgb", expectedExt: "png", preservedDisplay: false },
          { filename: "..", mime: "text/plain; charset=utf-8", expectedExt: "txt", preservedDisplay: false },
          { filename: ".", mime: "application/json", expectedExt: "json", preservedDisplay: false },
          { filename: `oversized.${"x".repeat(64)}`, mime: "application/json; charset=utf-8", expectedExt: "json", preservedDisplay: true },
          { filename: "nested.a\\..\\b", mime: "text/csv; charset=utf-8", expectedExt: "csv", preservedDisplay: false },
          { filename: "README", mime: "text/markdown; charset=utf-8", expectedExt: "md", preservedDisplay: true },
          { filename: "bad.ext\0tail", mime: "application/x-custom", expectedExt: "bin", preservedDisplay: false },
        ] as const

        for (let index = 0; index < cases.length; index++) {
          const item = cases[index]!
          const bytes = Buffer.from(`round19-payload-${index}`)
          const ref = await AttachmentStore.write(Instance.project.id, bytes, item.mime, item.filename)
          const located = AttachmentStore.nameFromUrl(ref.url)
          expect(located).toEqual({
            projectID: Instance.project.id,
            name: `${ref.sha}.${item.expectedExt}`,
          })
          const verified = await AttachmentStore.readVerifiedReference({
            projectID: Instance.project.id,
            url: ref.url,
            mime: item.mime,
          })
          expect(verified.bytes).toEqual(bytes)
          expect(
            AttachmentStore.displayFilename({
              filename: item.filename,
              mime: item.mime,
              sha: ref.sha,
              index,
            }),
          ).toBe(
            item.preservedDisplay
              ? item.filename
              : `attachment-${index + 1}-${ref.sha.slice(0, 8)}.${item.expectedExt}`,
          )
        }
      },
    })
  })

  test("isMultimodalSupported normalizes parameterized MIME types", () => {
    expect(AttachmentStore.isMultimodalSupported("application/pdf; version=1.7")).toBe(true)
    expect(AttachmentStore.isMultimodalSupported("Image/PNG; profile=srgb")).toBe(true)
    expect(AttachmentStore.isMultimodalSupported("audio/wav; codec=pcm")).toBe(true)
    expect(AttachmentStore.isMultimodalSupported("video/mp4; codecs=avc1")).toBe(true)
    expect(AttachmentStore.isMultimodalSupported("text/plain; charset=utf-8")).toBe(false)
    expect(AttachmentStore.isMultimodalSupported("")).toBe(false)
  })

  test("resolveAbsolute allows direct blob names and rejects traversal, self, nested, NUL, and colon paths", async () => {
    await using project = await memoryProject("round19-attachment-resolve")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const validName = `${"a".repeat(64)}.png`
        const validPath = AttachmentStore.resolveAbsolute(Instance.project.id, validName)
        expect(validPath).toBeDefined()
        const storageDir = path.dirname(validPath!)
        const dirLeaf = path.basename(storageDir)
        expect(path.basename(validPath!)).toBe(validName)

        const rejected = [
          "",
          ".",
          "..",
          "../secret.txt",
          `../${dirLeaf}-sibling/secret.txt`,
          `..\\${dirLeaf}-sibling\\secret.txt`,
          "sub/file.png",
          ".derived/image-preview/test.webp",
          "a\\b.png",
          `${"a".repeat(64)}.png\0.txt`,
          "C:evil.png",
          `${"a".repeat(64)}.txt:ads`,
        ]
        for (const candidate of rejected) {
          expect(AttachmentStore.resolveAbsolute(Instance.project.id, candidate)).toBeUndefined()
        }
      },
    })
  })
})

describe("Round 19: Log.read boundary handling and Log.files concurrent ENOENT resilience", () => {
  test("Log.read returns [] for non-positive or non-finite line limits and preserves FileNotFoundError", async () => {
    await Log.close()
    await Log.init({ print: false, dev: true })
    const logger = Log.create({ service: "round19-log-tail" })
    logger.info("line-1")
    logger.info("line-2")
    logger.info("line-3")
    await Log.flush()

    expect((await Log.read({ lines: 0 })).lines).toEqual([])
    expect((await Log.read({ lines: -5 })).lines).toEqual([])
    expect((await Log.read({ lines: 0.5 })).lines).toEqual([])
    expect((await Log.read({ lines: Number.NaN })).lines).toEqual([])

    const tail = (await Log.read({ lines: 2 })).lines.map((line) => JSON.parse(line).message)
    expect(tail).toEqual(["line-2", "line-3"])

    await expect(Log.read({ file: "missing-round19-check.log", lines: 0 })).rejects.toThrow(Log.FileNotFoundError)
  })

  test("Log.files skips entries removed concurrently with ENOENT during stat", async () => {
    await Log.close()
    await Log.init({ print: false, dev: true })
    const logger = Log.create({ service: "round19-log-files" })
    logger.info("active-file")
    await Log.flush()

    const vanishingName = `vanishing-round19-${process.pid}-${Date.now()}.log`
    const vanishingPath = path.join(Log.directory(), vanishingName)
    await fs.writeFile(vanishingPath, "ephemeral\n")

    const realStat = fs.stat.bind(fs)
    using _statSpy = spyOn(fs, "stat").mockImplementation((async (target: Parameters<typeof fs.stat>[0], ...rest: any[]) => {
      if (String(target) === vanishingPath) {
        throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${vanishingPath}'`), {
          code: "ENOENT",
        })
      }
      return await (realStat as (...args: any[]) => ReturnType<typeof fs.stat>)(target, ...rest)
    }) as typeof fs.stat)

    try {
      const files = await Log.files()
      expect(files.some((item) => item.current)).toBe(true)
      expect(files.map((item) => item.name)).toContain(path.basename(Log.file()))
    } finally {
      await fs.rm(vanishingPath, { force: true })
    }
  })
})

describe("Round 19: Process empty-command guard and Git timeout resolver", () => {
  test("Process.runHost and Process.runTask reject empty argv with Command is required", async () => {
    await expect(Process.runHost([])).rejects.toThrow("Command is required")
    await expect(Process.runTask({ taskID: "round19-empty-cmd", cwd: process.cwd() }, [])).rejects.toThrow(
      "Command is required",
    )
  })

  test("resolveGitTimeoutMs follows explicit timeoutMs > timeoutProfile > GitTimeout.default", () => {
    expect(resolveGitTimeoutMs({})).toBe(GitTimeout.default)
    expect(resolveGitTimeoutMs({ timeoutProfile: "fast" })).toBe(GitTimeout.fast)
    expect(resolveGitTimeoutMs({ timeoutProfile: "default" })).toBe(GitTimeout.default)
    expect(resolveGitTimeoutMs({ timeoutProfile: "network" })).toBe(GitTimeout.network)
    expect(resolveGitTimeoutMs({ timeoutProfile: "fast", timeoutMs: 4321 })).toBe(4321)
  })
})
