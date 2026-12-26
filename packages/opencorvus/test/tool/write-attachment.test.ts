import { spyOn } from "bun:test"
import { Config } from "@/config/config"
import { Ripgrep } from "@/file/ripgrep"
import { SearchCodeTool } from "@/tool/grep"
import { fileMutations } from "@/tool/file-mutations"
import { executionFiles } from "@/tool/execution-files"
import { afterAll, expect, test } from "bun:test"
import Ajv from "ajv"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "../../src/bus"
import { File } from "../../src/file"
import { Instance } from "../../src/project/instance"
import { ProviderSchema } from "../../src/provider/schema"
import type { Provider } from "../../src/provider/provider"
import { Session } from "../../src/session"
import { FileCheckpoints } from "../../src/snapshot/checkpoint"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { WriteTool } from "../../src/tool/write"
import { EditTool } from "../../src/tool/edit"
import { ApplyPatchTool } from "../../src/tool/apply_patch"
import { Tool } from "../../src/tool/tool"
import { Identifier } from "../../src/id/id"
import { EngineTaskTable } from "../../src/engine/engine.sql"
import { prepareTaskProcessBinding, insertTaskProcessBinding } from "../../src/engine/task-execution-capsule-binding"
import { Database } from "../../src/storage/db"
import { FileTime } from "../../src/file/time"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

function fullComparison<T extends object>(diff: T | undefined) {
  if (!diff || !("before" in diff) || typeof diff.before !== "string" ||
    !("after" in diff) || typeof diff.after !== "string") throw new Error("Expected a full text comparison")
  return diff as T & { before: string; after: string }
}

async function context(): Promise<Tool.Context> {
  const session = await Session.create({ kind: "assistant", title: "Attachment write contract" })
  return {
    sessionID: session.id,
    messageID: Identifier.ascending("message"),
    callID: "attachment-write",
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    metadata() {},
    executionSurface: Tool.executionSurface(["write"], []),
    executionAuthority: {
      kind: "conversation",
      sessionID: session.id,
      projectID: Instance.project.id,
      directory: Instance.directory,
    },
  }
}

test("strict model and native writes require the complete stored image address", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context()
      const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><circle r="1"/></svg>')
      const source = await AttachmentStore.write(Instance.project.id, bytes, "image/svg+xml", "封面.svg")
      const writer = await WriteTool.init()
      const model = {
        id: "gpt-6.2-sol", providerID: "openai", api: { id: "gpt-6.2-sol", npm: "@ai-sdk/openai" },
      } as Provider.Model
      const prepared = ProviderSchema.input(model, writer.parameters)
      const validate = new Ajv({ allErrors: true, strict: false }).compile(prepared.jsonSchema)
      const filePath = path.join(project.path, "cover.svg")
      const partial = { filePath, attachmentUrl: source.url.replace(source.sha, source.sha.slice(0, 37) + source.sha.slice(54)) }
      const complete = { filePath, attachmentUrl: source.url }
      const failure = await writer.execute(partial, ctx).catch(error => error)
      validate({ operation: partial })
      expect({ error: failure.message, schema: validate.errors }).toEqual({
        error: expect.stringContaining("complete 64-character"),
        schema: expect.arrayContaining([expect.objectContaining({
          keyword: "pattern", instancePath: "/operation/attachmentUrl",
        })]),
      })
      expect(validate({ operation: complete })).toBe(true)
      expect(await prepared.validate!({ operation: complete })).toEqual({ success: true, value: complete })
      const part = Identifier.ascending("part")
      const historical = { filePath, attachmentUrl: `attachment:${part}/before/1`, expectedAttachmentUrl: `attachment:${part}/after/1` }
      expect(validate({ operation: historical })).toBe(true)
      expect(await prepared.validate!({ operation: historical })).toEqual({ success: true, value: historical })
      expect(() => AttachmentStore.resolveReadLocator(partial.attachmentUrl, Instance.project.id)).toThrow("complete 64-character")
      const result = await writer.execute(complete, ctx)
      expect(result.metadata.source).toEqual(source)
      expect(await fs.readFile(filePath)).toEqual(bytes)
      const revised = Buffer.from(bytes.toString().replace('r="1"', 'r="2"'))
      const next = await AttachmentStore.write(Instance.project.id, revised, "image/svg+xml", "修订.svg")
      const replacement = { filePath, attachmentUrl: next.url, expectedAttachmentUrl: source.url }
      expect(validate({ operation: replacement })).toBe(true)
      expect(await prepared.validate!({ operation: replacement })).toEqual({ success: true, value: replacement })
      const change = await writer.execute(replacement, ctx)
      expect(change.metadata).toMatchObject({
        filepath: filePath, exists: true, previousSource: source, source: next, bytes: revised.length,
      })
      expect(await fs.readFile(filePath)).toEqual(revised)
    },
  })
})

