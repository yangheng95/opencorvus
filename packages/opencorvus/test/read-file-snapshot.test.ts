import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import { recordedAttachmentEndpoint } from "@opencorvus-ai/transport-protocol"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { ConfigPaths } from "@/config/paths"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { FileTime } from "@/file/time"
import type { Provider } from "@/provider/provider"
import { AttachmentRoutes } from "@/server/routes/attachment"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { AttachmentStore } from "@/storage/attachment-store"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { EditTool } from "@/tool/edit"
import { ReadTool } from "@/tool/read"
import { WriteTool } from "@/tool/write"
import { Tool } from "@/tool/tool"
import { acquireProcessLock } from "@/util/process-lock"
import { VisionInspectTool } from "@/vision-toolkit/tools"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

async function context(task = false): Promise<Tool.Context> {
  const session = task
    ? Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "File snapshot" })
    : await Session.create({ kind: "assistant", title: "File snapshot" })
  const taskID = task ? Identifier.ascending("task") : undefined
  if (taskID) {
    const now = Date.now(), packageRevision = { scope: "built_in" as const, projectID: null, namespace: "builtin",
      id: "base", version: "2026.08.06.1", packageDigest: "a".repeat(64) }
    persistEstablishedTask({ taskID, rootSession: session, now, title: "File snapshot", request: "Snapshot exact local bytes",
      productPillar: "code", metadata: {}, projectID: Instance.project.id, packageRevision,
      executionCapsuleBinding: await prepareTaskProcessBinding({ mode: "native", taskID, projectID: Instance.project.id,
        rootDirectory: Instance.directory, packageRevisionSHA256: packageRevision.packageDigest, timeCreated: now }),
    })
  }
  return { sessionID: session.id, messageID: "msg_file_snapshot", callID: "call_file_snapshot", agent: "coding",
    abort: new AbortController().signal, messages: [], metadata() {}, executionSurface: Tool.executionSurface(["read"], []),
    executionAuthority: taskID
      ? { kind: "task", sessionID: session.id, projectID: Instance.project.id, taskID, directory: Instance.directory }
      : { kind: "conversation", sessionID: session.id, projectID: Instance.project.id, directory: Instance.directory },
  }
}

function reference(result: Awaited<ReturnType<Awaited<ReturnType<typeof ReadTool.init>>["execute"]>>) {
  if (!("source" in result.metadata) || !recordedAttachmentEndpoint(result.metadata.source)) {
    throw new Error("Expected a single file snapshot")
  }
  return result.metadata.source as AttachmentStore.Reference
}

