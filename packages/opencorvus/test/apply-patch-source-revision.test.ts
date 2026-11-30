import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { WriteTool } from "@/tool/write"
import { EditTool } from "@/tool/edit"
import { ReadTool } from "@/tool/read"
import { Tool } from "@/tool/tool"
import { Instance } from "@/project/instance"
import { FileTime } from "@/file/time"
import { Filesystem } from "@/util/filesystem"
import { Bus } from "@/bus"
import { File } from "@/file"
import { FileWatcher } from "@/file/watcher"
import { AttachmentStore } from "@/storage/attachment-store"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { Database } from "@/storage/db"
import { EngineTaskTable } from "@/engine/engine.sql"
import { prepareTaskProcessBinding, insertTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)
const before = "状态：待复核\n交接正文\n"
const after = "状态：已复核\n交接正文\n"
const external = before + "外部同事新补充：单据已收到\n"

for (const task of [false, true]) {
  test(`text mutations return explicit encoding errors for exact attachment copies (${task ? "Task native" : "conversation"})`, async () => {
    await scope(async (directory, ctx) => {
      const le = Buffer.from("\ufeffA\r\nB\r\n", "utf16le")
      const inputs = [le, Buffer.from(le).swap16(), Buffer.from([0xe4, 0xb8]), Buffer.from([0xed, 0xa0, 0x80]),
        Buffer.concat([Buffer.from("A".repeat(4200)), Buffer.from([0xff])])]
      const writer = await WriteTool.init(), editor = await EditTool.init(), patcher = await ApplyPatchTool.init()
      for (const [index, bytes] of inputs.entries()) {
        const source = await AttachmentStore.write(Instance.project.id, bytes, "application/octet-stream", `原件 ${index}.txt`)
        for (const mode of ["edit", "write", "update", "move"] as const) {
          const name = `encoding-${index}-${mode}.txt`, filePath = path.join(directory, name)
          await writer.execute({ filePath, attachmentUrl: source.url }, ctx)
          const result = await (mode === "edit"
            ? editor.execute({ filePath, oldString: "A", newString: "C" }, ctx)
            : mode === "write" ? writer.execute({ filePath, content: "新正文\n" }, ctx)
            : patcher.execute({ patchText: patch(`*** Update File: ${name}\n${mode === "move" ? `*** Move to: moved-${index}.txt\n` : ""}@@\n+追加核对`) }, ctx))
            .catch((error) => error)
          expect(result).toMatchObject({ name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: "utf-8" })
          expect(await fs.readFile(filePath)).toEqual(bytes)
        }
      }
    }, task)
  })

  test(`UTF-8 mutations retain original BOM and literal Unicode in complete comparisons (${task ? "Task native" : "conversation"})`, async () => {
    await scope(async (directory, ctx) => {
      const filePath = path.join(directory, "unicode.txt"), original = "\ufeffA�😀\r\nB\r\n"
      const source = await AttachmentStore.write(Instance.project.id, Buffer.from(original), "text/plain", "原文.txt")
      const writer = await WriteTool.init()
      await writer.execute({ filePath, attachmentUrl: source.url }, ctx)
      const edited = await (await EditTool.init()).execute({ filePath, oldString: "A", newString: "C" }, ctx)
      const changed = original.replace("A", "C")
      expect(edited.metadata.filediff).toMatchObject({ before: original, after: changed })
      expect(await fs.readFile(filePath)).toEqual(Buffer.from(changed))
      const written = await writer.execute({ filePath, content: original }, ctx)
      expect(written.metadata.filediff).toMatchObject({ before: changed, after: original })
      const updated = await (await ApplyPatchTool.init()).execute({ patchText: patch("*** Update File: unicode.txt\n@@\n+追加核对") }, ctx)
      expect(updated.metadata.files).toMatchObject([{ before: original, after: original + "追加核对\n" }])
      expect(await fs.readFile(filePath)).toEqual(Buffer.from(original + "追加核对\n"))
    }, task)
  })
}

async function context(directory: string): Promise<Tool.Context> {
  const session = await Session.create({ kind: "assistant", title: "Patch source revision" })
  return {
    sessionID: session.id,
    messageID: Identifier.ascending("message"),
    agent: "coding",
    messages: [],
    abort: new AbortController().signal,
    metadata() {},
    executionSurface: Tool.executionSurface(["read", "write", "edit", "apply_patch"], []),
    executionAuthority: { kind: "conversation", sessionID: session.id, projectID: Instance.project.id, directory },
  }
}

async function scope(fn: (directory: string, ctx: Tool.Context) => Promise<void>, task = false) {
  await using project = await memoryProject()
  await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
  await fs.writeFile(path.join(project.path, ".opencorvus/opencorvus.jsonc"), '{"formatter":false}')
  await fs.writeFile(path.join(project.path, "shared.txt"), before)
  await fs.writeFile(path.join(project.path, "trigger.txt"), "开始\n")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context(project.path)
      if (task) {
        const taskID = Identifier.ascending("task"),
          now = Date.now()
        const binding = await prepareTaskProcessBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: project.path,
          packageRevisionSHA256: "a".repeat(64),
          timeCreated: now,
        })
        Database.transaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: ctx.sessionID,
              source: "test",
              product_pillar: "work",
              title: "Patch source integrity",
              request: "Preserve concurrent revision",
              priority: "normal",
              time_created: now,
              time_updated: now,
            })
            .run()
          insertTaskProcessBinding({ db, payload: binding })
        })
        ctx.executionAuthority = {
          kind: "task",
          taskID,
          sessionID: ctx.sessionID,
          projectID: Instance.project.id,
          directory: project.path,
        }
      }
      await fn(project.path, ctx)
    },
  })
}