test("write saves exact attachment bytes and publishes the actual local edit", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context(),
        bytes = Buffer.from([0, 255, 42, 128, 10, 0])
      const reference = await AttachmentStore.write(
        Instance.project.id,
        bytes,
        "application/octet-stream",
        "原始文件.bin",
      )
      const filePath = path.join(project.path, "交付", "原始文件.bin"),
        edits: unknown[] = []
      const unsubscribe = Bus.subscribe(File.Event.Edited, ({ properties }) => {
        edits.push(properties)
      })
      try {
        const result = await (await WriteTool.init()).execute({ filePath, attachmentUrl: reference.url }, ctx)
        expect(await fs.readFile(filePath)).toEqual(bytes)
        expect(result.metadata as typeof result.metadata & { truncated: boolean }).toEqual({
          filepath: filePath,
          exists: false,
          source: reference,
          bytes: bytes.length,
          truncated: false,
        })
        expect(edits).toEqual([{ file: filePath, processAuthority: { kind: "host", cwd: project.path } }])
      } finally {
        unsubscribe()
      }
    },
  })
})

test("existing attachment destinations return FileConflictError and retain their actual bytes", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context(),
        filePath = path.join(project.path, "existing.bin"),
        original = Buffer.from([1, 2, 3])
      await fs.writeFile(filePath, original)
      const reference = await AttachmentStore.write(
        Instance.project.id,
        Buffer.from([4, 5, 6]),
        "application/octet-stream",
        "new.bin",
      )
      const error = await (await WriteTool.init())
        .execute({ filePath, attachmentUrl: reference.url }, ctx)
        .catch((error) => error)
      expect(error).toMatchObject({ name: "FileConflictError", data: { path: filePath } })
      expect(await fs.readFile(filePath)).toEqual(original)
    },
  })
})

test("attachment writes enforce the execution Project and preserve current text writes", async () => {
  await using source = await memoryProject(),
    target = await memoryProject()
  const reference = await Instance.provide({
    directory: source.path,
    fn: () => AttachmentStore.write(Instance.project.id, Buffer.from([8, 9]), "application/octet-stream", "source.bin"),
  })
  await Instance.provide({
    directory: target.path,
    fn: async () => {
      const ctx = await context(),
        writer = await WriteTool.init()
      await expect(
        writer.execute({ filePath: path.join(target.path, "foreign.bin"), attachmentUrl: reference.url }, ctx),
      ).rejects.toThrow(`expected ${Instance.project.id}`)
      const filePath = path.join(target.path, "text.txt")
      const written = await writer.execute({ filePath, content: "字面文本\n" }, ctx)
      const local = await AttachmentStore.write(Instance.project.id, Buffer.from([1, 2]), "application/octet-stream", "local.bin")
      await expect(writer.execute({ filePath, attachmentUrl: local.url, expectedAttachmentUrl: reference.url }, ctx))
        .rejects.toThrow(`expected ${Instance.project.id}`)
      expect({ content: await fs.readFile(filePath, "utf8"), output: written.output }).toEqual({
        content: "字面文本\n",
        output: "Wrote file successfully.",
      })
    },
  })
})

