import { afterAll, expect, spyOn, test } from "bun:test"
import { realpathSync } from "node:fs"
import { decodeReadOutput } from "@opencorvus-ai/transport-protocol"
import fs from "node:fs/promises"
import path from "node:path"
import { OciTaskContainerUnavailableError } from "../src/execution-capsule/oci-task-container"
import { File } from "../src/file"
import { FileTime } from "../src/file/time"
import { isSpeculativeStreamReadOnlyBuiltin } from "../src/permission/invocation"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { toolFailureCauseFromUnknown } from "../src/session/tool-failure-cause"
import { ReadTool, taskFileStatOrMissing } from "../src/tool/read"
import { Tool } from "../src/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

async function readContext(): Promise<Tool.Context> {
  const session = await Session.create({ kind: "assistant", title: "Missing read path contract" })
  return {
    sessionID: session.id,
    messageID: "message_read_missing_path_contract",
    callID: "tool_read_missing_path_contract",
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    metadata() {},
    executionAuthority: { kind: "conversation", sessionID: session.id, projectID: Instance.project.id, directory: Instance.directory },
    executionSurface: Tool.executionSurface(["read"], []),
  }
}

test("Read Tool preserves typed Execution Capsule runtime failures", async () => {
  const unavailable = new OciTaskContainerUnavailableError("Task Container exited before stat")
  let received: unknown
  try {
    await taskFileStatOrMissing(async () => {
      throw unavailable
    })
  } catch (error) {
    received = error
  }
  expect(received).toBe(unavailable)
})

test("Read Tool reports canonical missing paths and preserves nearby-path guidance", async () => {
  await using project = await memoryProject("read-missing-path-contract")
  await Instance.provide({ directory: project.path, fn: async () => {
    await fs.mkdir(path.join(project.path, "docs"))
    const suggestion = path.join(project.path, "docs", "brief.md")
    await fs.writeFile(suggestion, "Source facts\n")
    const ctx = await readContext()
    const reader = await ReadTool.init()
    for (const [relative, guidance] of [
      ["new-directory/brief.md", ""],
      ["docs/brief", `\n\nDid you mean one of these?\n${suggestion}`],
    ]) {
      const requested = path.resolve(project.path, relative)
      const message = `File not found: ${requested}${guidance}`
      const error = await reader.execute({ filePath: relative }, ctx).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(File.EntryNotFoundError)
      expect((error as InstanceType<typeof File.EntryNotFoundError>).toObject()).toEqual({
        name: "FileNotFoundError", data: { path: requested, message },
      })
      expect(toolFailureCauseFromUnknown({ error, originSite: "read-contract", classification: "tool-execution" })).toEqual({
        kind: "tool-execution",
        name: "FileNotFoundError",
        message: `FileNotFoundError: ${message}`,
        originSite: "read-contract",
        classification: "tool-execution",
        data: { canonical_error_metadata: { path: requested } },
      })
    }
    expect(await fs.readFile(suggestion, "utf8")).toBe("Source facts\n")
  } })
}, 30_000)

test("streaming batch eligibility resolves one root and the literal files returned by read", async () => {
  await using project = await memoryProject("streaming-read-paths")
  await Instance.provide({ directory: project.path, fn: async () => {
    const plain = path.join(project.path, "notes.txt")
    const spaced = path.join(project.path, " notes.txt")
    await fs.writeFile(plain, "plain")
    await fs.writeFile(spaced, "header\nspaced")
    const args = { files: ["notes.txt", { filePath: " notes.txt", offset: 2 }] }
    const result = await (await ReadTool.init()).execute(args, await readContext())
    expect(decodeReadOutput(result.output, result.metadata)?.sections).toMatchObject([
      { path: plain, body: "1: plain" },
      { path: spaced, body: "2: spaced" },
    ])
    using resolved = spyOn(realpathSync, "native")
    expect(isSpeculativeStreamReadOnlyBuiltin("read", args, project.path)).toBe(true)
    expect(resolved.mock.calls.map(([file]) => file)).toEqual([project.path, plain, spaced])
  } })
}, 30_000)

