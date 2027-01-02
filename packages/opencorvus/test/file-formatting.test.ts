import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { applyPatch, parsePatch } from "diff"
import { Instance } from "../src/project/instance"
import { InstanceBootstrap } from "../src/project/bootstrap"
import { Session } from "../src/session"
import { Identifier } from "../src/id/id"
import { AttachmentStore } from "../src/storage/attachment-store"
import { WriteTool } from "../src/tool/write"
import { EditTool } from "../src/tool/edit"
import { ApplyPatchTool } from "../src/tool/apply_patch"
import { CodeIntelTool } from "../src/tool/code-intel"
import { Tool } from "../src/tool/tool"
import { File } from "../src/file"
import { Server } from "../src/server/server"
import { Bus } from "../src/bus"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { prepareTaskProcessBinding, insertTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { Database } from "../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import type { toolFileDiff } from "../src/tool/text-change"

function fullDiff(diff: ReturnType<typeof toolFileDiff>["filediff"] | undefined) {
  if (!diff || !("after" in diff)) throw new Error("Expected an inline text diff")
  return diff
}

afterAll(resetMemoryDatabase)

const original = "const x={a:1}\n"
const formatted = "const x = { a: 1 }\n"

function committedFromFeedback(output: string, submitted: string, committed: string) {
  expect(parsePatch(output)).toHaveLength(1)
  const reported = applyPatch(submitted, output)
  expect(reported).toBe(committed)
  if (reported === false) throw new Error("The real tool result must reconstruct its committed text")
  return reported
}

async function projectWithFormatter<T>(fn: (directory: string, ctx: Tool.Context) => Promise<T>, localChecksOnly = false) {
  await using project = await memoryProject()
  const node = Bun.which("node")
  if (!node) throw new Error("The real formatter contract requires the installed Node.js runtime")
  const prettier = path.resolve(import.meta.dir, "../../../node_modules/prettier/bin/prettier.cjs")
  await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
  await fs.writeFile(
    path.join(project.path, ".opencorvus/opencorvus.jsonc"),
    JSON.stringify({
      formatter: { prettier: { command: [node, prettier, "--write", "$FILE"], extensions: [".js"], timeout: 10000 } },
      ...(localChecksOnly ? {
        lsp: { servers: { typescript: { disabled: true, command: ["typescript-language-server"], extensions: [".js", ".mjs", ".cjs"] } } },
      } : {}),
    }),
  )
  await fs.writeFile(path.join(project.path, ".prettierrc.json"), JSON.stringify({ semi: false }))
  return await Instance.provide({
    directory: project.path,
    init: InstanceBootstrap,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Actual formatter result contract" })
      return fn(project.path, {
        sessionID: session.id,
        messageID: Identifier.ascending("message"),
        callID: "actual-formatter",
        agent: "coding",
        abort: new AbortController().signal,
        messages: [],
        metadata() {},
        executionSurface: Tool.executionSurface(["write", "edit", "apply_patch", "code_intel"], []),
        executionAuthority: {
          kind: "conversation",
          sessionID: session.id,
          projectID: Instance.project.id,
          directory: project.path,
        },
      })
    },
  })
}

test("multi-file patches report binding errors at committed positions before the first diff", async () => {
  await projectWithFormatter(async (directory, ctx) => {
    const patchText = [
      "*** Begin Patch",
      "*** Add File: notes.txt",
      "+" + "a long unrelated first file ".repeat(50),
      "*** Add File: compute.js",
      "+const value=7;function compute(){const result=value;const value=8;return result}",
      "*** End Patch",
    ].join("\n")
    const result = await (await ApplyPatchTool.init()).execute({ patchText }, ctx)
    expect(await fs.readFile(path.join(directory, "compute.js"), "utf8")).toBe(
      "const value = 7\nfunction compute() {\n  const result = value\n  const value = 8\n  return result\n}\n",
    )
    expect(result.output.split("\n\n")[1]).toBe(
      '<lsp-diagnostics file="compute.js" errors="1">\n' +
      "  - compute.js:3:18: JavaScript: Cannot access 'value' before initialization (declared at 4:9). [lexical-initialization]\n" +
      "</lsp-diagnostics>",
    )
  }, true)
})