test("concurrent attachment creates return one actual file and one explicit conflict", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context(),
        writer = await WriteTool.init(),
        filePath = path.join(project.path, "concurrent.bin")
      const bytes = [Buffer.from([11, 12]), Buffer.from([21, 22])]
      const references = await Promise.all(
        bytes.map((body, index) =>
          AttachmentStore.write(Instance.project.id, body, "application/octet-stream", `source-${index}.bin`),
        ),
      )
      const outcomes = await Promise.allSettled(
        references.map((reference) => writer.execute({ filePath, attachmentUrl: reference.url }, ctx)),
      )
      const saved = outcomes.find((result) => result.status === "fulfilled") as PromiseFulfilledResult<
        Awaited<ReturnType<typeof writer.execute>>
      >
      const conflict = outcomes.find((result) => result.status === "rejected") as PromiseRejectedResult
      expect(conflict.reason).toMatchObject({ name: "FileConflictError", data: { path: filePath } })
      expect(await fs.readFile(filePath)).toEqual(
        bytes[references.findIndex((reference) => reference.sha === saved.value.metadata.source?.sha)]!,
      )
    },
  })
})

test("only the first of two sessions replacing the same observed bytes wins, and its checkpoint restores the original", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const writer = await WriteTool.init()
    const contexts = [await context(), await context()]
    const filePath = path.join(project.path, "版面.bin")
    const bytes = [Buffer.from([0, 7, 12]), Buffer.from([0, 7, 13]), Buffer.from([0, 8, 12])]
    const refs = await Promise.all(bytes.map((body, i) =>
      AttachmentStore.write(Instance.project.id, body, "application/octet-stream", `v${i}.bin`)))
    const replace = (i: number) => writer.execute({
      filePath, attachmentUrl: refs[i + 1]!.url, expectedAttachmentUrl: refs[0]!.url,
    }, contexts[i]!)
    const conflict = { name: "FileWriteConflictError", data: { path: filePath } }
    await expect(replace(0)).rejects.toMatchObject(conflict)
    await fs.writeFile(filePath, bytes[0]!)
    const results = await Promise.allSettled([replace(0), replace(1)])
    const winner = results.findIndex(item => item.status === "fulfilled")
    expect(results.map(item => item.status).sort()).toEqual(["fulfilled", "rejected"])
    expect(results[1 - winner]).toMatchObject({ status: "rejected", reason: conflict })
    expect(await fs.readFile(filePath)).toEqual(bytes[winner + 1]!)
    const { sessionID, messageID } = contexts[winner]!
    const records = await FileCheckpoints.forMessages(sessionID, new Set([messageID]))
    expect(await FileCheckpoints.revert(sessionID, records)).toMatchObject({ revertedFiles: [filePath] })
    expect(await fs.readFile(filePath)).toEqual(bytes[0]!)
    const other = Buffer.from([0, 7, 14])
    await fs.writeFile(filePath, other)
    await expect(replace(0)).rejects.toMatchObject(conflict)
    expect(await fs.readFile(filePath)).toEqual(other)
  } })
}, 30_000)