for (const task of [false, true]) {
  test(`a ${task ? "Task" : "conversation"} batch reports a damaged receipt while an earlier image is locked`, async () => {
    await using project = await memoryProject("batch-receipt-" + task)
    await Instance.provide({ directory: project.path, fn: async () => {
      const reader = await ReadTool.init(), ctx = await context(task)
      const projectID = Instance.project.id
      const icon = (name: string) => fs.readFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons", name))
      const [first, second] = await Promise.all([icon("128x128.png"), icon("128x128@2x.png")])
      const locked = await AttachmentStore.write(projectID, first, "image/png", "first.png")
      const broken = await AttachmentStore.write(projectID, second, "image/png", "second.png")
      const name = (ref: AttachmentStore.Reference) => AttachmentStore.nameFromUrl(ref.url)!.name
      const original = (ref: AttachmentStore.Reference) => AttachmentStore.resolveAbsolute(projectID, name(ref))!
      await fs.writeFile(path.join(project.path, "copy.png"), first)
      await fs.writeFile(original(broken) + ".metadata.json", '{"mime":')
      const release = await acquireProcessLock(original(locked), { realpath: false })
      try {
        for (const files of [[locked.url, broken.url, locked.url], ["copy.png", broken.url]]) {
          await expect(reader.execute({ files }, { ...ctx, abort: AbortSignal.timeout(4_000) }))
            .rejects.toThrow(`AttachmentStore.readReference: malformed metadata for ${projectID}/${name(broken)}`)
        }
      } finally {
        await release()
      }
      await AttachmentStore.write(projectID, second, broken.mime, broken.filename)
      const result = await reader.execute({ files: [locked.url, broken.url, "copy.png"] }, ctx)
      expect(result.attachments?.map(item => [item.filename, item.url])).toEqual([
        ["first.png", locked.url], ["second.png", broken.url], ["copy.png", locked.url],
      ])
    } })
  }, 30_000)

  test(`a ${task ? "Task" : "conversation"} can edit copies while published originals stay read-only`, async () => {
    await using project = await memoryProject("attachment-target-" + task)
    const config = ConfigPaths.projectFile(project.path)
    await fs.mkdir(path.dirname(config), { recursive: true })
    await fs.writeFile(config, JSON.stringify({ sandbox: { mode: "full-access" } }))
    await Instance.provide({ directory: project.path, fn: async () => {
      const ctx = { ...await context(task), executionSurface: Tool.executionSurface(["read", "write", "edit", "apply_patch"], []) }
      const projectID = Instance.project.id
      const bytes = Buffer.from("original\n")
      const source = await AttachmentStore.write(projectID, bytes, "text/plain", "original.txt")
      const revised = await AttachmentStore.write(projectID, Buffer.from("revision\n"), "text/plain", "revision.txt")
      const { name } = AttachmentStore.nameFromUrl(source.url)!
      const filePath = AttachmentStore.resolveAbsolute(projectID, name)!
      const directory = path.join(project.path, "published")
      await fs.symlink(path.dirname(filePath), directory, process.platform === "win32" ? "junction" : "dir")
      const alias = path.join(directory, name)
      const copy = path.join(project.path, name)
      const reader = await ReadTool.init(), writer = await WriteTool.init()
      const editor = await EditTool.init(), patcher = await ApplyPatchTool.init()
      const readOnly = (target: string) => ({
        name: "FileInvalidPathError", data: { path: target, message: `Cannot edit read-only file: ${target}` },
      })

      await reader.execute({ filePath }, ctx)
      await expect(writer.execute({ filePath, content: "revision\n" }, ctx)).rejects.toMatchObject(readOnly(filePath))
      await expect(writer.execute({ filePath, attachmentUrl: revised.url, expectedAttachmentUrl: source.url }, ctx))
        .rejects.toMatchObject(readOnly(filePath))
      await expect(editor.execute({ filePath: alias, oldString: "original", newString: "revision" }, ctx))
        .rejects.toMatchObject(readOnly(alias))

      await writer.execute({ filePath: copy, attachmentUrl: source.url }, ctx)
      const patchText = [
        "*** Begin Patch", "*** Update File: " + name, "@@", "-original", "+revision",
        "*** Delete File: published/" + name, "*** End Patch",
      ].join("\n")
      await expect(patcher.execute({ patchText }, ctx)).rejects.toMatchObject(readOnly(alias))
      expect(await fs.readFile(copy)).toEqual(bytes)
      await writer.execute({ filePath: copy, attachmentUrl: revised.url, expectedAttachmentUrl: source.url }, ctx)
      expect(await fs.readFile(copy, "utf8")).toBe("revision\n")
      expect(await AttachmentStore.readVerifiedReference({ projectID, url: source.url })).toEqual({ reference: source, bytes })
    } })
  }, 30_000)

  test(`a ${task ? "Task" : "conversation"} read verifies the full attachment before delivering a page or snapshot`, async () => {
    await using project = await memoryProject("read-integrity-" + task)
    await Instance.provide({ directory: project.path, fn: async () => {
      const reader = await ReadTool.init(), ctx = await context(task)
      const projectID = Instance.project.id
      const prefix = "first line\n" + "x".repeat(80_000) + "\n"
      const bytes = Buffer.from(prefix + "confirmed")
      const file = await AttachmentStore.write(projectID, bytes, "text/plain", "original.txt")
      const { name } = AttachmentStore.nameFromUrl(file.url)!
      const absolute = AttachmentStore.resolveAbsolute(projectID, name)!
      const first = await reader.execute({ filePath: file.url, limit: 1 }, ctx)
      expect(first.metadata).toMatchObject({ preview: "first line", truncated: true, totalLines: 3 })
      const initial = FileTime.get(ctx.sessionID, absolute)
      expect(first.metadata).toMatchObject({ revisions: [initial] })

      const local = path.join(project.path, "earlier.txt")
      await fs.writeFile(local, "first observation")
      const earlier = await reader.execute({ filePath: local }, ctx)
      await fs.writeFile(local, "later observation")
      await fs.writeFile(absolute, prefix + "corrupted")
      const error = `attachment blob digest does not match canonical metadata: ${file.url}`
      await expect(reader.execute({ filePath: file.url, limit: 1 }, ctx)).rejects.toThrow(error)
      await expect(reader.execute({ filePath: absolute, asAttachment: true }, ctx)).rejects.toThrow(error)
      await expect(reader.execute({ files: [local, { filePath: `attachment:${name}`, limit: 1 }] }, ctx))
        .rejects.toThrow(error)
      expect(FileTime.get(ctx.sessionID, absolute)).toBe(initial)
      expect(earlier.metadata).toMatchObject({ revisions: [FileTime.get(ctx.sessionID, local)] })
      await fs.writeFile(absolute, "short")
      await expect(reader.execute({ filePath: file.url }, ctx))
        .rejects.toThrow(`attachment blob does not match canonical metadata: ${file.url}`)
      await AttachmentStore.write(projectID, bytes, file.mime, file.filename)
      expect(reference(await reader.execute({ filePath: file.url, asAttachment: true }, ctx))).toEqual(file)
      const restored = await reader.execute({ files: [local, { filePath: file.url, offset: 3 }] }, ctx)
      expect(restored.output).toContain("3: confirmed")
      expect(restored.metadata).toMatchObject({ revisions: [FileTime.get(ctx.sessionID, local), initial] })
    } })
  }, 30_000)
}