function section(mode: "update" | "move" | "delete") {
  return mode === "delete"
    ? "*** Delete File: shared.txt"
    : `*** Update File: shared.txt\n${mode === "move" ? "*** Move to: moved.txt\n" : ""}@@\n-状态：待复核\n+状态：已复核`
}
function patch(body: string) {
  return `*** Begin Patch\n${body}\n*** End Patch`
}
function key(file: string) {
  return Filesystem.normalizeForCompare(Filesystem.normalizePath(file))
}
async function waitForQueue(fn: () => boolean) {
  const until = Date.now() + 5000
  while (!fn()) {
    if (Date.now() > until) throw new Error("The real file lock queue did not reach its requested ordering")
    await Bun.sleep(5)
  }
}

for (const task of [false, true])
  for (const mode of ["update", "move", "delete"] as const) {
    test(`${mode} preserves a source changed by a real earlier-section observer (${task ? "Task native" : "conversation"})`, async () => {
      await scope(async (directory, ctx) => {
        const source = path.join(directory, "shared.txt"),
          trigger = path.join(directory, "trigger.txt")
        const published: unknown[] = []
        const unsubscribe = Bus.subscribe(File.Event.Edited, async (event) => {
          if (event.properties.file === trigger) {
            const time = await fs.stat(source)
            await fs.writeFile(source, external)
            await fs.utimes(source, time.atime, time.mtime)
          }
        })
        const stopWatcher = Bus.subscribe(FileWatcher.Event.Updated, (event) => {
          published.push(event.properties)
        })
        try {
          const error = await (await ApplyPatchTool.init())
            .execute({ patchText: patch(`*** Update File: trigger.txt\n@@\n-开始\n+完成\n${section(mode)}`) }, ctx)
            .catch((error) => error)
          expect(error).toMatchObject({ name: "FileWriteConflictError", data: { path: source } })
          expect(await fs.readFile(source, "utf8")).toBe(external)
          expect(await fs.readFile(trigger, "utf8")).toBe("完成\n")
          expect(published).toEqual([{ file: trigger, event: "change" }])
        } finally {
          unsubscribe()
          stopWatcher()
        }
        const reread = await (await ReadTool.init()).execute({ filePath: source }, ctx)
        expect(reread.metadata.readType).toBe("text")
        const repaired = await (await ApplyPatchTool.init()).execute({ patchText: patch(section("update")) }, ctx)
        expect(repaired.metadata.files).toMatchObject([
          { before: external, after: external.replace("待复核", "已复核") },
        ])
        expect(await fs.readFile(source, "utf8")).toBe(external.replace("待复核", "已复核"))
      }, task)
    })
  }

for (const mode of ["update", "move", "add"] as const) {
  test(`a completed ${mode} records its exact bytes for the same Session's next edit`, async () => {
    await scope(async (directory, ctx) => {
      const body = mode === "add" ? `*** Add File: added.txt\n+状态：已复核\n+交接正文` : section(mode)
      const target = path.join(directory, mode === "add" ? "added.txt" : mode === "move" ? "moved.txt" : "shared.txt")
      const result = await (await ApplyPatchTool.init()).execute({ patchText: patch(body) }, ctx)
      expect(result.metadata.files).toMatchObject([{ after }])
      const edited = await (
        await EditTool.init()
      ).execute({ filePath: target, oldString: "已复核", newString: "复核通过", replaceAll: false }, ctx)
      expect(edited.metadata.filediff).toMatchObject({ before: after, after: after.replace("已复核", "复核通过") })
      expect(await fs.readFile(target, "utf8")).toBe(after.replace("已复核", "复核通过"))
    })
  })
}

test("the patch joins an existing writer queue and reports that writer's completed revision", async () => {
  await scope(async (directory, ctx) => {
    const source = path.join(directory, "shared.txt"),
      writer = await context(directory)
    await (await ReadTool.init()).execute({ filePath: source }, writer)
    const writeTool = await WriteTool.init(),
      patchTool = await ApplyPatchTool.init()
    let release!: () => void, entered!: () => void
    const ready = new Promise<void>((resolve) => {
      entered = resolve
    })
    const hold = FileTime.withLock(source, async () => {
      entered()
      await new Promise<void>((resolve) => {
        release = resolve
      })
    })
    await ready
    const held = FileTime.state().locks.get(key(source))
    const writing = writeTool.execute({ filePath: source, content: external }, writer)
    let patching: Promise<unknown> | undefined
    try {
      await waitForQueue(() => FileTime.state().locks.get(key(source)) !== held)
      const queued = FileTime.state().locks.get(key(source))
      patching = patchTool.execute({ patchText: patch(section("update")) }, ctx).catch((error) => error)
      await waitForQueue(() => FileTime.state().locks.get(key(source)) !== queued)
      release()
      await hold
      expect((await writing).metadata.filediff).toMatchObject({ after: external })
      expect(await patching).toMatchObject({ name: "FileWriteConflictError", data: { path: source } })
      expect(await fs.readFile(source, "utf8")).toBe(external)
    } finally {
      release()
      await Promise.allSettled([hold, writing, ...(patching ? [patching] : [])])
    }
  })
})