test("attachment writes use the Task native filesystem authority and exact workspace boundary", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context(),
        taskID = Identifier.ascending("task"),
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
            source: "test",
            product_pillar: "work",
            title: "Attachment native write",
            request: "Save exact canonical bytes",
            priority: "normal",
            time_created: now,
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
      const bytes = Buffer.from([10, 20, 30]),
        reference = await AttachmentStore.write(Instance.project.id, bytes, "application/octet-stream", "task.bin")
      const writer = await WriteTool.init(),
        filePath = path.join(project.path, "task.bin")
      await writer.execute({ filePath, attachmentUrl: reference.url }, ctx)
      expect(await fs.readFile(filePath)).toEqual(bytes)
      const changed = Buffer.from([10, 21, 30])
      const replacement = await AttachmentStore.write(Instance.project.id, changed, "application/octet-stream", "next.bin")
      const replaced = await writer.execute({ filePath, attachmentUrl: replacement.url, expectedAttachmentUrl: reference.url }, ctx)
      expect(replaced.metadata).toMatchObject({ previousSource: reference, source: replacement, exists: true })
      expect(await fs.readFile(filePath)).toEqual(changed)
      const textPath = path.join(project.path, "task.txt")
      const textResult = await writer.execute({ filePath: textPath, content: "Task实际文本\n" }, ctx)
      expect(textResult.metadata.filediff).toEqual({
        file: textPath,
        comparisonKind: "text",
        before: "",
        after: "Task实际文本\n",
        status: "added",
        additions: 1,
        deletions: 0,
      })
      expect(await fs.readFile(textPath, "utf8")).toBe("Task实际文本\n")
      const error = await writer
        .execute({ filePath: path.join(project.path, "..", "outside-task.bin"), attachmentUrl: reference.url }, ctx)
        .catch((error) => error)
      expect(error).toMatchObject({ name: "TaskProcessBoundaryError", code: "TASK_PROCESS_BOUNDARY_VIOLATION" })
    },
  })
})

test("text writes deliver the actual added and overwritten file comparisons", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context(),
        writer = await WriteTool.init(),
        filePath = path.join(project.path, "说明.txt")
      const first = await writer.execute({ filePath, content: "第一行\n第二行\n第三行\n" }, ctx)
      expect(first.metadata.filediff).toEqual({
        file: filePath,
        comparisonKind: "text",
        before: "",
        after: "第一行\n第二行\n第三行\n",
        status: "added",
        additions: 3,
        deletions: 0,
      })
      expect(await fs.readFile(filePath, "utf8")).toBe(fullComparison(first.metadata.filediff).after)
      const replaced = await writer.execute({ filePath, content: "新正文\n" }, ctx)
      expect(replaced.metadata.filediff).toEqual({
        file: filePath,
        comparisonKind: "text",
        before: "第一行\n第二行\n第三行\n",
        after: "新正文\n",
        status: "modified",
        additions: 1,
        deletions: 3,
      })
      expect(await fs.readFile(filePath, "utf8")).toBe(fullComparison(replaced.metadata.filediff).after)
    },
  })
})

test("text comparison after is read from actual UTF-8 file bytes", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context(),
        filePath = path.join(project.path, "encoding.txt")
      const result = await (await WriteTool.init()).execute({ filePath, content: "\uD800\n" }, ctx)
      expect({ comparison: fullComparison(result.metadata.filediff).after, bytes: [...(await fs.readFile(filePath))] }).toEqual({
        comparison: "\uFFFD\n",
        bytes: [239, 191, 189, 10],
      })
    },
  })
})

test("parallel sessions serialize a new text destination and return the current read-before-overwrite error", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const contexts = [await context(), await context()],
        writer = await WriteTool.init(),
        filePath = path.join(project.path, "shared.txt")
      const results = await Promise.allSettled(
        contexts.map((ctx, index) => writer.execute({ filePath, content: `Session ${index}\n` }, ctx)),
      )
      const completed = results.filter((result) => result.status === "fulfilled"),
        rejected = results.filter((result) => result.status === "rejected")
      expect({ completed: completed.length, rejected: rejected.length }).toEqual({ completed: 1, rejected: 1 })
      expect(rejected[0]?.reason).toMatchObject({
        name: "Error",
        message: `You must read file ${filePath} before overwriting it. Use the Read tool first`,
      })
      expect(await fs.readFile(filePath, "utf8")).toBe(fullComparison(completed[0]?.value.metadata.filediff).after)
    },
  })
})