test("a Task reports the requested reference when both comparison sources are missing", async () => {
  await using project = await memoryProject("task-comparison-sources")
  await Instance.provide({ directory: project.path, fn: async () => {
    const tool = await VisionInspectTool.init()
    const ctx = { ...await context(true), executionSurface: Tool.executionSurface(["vision_inspect"], []) }
    const deep = path.join(project.path, "drafts", "redesign", "desktop", "dark", "source.png")
    const shallow = path.join(project.path, "preview.png")
    for (const [filePath, comparePath] of [[deep, shallow], [shallow, deep]] as const) {
      await expect(tool.execute({ action: "diff", filePath, comparePath }, ctx)).rejects.toMatchObject({
        name: "FileNotFoundError", data: { path: filePath, message: `File not found: ${filePath}` },
      })
    }
  } })
}, 30_000)

test("an attachment locator identifies a file even when its path has become a directory", async () => {
  await using project = await memoryProject("attachment-directory")
  await Instance.provide({ directory: project.path, fn: async () => {
    const file = await AttachmentStore.write(Instance.project.id, Buffer.from("letter"), "text/plain", "letter.txt")
    const { projectID, name } = AttachmentStore.nameFromUrl(file.url)!
    const absolute = AttachmentStore.resolveAbsolute(projectID, name)!
    await fs.rename(absolute, absolute + ".preserved")
    await fs.mkdir(absolute)
    const reader = await ReadTool.init(), ctx = await context()
    const error = `attachment ${projectID}/${name} is not a file`
    await expect(reader.execute({ filePath: file.url }, ctx)).rejects.toThrow(error)
    await expect(reader.execute({ files: [file.url] }, ctx)).rejects.toThrow(error)
  } })
})