test("opposite move lock orders and Windows aliases settle through the existing unique lock queue", async () => {
  await scope(async (directory) => {
    const left = path.join(directory, "left.txt"),
      right = path.join(directory, "right.txt")
    const alias = process.platform === "win32" ? left.toUpperCase() : left
    const order: string[] = []
    await Promise.all([
      FileTime.withLocks([right, left, alias], async () => {
        await fs.writeFile(left, "first\n")
        order.push("first")
      }),
      FileTime.withLocks([left, right], async () => {
        await fs.writeFile(right, (await fs.readFile(left, "utf8")) + "second\n")
        order.push("second")
      }),
    ])
    expect(order).toEqual(["first", "second"])
    expect(await fs.readFile(right, "utf8")).toBe("first\nsecond\n")
  })
})

test("a cancelled queued patch releases its locks for the next real patch", async () => {
  await scope(async (directory, ctx) => {
    const source = path.join(directory, "shared.txt"),
      abort = new AbortController()
    ctx.abort = abort.signal
    const tool = await ApplyPatchTool.init()
    let release!: () => void, entered!: () => void
    const ready = new Promise<void>((resolve) => {
      entered = resolve
    })
    const hold = FileTime.withLock(source, async () => {
      entered()
      await new Promise<void>((resolve) => {
        release = resolve
      })
    })
    await ready
    const held = FileTime.state().locks.get(key(source))
    const queued = tool.execute({ patchText: patch(section("update")) }, ctx).catch((error) => error)
    try {
      await waitForQueue(() => FileTime.state().locks.get(key(source)) !== held)
      abort.abort(new DOMException("Queued patch cancelled", "AbortError"))
      release()
      await hold
      expect(await queued).toMatchObject({ name: "AbortError", message: "Queued patch cancelled" })
      expect(await fs.readFile(source, "utf8")).toBe(before)
      const next = await tool.execute({ patchText: patch(section("update")) }, await context(directory))
      expect(next.metadata.files).toMatchObject([{ before, after }])
      expect(await fs.readFile(source, "utf8")).toBe(after)
    } finally {
      release()
      await Promise.allSettled([hold, queued])
    }
  })
})

test("an actual same-file tool observer runs after lock release and keeps its own committed revision", async () => {
  await scope(async (directory, ctx) => {
    const source = path.join(directory, "shared.txt"),
      observer = await context(directory)
    let observed = false
    const unsubscribe = Bus.subscribe(File.Event.Edited, async (event) => {
      if (event.properties.file !== source || observed) return
      observed = true
      await (await ReadTool.init()).execute({ filePath: source }, observer)
      await (await WriteTool.init()).execute({ filePath: source, content: after + "协作者的后续提交\n" }, observer)
    })
    try {
      const result = await (await ApplyPatchTool.init()).execute({ patchText: patch(section("update")) }, ctx)
      expect(result.metadata.files).toMatchObject([{ before, after }])
      expect(await fs.readFile(source, "utf8")).toBe(after + "协作者的后续提交\n")
      const conflict = await (await EditTool.init())
        .execute({ filePath: source, oldString: "已复核", newString: "后续复核", replaceAll: false }, ctx)
        .catch((error) => error)
      expect(conflict).toMatchObject({ name: "FileWriteConflictError", data: { path: source } })
    } finally {
      unsubscribe()
    }
  })
})

test("separate Project Instances independently commit the same relative lock key", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  let release!: () => void, entered!: () => void
  const ready = new Promise<void>((resolve) => {
    entered = resolve
  })
  const holding = Instance.provide({
    directory: first.path,
    fn: () =>
      FileTime.withLocks(["shared.txt"], async () => {
        entered()
        await new Promise<void>((resolve) => {
          release = resolve
        })
        await fs.writeFile(path.join(first.path, "result.txt"), "first project\n")
      }),
  })
  await ready
  try {
    const committed = Instance.provide({
      directory: second.path,
      fn: () =>
        FileTime.withLocks(["shared.txt"], async () => {
          await fs.writeFile(path.join(second.path, "result.txt"), "second project\n")
          return fs.readFile(path.join(second.path, "result.txt"), "utf8")
        }),
    })
    expect(
      await Promise.race([
        committed,
        Bun.sleep(5000).then(() => {
          throw new Error("Independent project lock did not settle")
        }),
      ]),
    ).toBe("second project\n")
    release()
    await holding
    expect(await fs.readFile(path.join(first.path, "result.txt"), "utf8")).toBe("first project\n")
  } finally {
    release()
    await holding
  }
})