test("queued file tools return the cancellation reason while the previous writer still owns the file", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context()
      const writer = await WriteTool.init()
      const editor = await EditTool.init()
      const patcher = await ApplyPatchTool.init()
      for (const kind of ["edit", "write", "apply_patch"]) {
        const filePath = path.join(project.path, kind + ".txt")
        await fs.writeFile(filePath, "Current file\n")
        FileTime.read(ctx.sessionID, filePath, Buffer.from("Current file\n"))
        const controller = new AbortController()
        controller.signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), { once: true })
        const call = { ...ctx, abort: controller.signal, executionSurface: Tool.executionSurface(["write", "edit", "apply_patch"], []) }
        const { pending, early } = await FileTime.withLock(filePath, async () => {
          const { locks } = FileTime.state()
          const key = FileTime.revisionKey(filePath)
          const holder = locks.get(key)
          const pending = (async () => {
            if (kind === "write") return writer.execute({ filePath, content: "Canceled content\n" }, call)
            if (kind === "edit") return editor.execute({ filePath, oldString: "Current", newString: "Canceled" }, call)
            return patcher.execute({
              patchText: "*** Begin Patch\n*** Update File: apply_patch.txt\n@@\n-Current file\n+Canceled file\n*** End Patch",
            }, call)
          })().catch((error) => error)
          const deadline = AbortSignal.timeout(10_000)
          while (locks.get(key) === holder) {
            deadline.throwIfAborted()
            await Bun.sleep(5)
          }
          controller.abort(new DOMException("Stopped " + kind, "AbortError"))
          const early = await Promise.race([pending, Bun.sleep(1000).then(() => "still waiting")])
          return { pending, early }
        })
        await pending
        expect({ early, contents: await fs.readFile(filePath, "utf8") }).toMatchObject({
          early: { name: "AbortError", message: "Stopped " + kind }, contents: "Current file\n",
        })
      }
    },
  })
})

test("canceling a multi-file waiter releases its first key and keeps successors behind the live writer", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const a = path.join(project.path, "a.txt")
    const b = path.join(project.path, "b.txt")
    const order: string[] = []
    const controller = new AbortController()
    const { successor } = await FileTime.withLock(b, async () => {
      const key = FileTime.revisionKey(b)
      const { locks } = FileTime.state()
      const holder = locks.get(key)
      const batch = FileTime.withLocks([b, a], async () => "batch", controller.signal)
      const deadline = AbortSignal.timeout(5000)
      while (locks.get(key) === holder) {
        deadline.throwIfAborted()
        await Bun.sleep(5)
      }
      controller.abort(new DOMException("Stop batch", "AbortError"))
      await expect(batch).rejects.toMatchObject({ name: "AbortError", message: "Stop batch" })
      const successor = FileTime.withLock(b, async () => order.push("next b"))
      await FileTime.withLock(a, async () => order.push("next a"))
      order.push("release b")
      return { successor }
    })
    await successor
    expect(order).toEqual(["next a", "release b", "next b"])
  } })
})

test("a new file shares one write queue through its directory alias before creation", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    const writer = await WriteTool.init()
    const root = path.join(project.path, "files")
    const alias = path.join(project.path, "alias")
    await fs.mkdir(root)
    await fs.symlink(root, alias, process.platform === "win32" ? "junction" : "dir")
    const direct = path.join(root, "new", "nested", "draft.txt")
    const indirect = path.join(alias, "new", "nested", "draft.txt")
    const { pending } = await FileTime.withLocks([indirect], async () => {
      const key = FileTime.revisionKey(indirect)
      const { locks } = FileTime.state()
      const holder = locks.get(key)
      let finished = false
      const pending = writer.execute({ filePath: direct, content: "second" }, ctx).finally(() => { finished = true })
      const limit = AbortSignal.timeout(30_000)
      while (holder === locks.get(key) && !finished) {
        limit.throwIfAborted()
        await Bun.sleep(5)
      }
      await fs.mkdir(path.dirname(indirect), { recursive: true })
      await fs.writeFile(indirect, "first")
      FileTime.read(ctx.sessionID, indirect, Buffer.from("first"))
      return { pending }
    })
    const result = await pending
    expect({ diff: result.metadata.filediff, saved: await fs.readFile(indirect, "utf8") }).toMatchObject({
      diff: { status: "modified", before: "first", after: "second" }, saved: "second",
    })
    FileTime.assert(ctx.sessionID, indirect, Buffer.from("second"))
    expect((await FileCheckpoints.list(ctx.sessionID)).map(row => row.files.map(file => file.existedBefore))).toEqual([[true]])
  } })
}, 60_000)