test("an explicit renamed snapshot supplies its own named download action", async () => {
  await using project = await memoryProject("named-file-snapshot")
  await Instance.provide({ directory: project.path, fn: async () => {
    const bytes = Buffer.from([0x50, 0x4b, 255]), reader = await ReadTool.init(), ctx = await context()
    const names = ["原包.zip", "复核 #1 (O'Brien)🙂%.zip"]
    const results: AttachmentStore.Reference[] = []
    for (const filename of names) {
      const filePath = path.join(project.path, filename)
      await fs.writeFile(filePath, bytes)
      const result = await reader.execute({ filePath, asAttachment: true }, ctx), source = reference(result)
      const downloadUrl = `${source.url}?${new URLSearchParams({ download: filename })}`
      expect(result.metadata).toMatchObject({ source: { filename }, downloadUrl })
      expect(result.output).toBe("File snapshot saved; contents have not been decoded.\n" + JSON.stringify({ source, downloadUrl }, null, 2))
      results.push(source)
    }
    expect(results[1]).toEqual({ ...results[0]!, filename: names[1]! })
    expect((await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: results[1]!.url })).reference)
      .toEqual(results[0]!)
  } })
}, 30_000)

test("an actual ZIP snapshot downloads its exact immutable bytes and original Unicode filename", async () => {
  await using project = await memoryProject("zip-download-snapshot")
  await Instance.provide({ directory: project.path, fn: async () => {
    const output = new Uint8ArrayWriter(), archive = new ZipWriter(output)
    await archive.add("交接说明.md", new TextReader("# 原始交接\r\n金额保持17.65\r\n"))
    await archive.close()
    const bytes = Buffer.from(await output.getData()), filename = "交接包 #1🙂.zip", filePath = path.join(project.path, filename)
    await fs.writeFile(filePath, bytes)
    const result = await (await ReadTool.init()).execute({ filePath, asAttachment: true }, await context()), ref = reference(result)
    expect(ref).toMatchObject({ mime: "application/zip", filename, size: bytes.length })
    expect(result.metadata).toMatchObject({ readType: "binary", lines: 0, totalLines: 0, truncated: false, source: ref })
    expect(result.output).toBe("File snapshot saved; contents have not been decoded.\n" + JSON.stringify({ source: ref,
      downloadUrl: `${ref.url}?${new URLSearchParams({ download: filename })}` }, null, 2))
    expect(result.sources![0]).toMatchObject({ path: filePath, title: filename, provider: "opencorvus-read" })
    expect((await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: ref.url })).bytes).toEqual(bytes)
    await fs.writeFile(filePath, "source changed after publication")
    const app = new Hono().route("/attachment", AttachmentRoutes())
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: async request => Instance.provide({ directory: project.path, fn: () => app.fetch(request) }),
    })
    try {
      const response = await fetch(new URL(ref.url, server.url))
      expect({ status: response.status, mime: response.headers.get("content-type"),
        disposition: response.headers.get("content-disposition"), bytes: Buffer.from(await response.arrayBuffer()) })
        .toEqual({ status: 200, mime: "application/octet-stream",
          disposition: `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`, bytes })
    } finally { await server.stop(true) }
  } })
}, 30_000)