test("missing workspace items keep their positions across text, directories, original images and crops", async () => {
  await using project = await memoryProject("read-partial-window")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init()
    const ctx = await readContext()
    const target = (name: string) => path.join(project.path, name)
    await fs.mkdir(target("图"))
    await fs.copyFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons/128x128.png"), target("图/logo.png"))
    await fs.writeFile(target("rows.txt"), "A\nB\nC")
    const crop = { filePath: "图/logo.png", imageRegion: { x1: 0, y1: 500, x2: 1000, y2: 1000 } }
    const mixed = await reader.execute({ files: [
      "补交.txt", "图/logo.png", { filePath: "rows.txt", offset: 2, limit: 1 }, "图", "other.png", crop,
    ] }, ctx)
    expect(decodeReadOutput(mixed.output, mixed.metadata)?.sections).toMatchObject([
      { kind: "missing", path: target("补交.txt"), body: "Read item 1: File not found." },
      { kind: "binary", body: "Read item 2 -> Tool attachment 1\nImage read successfully" },
      { kind: "file", body: "2: B" },
      { kind: "directory", body: "logo.png" },
      { kind: "missing", path: target("other.png"), body: "Read item 5: File not found." },
      { kind: "binary", body: expect.stringContaining("Read item 6 -> Tool attachment 2\nImage region") },
    ])
    expect(mixed.metadata).toMatchObject({
      batchCount: 6, missingIndexes: [0, 4], readType: "text", lines: 2, totalLines: 4,
      revisions: [FileTime.get(ctx.sessionID, target("rows.txt"))],
      snapshots: [
        { index: 1, source: { url: mixed.attachments![0]!.url } },
        { index: 5, source: { url: mixed.attachments![0]!.url }, imageRegion: { detail: { url: mixed.attachments![1]!.url } } },
      ],
    })
    expect(mixed.sources).toMatchObject(
      ["图/logo.png", "rows.txt", "图/logo.png"].map(name => ({ type: "source-file", path: target(name) })),
    )
    const images = await reader.execute({ files: [crop, "other.png"] }, ctx)
    expect(images.metadata).toMatchObject({ batchCount: 2, missingIndexes: [1], readType: "binary", lines: 0, totalLines: 0 })
    await fs.writeFile(target("补交.txt"), "Added")
    await fs.copyFile(target("图/logo.png"), target("other.png"))
    const next = await reader.execute({ files: ["补交.txt", "other.png"] }, ctx)
    expect(decodeReadOutput(next.output, next.metadata)?.sections).toMatchObject([
      { kind: "file", body: "1: Added" },
      { kind: "binary", body: "Read item 2 -> Tool attachment 1\nImage read successfully" },
    ])
  } })
}, 30_000)

test("a fully missing batch reports its paths under the first canonical error", async () => {
  await using project = await memoryProject("read-batch-failure")
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await readContext()
    const reader = await ReadTool.init()
    const paths = ["first.md", "second.md"].map((name) => path.join(project.path, name))
    const error = await reader.execute({ files: paths }, ctx).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(File.EntryNotFoundError)
    expect((error as InstanceType<typeof File.EntryNotFoundError>).toObject()).toEqual({
      name: "FileNotFoundError", data: { path: paths[0], message: paths.map((p) => `File not found: ${p}`).join("\n") },
    })
  } })
}, 30_000)

test("a hard failure after reading new bytes preserves the last delivered revision", async () => {
  await using project = await memoryProject("read-batch-revision")
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await readContext()
    const reader = await ReadTool.init()
    const filePath = path.join(project.path, "first.md")
    await fs.writeFile(filePath, "Delivered")
    const first = await reader.execute({ filePath }, ctx)
    await fs.writeFile(filePath, "Changed")
    await expect(reader.execute({ files: [filePath, { filePath, imageRegion: { x1: 0, y1: 0, x2: 500, y2: 500 } }] }, ctx))
      .rejects.toThrow("imageRegion requires a raster image file.")
    expect(first.metadata).toMatchObject({ revisions: [FileTime.get(ctx.sessionID, filePath)] })
  } })
}, 30_000)