test("parallel writes from one session record their actual ordered file endpoints", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context(),
        writer = await WriteTool.init(),
        filePath = path.join(project.path, "ordered.txt")
      const results = await Promise.all(
        ["First\n", "Second\n"].map((content) => writer.execute({ filePath, content }, ctx)),
      )
      const observations = results.map((result) => fullComparison(result.metadata.filediff)),
        created = observations.find((item) => item.status === "added")!,
        modified = observations.find((item) => item.status === "modified")!
      expect(observations.map((item) => item.status).sort()).toEqual(["added", "modified"])
      expect(observations.map((item) => item.after).sort()).toEqual(["First\n", "Second\n"])
      expect({ before: created.before, nextBefore: modified.before }).toEqual({ before: "", nextBefore: created.after })
      expect(await fs.readFile(filePath, "utf8")).toBe(modified.after)
    },
  })
})

test("parallel projects retain their own actual text files and observations", async () => {
  await using first = await memoryProject(),
    second = await memoryProject()
  const values = await Promise.all(
    [first, second].map((project, index) =>
      Instance.provide({
        directory: project.path,
        fn: async () => {
          const ctx = await context(),
            filePath = path.join(project.path, "same-name.txt"),
            content = `Project ${index}\n`
          const result = await (await WriteTool.init()).execute({ filePath, content }, ctx)
          return { filePath, content: await fs.readFile(filePath, "utf8"), observation: result.metadata.filediff }
        },
      }),
    ),
  )
  expect(values).toEqual(
    [first, second].map((project, index) => ({
      filePath: path.join(project.path, "same-name.txt"),
      content: `Project ${index}\n`,
      observation: {
        file: path.join(project.path, "same-name.txt"),
        comparisonKind: "text",
        before: "",
        after: `Project ${index}\n`,
        status: "added",
        additions: 1,
        deletions: 0,
      },
    })),
  )
})

test.skipIf(process.platform !== "win32")("Windows path casing aliases share the actual file write order", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context(),
        writer = await WriteTool.init()
      const paths = [path.join(project.path, "Alias.txt"), path.join(project.path, "alias.txt")]
      const results = await Promise.all(
        paths.map((filePath, index) => writer.execute({ filePath, content: `Alias ${index}\n` }, ctx)),
      )
      const observations = results.map((result) => fullComparison(result.metadata.filediff)),
        created = observations.find((item) => item.status === "added")!,
        modified = observations.find((item) => item.status === "modified")!
      expect(observations.map((item) => item.status).sort()).toEqual(["added", "modified"])
      expect(observations.map((item) => item.after).sort()).toEqual(["Alias 0\n", "Alias 1\n"])
      expect({ before: created.before, nextBefore: modified.before }).toEqual({ before: "", nextBefore: created.after })
      expect(await fs.readFile(paths[0], "utf8")).toBe(modified.after)
    },
  })
})

test("write and edit share the same actual file interval while parallel Tool calls settle", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context(),
        filePath = path.join(project.path, "cross-tool.txt"),
        writer = await WriteTool.init(),
        editor = await EditTool.init()
      const initial = "Anchor Initial\n"
      await fs.writeFile(filePath, initial)
      expect(await fs.readFile(filePath, "utf8")).toBe(initial)
      FileTime.read(ctx.sessionID, filePath, Buffer.from(initial))
      const [written, edited] = await Promise.all([
        writer.execute({ filePath, content: "Anchor Written\n" }, ctx),
        editor.execute({ filePath, oldString: "Anchor", newString: "Checked" }, ctx),
      ])
      const writeDiff = fullComparison(written.metadata.filediff)
      const editDiff = fullComparison(edited.metadata.filediff)
      const observations = [writeDiff, editDiff],
        first = observations.find((item) => item.before === initial)!,
        last = observations.find((item) => item !== first)!
      expect(writeDiff.after).toBe("Anchor Written\n")
      expect(editDiff.after).toBe(editDiff.before.replace("Anchor", "Checked"))
      expect(first.after).toBe(last.before)
      expect(await fs.readFile(filePath, "utf8")).toBe(last.after)
    },
  })
})