test("write and edit locate immediate lexical accesses among named exports and deferred closures", async () => {
  await projectWithFormatter(async (directory, ctx) => {
    const filePath = path.join(directory, "values.mjs")
    const content = [
      "export { later }",
      "const deferred = () => later",
      "const later = 1",
      "let current = current + 1",
      "",
    ].join("\n")
    const write = await (await WriteTool.init()).execute({ filePath, content }, ctx)
    expect(write.output.split("\n\n")[1]).toBe(
      '<lsp-diagnostics file="values.mjs" errors="1">\n' +
      "  - values.mjs:4:15: JavaScript: Cannot access 'current' before initialization (declared at 4:5). [lexical-initialization]\n" +
      "</lsp-diagnostics>",
    )
    const edit = await (await EditTool.init()).execute({
      filePath, oldString: "let current = current + 1", newString: "let current = next\nconst next = deferred()",
    }, ctx)
    expect(edit.output.split("\n\n")[1]).toBe(
      '<lsp-diagnostics file="values.mjs" errors="1">\n' +
      "  - values.mjs:4:15: JavaScript: Cannot access 'next' before initialization (declared at 5:7). [lexical-initialization]\n" +
      "</lsp-diagnostics>",
    )
  }, true)
})

test("explicit JavaScript diagnostics recheck the saved binding and identify the local scope of the result", async () => {
  await projectWithFormatter(async (directory, ctx) => {
    const filePath = path.join(directory, "compute.cjs")
    const content = "const n = 4\nfunction compute() {\n  const result = n\n  let n = 1\n  return result + n\n}\n"
    const written = await (await WriteTool.init()).execute({ filePath, content }, ctx)
    expect(written.output).toContain("compute.cjs:3:18: JavaScript: Cannot access 'n' before initialization")
    const intel = await CodeIntelTool.init()
    const readDiagnostics = async () => {
      const result = await intel.execute({ action: "diagnostics", filePath }, ctx)
      const [header, payload] = result.output.split("\n\n")
      expect(header).toBe("Local JavaScript check only: lexical initialization\nAction: diagnostics (1-based coordinates)")
      expect(result.metadata).toMatchObject({ coordinateBase: 1, localChecks: ["javascript-lexical-initialization"] })
      return JSON.parse(payload!)
    }
    expect(await readDiagnostics()).toMatchObject({
      file: "compute.cjs",
      diagnostics: [{
        code: "lexical-initialization", severityLabel: "error",
        range: { start: { line: 3, character: 18 }, end: { line: 3, character: 19 } },
      }],
    })
    await (await EditTool.init()).execute({ filePath, oldString: "let n = 1", newString: "let delta = 1" }, ctx)
    expect(await readDiagnostics()).toMatchObject({
      file: "compute.cjs", localChecks: ["javascript-lexical-initialization"], diagnostics: [],
    })
  }, true)
})

test("text write reports the actual bytes after its configured native formatter finishes", async () => {
  await projectWithFormatter(async (directory, ctx) => {
    const filePath = path.join(directory, "written.js")
    const result = await (await WriteTool.init()).execute({ filePath, content: original }, ctx)
    const actual = await fs.readFile(filePath, "utf8")
    console.log("FORMAT_WRITE_FACT", JSON.stringify({ actual, reportedAfter: fullDiff(result.metadata.filediff).after }))
    expect({ actual, after: fullDiff(result.metadata.filediff).after, status: result.metadata.filediff?.status }).toEqual({
      actual: formatted,
      after: formatted,
      status: "added",
    })
    committedFromFeedback(result.output, original, actual)
  })
})