test.each([false, true])("explicit opaque snapshots preserve malformed text bytes under Task authority %s", async (task) => {
  await using project = await memoryProject("opaque-file-snapshot")
  await Instance.provide({ directory: project.path, fn: async () => {
    const bytes = Buffer.from([0xff, 0, 0xe4, 0x80]), filePath = path.join(project.path, "原始数据.txt")
    await fs.writeFile(filePath, bytes)
    const reader = await ReadTool.init(), ctx = await context(task)
    const result = await reader.execute({ filePath, asAttachment: true }, ctx), ref = reference(result)
    expect(ref).toMatchObject({ mime: "text/plain", filename: "原始数据.txt", size: 4 })
    expect((await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: ref.url })).bytes).toEqual(bytes)
    expect(await Message.toolResultToModelOutput({ toolCallId: ctx.callID, output: result }, {} as Provider.Model))
      .toEqual({ type: "text", value: result.output })
    const stored = await reader.execute({ filePath: ref.url, asAttachment: true }, ctx)
    expect(reference(stored)).toEqual(ref)
    expect(stored.sources![0]).toMatchObject({ origin: "attachment", title: "原始数据.txt" })
  } })
}, 30_000)

test("two Projects publish their own canonical snapshots in parallel", async () => {
  await using first = await memoryProject("snapshot-first")
  await using second = await memoryProject("snapshot-second")
  const settled = await Promise.allSettled([first, second].map((project, index) => Instance.provide({ directory: project.path, fn: async () => {
    const bytes = Buffer.from([index, 0, 255]), filePath = path.join(project.path, "交付.dat")
    await fs.writeFile(filePath, bytes)
    const ref = reference(await (await ReadTool.init()).execute({ filePath, asAttachment: true }, await context()))
    const located = AttachmentStore.nameFromUrl(ref.url)!
    expect(located.projectID).toBe(Instance.project.id)
    expect((await AttachmentStore.readVerifiedReference({ projectID: located.projectID, url: ref.url })).bytes).toEqual(bytes)
    return located.projectID
  } })))
  expect(settled.map(result => result.status)).toEqual(["fulfilled", "fulfilled"])
  const results = settled.map(result => {
    if (result.status === "rejected") throw result.reason
    return result.value
  })
  expect(new Set(results).size).toBe(2)
}, 30_000)

test("a directory snapshot returns its explicit file-required error", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    await expect((await ReadTool.init()).execute({ filePath: project.path, asAttachment: true }, await context()))
      .rejects.toThrow("Attachment snapshots require a regular file")
  } })
}, 30_000)

test("a snapshot column returns the existing binary-input error contract", async () => {
  await using project = await memoryProject()
  const filePath = path.join(project.path, "交付.zip")
  await fs.writeFile(filePath, Buffer.from([0, 255]))
  await Instance.provide({ directory: project.path, fn: async () => {
    await expect((await ReadTool.init()).execute({ filePath, asAttachment: true, column: 1 }, await context()))
      .rejects.toThrow("Column is only available for text files")
  } })
}, 30_000)

test("local binary snapshot admission rejects an oversized regular file", async () => {
  await using project = await memoryProject()
  const limit = AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES
  const filePath = path.join(project.path, "large.bin")
  await fs.writeFile(filePath, "")
  await fs.truncate(filePath, limit + 1)
  await Instance.provide({ directory: project.path, fn: async () => {
    const read = await ReadTool.init()
    await expect(read.execute({ filePath, asAttachment: true }, await context()))
      .rejects.toThrow(`Local attachment ${filePath} exceeds ${limit} bytes`)
  } })
}, 30_000)

test("the edit tool changes the literal LF block inside a CRLF-dominated file", async () => {
  await using project = await memoryProject()
  const filePath = path.join(project.path, "mixed.txt")
  const before = "start\r\nfirst\r\nsecond\r\nfirst\nsecond\nend"
  await fs.writeFile(filePath, before)
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = { ...await context(), executionSurface: Tool.executionSurface(["read", "edit"], []) }
    await (await ReadTool.init()).execute({ filePath }, ctx)
    await (await EditTool.init()).execute({ filePath, oldString: "first\nsecond", newString: "three\nfour" }, ctx)
    expect(await fs.readFile(filePath, "utf8")).toBe("start\r\nfirst\r\nsecond\r\nthree\nfour\nend")
  } })
}, 30_000)