test("editor queues on the tool's physical file and verifies the revision after release", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const file = path.join(project.path, "ordered.txt")
    await fs.writeFile(file, "original")
    const initial = await File.read("ordered.txt")
    const { pending } = await FileTime.withLock(file, async () => {
      const key = FileTime.revisionKey(file)
      const holder = FileTime.state().locks.get(key)
      const pending = File.writeText("ordered.txt", "editor", initial.revision!).catch(error => error)
      const deadline = AbortSignal.timeout(5000)
      while (holder === FileTime.state().locks.get(key)) {
        deadline.throwIfAborted()
        await Bun.sleep(5)
      }
      await fs.writeFile(file, "committed by tool")
      return { pending }
    })
    expect(await pending).toMatchObject({ name: "FileWriteConflictError", data: { path: "ordered.txt" } })
    expect(await fs.readFile(file, "utf8")).toBe("committed by tool")
  } })
})

test.skipIf(process.platform !== "win32")("patch rejects source and move aliases before publication on Windows", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = { ...await context(), executionSurface: Tool.executionSurface(["apply_patch"], []) }
    const patch = await ApplyPatchTool.init()
    const file = path.join(project.path, "a.txt")
    await fs.writeFile(file, "old\n")
    for (const body of [
      "*** Update File: a.txt\n@@\n-old\n+new\n*** Delete File: A.txt",
      "*** Update File: a.txt\n*** Move to: b.txt\n*** Add File: B.txt\n+new",
    ]) {
      await expect(patch.execute({ patchText: `*** Begin Patch\n${body}\n*** End Patch` }, ctx))
        .rejects.toThrow("duplicate section")
      expect(await fs.readFile(file, "utf8")).toBe("old\n")
    }
  } })
})

test("all file tools register usable rewind evidence before failed notifications", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = { ...await context(), executionSurface: Tool.executionSurface(["write", "edit", "apply_patch"], []) }
    const filePath = path.join(project.path, "observed.txt")
    const checkpoints: Promise<unknown[]>[] = []
    const original = Bus.publish
    using publish = spyOn(Bus, "publish").mockImplementation((event, properties, options) => {
      if (event.type === File.Event.Edited.type) {
        checkpoints.push(FileCheckpoints.forMessages(ctx.sessionID, new Set([ctx.messageID])))
        throw new Error("observer offline")
      }
      return original(event, properties, options)
    })
    await (await WriteTool.init()).execute({ filePath, content: "first\n" }, ctx)
    ctx.messageID = Identifier.ascending("message")
    await (await EditTool.init()).execute({ filePath, oldString: "first", newString: "second" }, ctx)
    ctx.messageID = Identifier.ascending("message")
    await (await ApplyPatchTool.init()).execute({
      patchText: "*** Begin Patch\n*** Update File: observed.txt\n@@\n-second\n+third\n*** End Patch",
    }, ctx)
    expect((await Promise.all(checkpoints)).map(records => records.length)).toEqual([1, 1, 1])
    expect(await fs.readFile(filePath, "utf8")).toBe("third\n")
    const records = await FileCheckpoints.forMessages(ctx.sessionID, new Set([ctx.messageID]))
    expect(await FileCheckpoints.revert(ctx.sessionID, records)).toMatchObject({ revertedFiles: [filePath] })
    expect(await fs.readFile(filePath, "utf8")).toBe("second\n")
  } })
})