test("canonical attachment saves preserve their original bytes in a project with a formatter", async () => {
  await projectWithFormatter(async (directory, ctx) => {
    const bytes = Buffer.from(original),
      reference = await AttachmentStore.write(Instance.project.id, bytes, "text/javascript", "source.js")
    const filePath = path.join(directory, "attachment.js")
    const result = await (await WriteTool.init()).execute({ filePath, attachmentUrl: reference.url }, ctx)
    const actual = await fs.readFile(filePath)
    console.log(
      "FORMAT_ATTACHMENT_FACT",
      JSON.stringify({ original, actual: actual.toString("utf8"), declaredSourceBytes: result.metadata.bytes }),
    )
    expect({ bytes: actual, source: result.metadata.source, output: result.output }).toEqual({
      bytes,
      source: reference,
      output: "Wrote attachment file successfully.",
    })
  })
})

test("HTTP text saves return the actual formatted content and a revision usable by the next save", async () => {
  await projectWithFormatter(async (directory) => {
    const target = path.join(directory, "editor.js")
    await fs.writeFile(target, "const seed = 0\n")
    const headers = { "x-opencorvus-directory": directory, "content-type": "application/json" }
    const read = await Server.App().request("/file/content?path=editor.js", { headers })
    const loaded = (await read.json()) as File.Content
    const first = await Server.App().request("/file/content", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ path: "editor.js", content: original, expectedRevision: loaded.revision }),
    })
    const saved = (await first.json()) as File.Content
    await Bus.TestHooks.disposeOwnedState()
    const observed = await File.read("editor.js")
    const second = await Server.App().request("/file/content", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ path: "editor.js", content: "const next={b:2}\n", expectedRevision: saved.revision }),
    })
    const next = (await second.json()) as File.Content
    console.log(
      "FORMAT_HTTP_FACT",
      JSON.stringify({
        first: first.status,
        returned: saved.content,
        actual: observed.content,
        returnedRevision: saved.revision,
        actualRevision: observed.revision,
        second: second.status,
      }),
    )
    expect({
      first: first.status,
      returned: saved.content,
      actual: observed.content,
      returnedRevision: saved.revision,
      second: second.status,
      next: next.content,
    }).toEqual({
      first: 200,
      returned: formatted,
      actual: formatted,
      returnedRevision: observed.revision,
      second: 200,
      next: "const next = { b: 2 }\n",
    })
    expect(await fs.readFile(target, "utf8")).toBe(next.content)
  })
})

test("edit publishes its actual post-formatter comparison body", async () => {
  await projectWithFormatter(async (directory, ctx) => {
    const editor = path.join(directory, "edited.js")
    await (await WriteTool.init()).execute({ filePath: editor, content: "const x = 0\n" }, ctx)
    const edit = await (
      await EditTool.init()
    ).execute({ filePath: editor, oldString: "const x = 0", newString: "const x={a:1}" }, ctx)
    expect({ actual: await fs.readFile(editor, "utf8"), after: fullDiff(edit.metadata.filediff).after }).toEqual({
      actual: formatted,
      after: formatted,
    })
    committedFromFeedback(edit.output, original, formatted)
  })
})

test("new edits and file creation observe their completed formatter", async () => {
  await projectWithFormatter(async (directory, ctx) => {
    const edited = await (
      await EditTool.init()
    ).execute({ filePath: path.join(directory, "new-edit.js"), oldString: "", newString: original }, ctx)
    expect({
      actual: await fs.readFile(path.join(directory, "new-edit.js"), "utf8"),
      after: fullDiff(edited.metadata.filediff).after,
    }).toEqual({ actual: formatted, after: formatted })
    committedFromFeedback(edited.output, original, formatted)
    const created = await File.create({ path: "created.js", type: "file", content: original })
    await Bus.TestHooks.disposeOwnedState()
    expect({ path: created.path, actual: await fs.readFile(path.join(directory, created.path), "utf8") }).toEqual({
      path: "created.js",
      actual: formatted,
    })
  })
})

test("Task text writes finish the real native formatter within their recorded process authority", async () => {
  await projectWithFormatter(async (directory, ctx) => {
    const taskID = Identifier.ascending("task"),
      now = Date.now()
    const binding = await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: directory,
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
          title: "Native formatter contract",
          request: "Write formatted text",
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
      directory,
    }
    const result = await (
      await WriteTool.init()
    ).execute({ filePath: path.join(directory, "task.js"), content: original }, ctx)
    expect({
      actual: await fs.readFile(path.join(directory, "task.js"), "utf8"),
      after: fullDiff(result.metadata.filediff).after,
    }).toEqual({ actual: formatted, after: formatted })
    committedFromFeedback(result.output, original, formatted)
  })
})