test("atomic staging failure preserves original bytes and rollback identifies every outcome", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    const files = executionFiles(ctx)
    const a = path.join(project.path, "a.txt")
    const b = path.join(project.path, "b.txt")
    await fs.writeFile(a, "before")
    const failing = fileMutations({ ...files, async writeFile(file, data, options) {
      await files.writeFile(file, Buffer.from("partial"), options)
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" })
    } }, ctx)
    await expect(failing.update(a, Buffer.from("before"), Buffer.from("after"))).rejects.toThrow("disk full")
    expect(await fs.readFile(a, "utf8")).toBe("before")
    const mutations = fileMutations({ ...files, async rm(file, options) {
      if (file === b) throw new Error("remove denied")
      return files.rm(file, options)
    } }, ctx)
    await mutations.update(a, Buffer.from("before"), Buffer.from("after"))
    await mutations.create(b, Buffer.from("new"))
    const failure = await mutations.rollback(new Error("formatter crashed")).catch(error => error)
    expect(failure).toBeInstanceOf(AggregateError)
    expect(failure.errors.map((error: Error) => error.message)).toEqual(["formatter crashed", "remove denied"])
    expect(failure.message).toContain(`restored [${a}], unrecovered [${b}]`)
    expect(await fs.readFile(a, "utf8")).toBe("before")
    expect(await fs.readFile(b, "utf8")).toBe("new")
  } })
})

test("continuous formatter output still reaches its total deadline and the writer surfaces the warning", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ formatter: { noisy: {
      extensions: [".noisy"], command: [process.execPath, "-e",
        "setInterval(() => console.log('running'), 10);setTimeout(() => process.exit(0), 4500)"],
      timeout: 1200,
    } } })
    const filePath = path.join(project.path, "content.noisy")
    const result = await (await WriteTool.init()).execute({ filePath, content: "saved" }, await context())
    expect(result.output).toMatch(/Formatter noisy .*timed out after 1200ms/)
    expect(await fs.readFile(filePath, "utf8")).toBe("saved")
  } })
})

test("grep retains counted matches when files disappear before metadata lookup", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = { ...await context(), executionSurface: Tool.executionSurface(["search_code"], []) }
    const file = path.join(project.path, "match.txt")
    await fs.writeFile(file, "found-this-match")
    const sort = Ripgrep.filesByModificationTime
    using metadata = spyOn(Ripgrep, "filesByModificationTime").mockImplementation(async (paths, check) => {
      await fs.unlink(file)
      return sort(paths, check)
    })
    const result = await (await SearchCodeTool.init()).execute({ pattern: "found-this-match", output_mode: "count" }, ctx)
    expect(result.metadata).toMatchObject({ matches: 1, files: 1 })
    expect(result.output).toContain("match.txt: 1")
    expect(result.output).toContain("Modification time unavailable for 1")
  } })
})

test("a second process contends for the same physical write lock before and after creation", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "shared.txt")
  const other = process.platform === "win32" ? path.join(project.path, "SHARED.txt") : file
  const probe = async () => {
    const child = Bun.spawn([process.execPath, "-e", `
      import { FileTime } from "./src/file/time"
      const signal = AbortSignal.timeout(350)
      const outcome = await FileTime.withLock(process.env.PROBE_FILE, async () => "acquired", signal)
        .catch(error => error === signal.reason ? "contended" : String(error))
      console.log(outcome)
    `], {
      cwd: path.resolve(import.meta.dir, "../.."), env: { ...process.env, PROBE_FILE: other },
      stdout: "pipe", stderr: "pipe",
    })
    const [code, output, errors] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ])
    if (code !== 0) throw new Error(errors)
    return output.trim()
  }
  await FileTime.withLock(file, async () => {
    expect(await probe()).toBe("contended")
    await fs.writeFile(file, "first")
    expect(await probe()).toBe("contended")
  })
  expect(await probe()).toBe("acquired")
})