test("the committed text in a write result supports consecutive contextual edits", async () => {
  await projectWithFormatter(async (directory, ctx) => {
    const filePath = path.join(directory, "continued.js")
    const written = await (await WriteTool.init()).execute({ filePath, content: original }, ctx)
    const first = committedFromFeedback(written.output, original, formatted)
    const submitted = "const x={a:2}\n"
    const updated = await (
      await EditTool.init()
    ).execute({ filePath, oldString: first.trimEnd(), newString: submitted.trimEnd() }, ctx)
    const second = committedFromFeedback(updated.output, submitted, "const x = { a: 2 }\n")
    const edited = await (
      await EditTool.init()
    ).execute({ filePath, oldString: second.trimEnd(), newString: "const x={a:3}" }, ctx)
    const final = committedFromFeedback(edited.output, "const x={a:3}\n", "const x = { a: 3 }\n")
    expect({ actual: await fs.readFile(filePath, "utf8"), after: fullDiff(edited.metadata.filediff).after }).toEqual({
      actual: final,
      after: final,
    })
  })
})

test("already formatted text returns its original successful write result", async () => {
  await projectWithFormatter(async (directory, ctx) => {
    const filePath = path.join(directory, "formatted.js")
    const result = await (await WriteTool.init()).execute({ filePath, content: formatted }, ctx)
    expect({ output: result.output, actual: await fs.readFile(filePath, "utf8") }).toEqual({
      output: "Wrote file successfully.",
      actual: formatted,
    })
  })
})

test.each(["\r\n", ""])("formatter feedback retains Unicode paths and submitted ending %j", async (ending) => {
  await projectWithFormatter(async (directory, ctx) => {
    const filePath = path.join(directory, "交接 目录", "原始 CAFÉ-Ω.js")
    const submitted = `const label={text:"CAFÉ-Ω, 北门"}${ending}`
    const committed = 'const label = { text: "CAFÉ-Ω, 北门" }\n'
    const result = await (await WriteTool.init()).execute({ filePath, content: submitted }, ctx)
    const reported = committedFromFeedback(result.output, submitted, committed)
    expect({ actual: await fs.readFile(filePath, "utf8"), after: fullDiff(result.metadata.filediff).after }).toEqual({
      actual: reported,
      after: reported,
    })
  })
})

test("copy, move and upload retain exact transferred bytes with a configured formatter", async () => {
  await projectWithFormatter(async (directory) => {
    await fs.writeFile(path.join(directory, "source.js"), original)
    const source = await File.stat("source.js")
    const copied = await File.copy({
      path: "source.js", newPath: "copied.js",
      expectedEntryKind: source.entryKind, expectedEntryIdentity: source.entryIdentity,
    })
    await Bus.TestHooks.disposeOwnedState()
    expect({
      source: await fs.readFile(path.join(directory, "source.js"), "utf8"),
      copy: await fs.readFile(path.join(directory, "copied.js"), "utf8"),
    }).toEqual({ source: original, copy: original })
    await File.move({ path: "copied.js", newPath: "moved.js", expectedEntryKind: copied.node.entryKind, expectedEntryIdentity: copied.node.entryIdentity })
    await Bus.TestHooks.disposeOwnedState()
    expect(await fs.readFile(path.join(directory, "moved.js"), "utf8")).toBe(original)
    const uploaded = await File.upload({
      targetDir: "",
      files: [{ name: "uploaded.js", contentBase64: Buffer.from(original).toString("base64") }],
    })
    await Bus.TestHooks.disposeOwnedState()
    expect({
      actual: await fs.readFile(path.join(directory, "uploaded.js"), "utf8"),
      bytes: uploaded[0]?.bytes,
    }).toEqual({ actual: original, bytes: Buffer.byteLength(original) })
  })
})
