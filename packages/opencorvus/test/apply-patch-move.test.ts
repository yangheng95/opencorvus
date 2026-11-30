import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { Tool } from "@/tool/tool"
import { Instance } from "@/project/instance"
import { Patch } from "@/patch"
import { Bus } from "@/bus"
import { File } from "@/file"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { Database } from "@/storage/db"
import { EngineTaskTable } from "@/engine/engine.sql"
import { prepareTaskProcessBinding, insertTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

const before = "# 移动验收\n待校验\n原始正文\n"
const after = "# 移动验收\n已校验\n原始正文\n"
const independent = "# 独立目标\n保留正文\n"

function patch(target: string, source = "README.md") {
  return `*** Begin Patch\n*** Update File: ${source}\n*** Move to: ${target}\n@@\n-待校验\n+已校验\n*** End Patch`
}

async function scope(fn: (directory: string, ctx: Tool.Context) => Promise<void>, task = false) {
  await using project = await memoryProject()
  await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
  await fs.writeFile(path.join(project.path, ".opencorvus/opencorvus.jsonc"), '{"formatter":false}')
  await fs.writeFile(path.join(project.path, "README.md"), before)
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Patch destination integrity" })
      const ctx: Tool.Context = {
        sessionID: session.id,
        messageID: Identifier.ascending("message"),
        agent: "coding",
        messages: [],
        abort: new AbortController().signal,
        metadata() {},
        executionSurface: Tool.executionSurface(["apply_patch"], []),
        executionAuthority: {
          kind: "conversation",
          sessionID: session.id,
          projectID: Instance.project.id,
          directory: project.path,
        },
      }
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
              session_id: session.id,
              source: "test",
              product_pillar: "work",
              title: "Patch move integrity",
              request: "Preserve destination contents",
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
          sessionID: session.id,
          projectID: Instance.project.id,
          directory: project.path,
        }
      }
      await fn(project.path, ctx)
    },
  })
}

for (const task of [false, true]) {
  test(`moves and edits a new Unicode destination with exact comparison and event authority (${task ? "Task native" : "conversation"})`, async () => {
    await scope(async (directory, ctx) => {
      const target = "交接 目录/已校验 说明.md",
        destination = path.join(directory, target)
      const events: unknown[] = []
      const unsubscribe = Bus.subscribe(File.Event.Edited, async (event) => {
        events.push({ ...event.properties, content: await fs.readFile(event.properties.file, "utf8") })
      })
      try {
        const result = await (await ApplyPatchTool.init()).execute({ patchText: patch(target) }, ctx)
        expect(await fs.readFile(destination, "utf8")).toBe(after)
        expect(result.metadata.files).toMatchObject([
          {
            filePath: path.join(directory, "README.md"),
            movePath: destination,
            relativePath: target,
            type: "move",
            before,
            after,
            additions: 1,
            deletions: 1,
          },
        ])
        expect(result.output).toBe(`Success. Updated the following files:\nM ${target}`)
        expect(events).toEqual([
          {
            file: destination,
            processAuthority: task
              ? {
                  kind: "task",
                  taskID: ctx.executionAuthority!.kind === "task" ? ctx.executionAuthority!.taskID : "",
                  cwd: directory,
                }
              : { kind: "host", cwd: directory },
            content: after,
          },
        ])
        expect((await fs.readdir(path.dirname(destination))).sort()).toEqual(["已校验 说明.md"])
      } finally {
        unsubscribe()
      }
    }, task)
  })

  test(`reports an occupied target before committing any section (${task ? "Task native" : "conversation"})`, async () => {
    await scope(async (directory, ctx) => {
      const destination = path.join(directory, "occupied.md")
      await fs.writeFile(destination, independent)
      await fs.writeFile(path.join(directory, "earlier.txt"), "original section\n")
      const text = patch("occupied.md").replace(
        "*** Begin Patch\n",
        "*** Begin Patch\n*** Update File: earlier.txt\n@@\n-original section\n+edited section\n",
      )
      const error = await (await ApplyPatchTool.init()).execute({ patchText: text }, ctx).catch((error) => error)
      expect(error).toMatchObject({
        code: "EEXIST",
        message: `apply_patch verification failed: Move to target already exists: ${destination}`,
      })
      expect(await fs.readFile(path.join(directory, "README.md"), "utf8")).toBe(before)
      expect(await fs.readFile(destination, "utf8")).toBe(independent)
      expect(await fs.readFile(path.join(directory, "earlier.txt"), "utf8")).toBe("original section\n")
    }, task)
  })
}

for (const kind of ["same name", "hard link", "directory", "dangling link"] as const) {
  test(`returns the explicit existing-entry contract for a ${kind}`, async () => {
    await scope(async (directory, ctx) => {
      const target = kind === "same name" ? "README.md" : "occupied.md"
      const destination = path.join(directory, target)
      if (kind === "hard link") await fs.link(path.join(directory, "README.md"), destination)
      if (kind === "directory") {
        await fs.mkdir(destination)
        await fs.writeFile(path.join(destination, "kept.txt"), independent)
      }
      if (kind === "dangling link") await fs.symlink("missing.txt", destination, "file")
      const error = await (await ApplyPatchTool.init())
        .execute({ patchText: patch(target) }, ctx)
        .catch((error) => error)
      expect(error).toMatchObject({
        code: "EEXIST",
        message: `apply_patch verification failed: Move to target already exists: ${destination}`,
      })
      expect(await fs.readFile(path.join(directory, "README.md"), "utf8")).toBe(before)
      if (kind === "directory") expect(await fs.readFile(path.join(destination, "kept.txt"), "utf8")).toBe(independent)
      else if (kind === "dangling link") expect(await fs.readlink(destination)).toBe("missing.txt")
      else expect(await fs.readFile(destination, "utf8")).toBe(before)
    })
  })
}

test.skipIf(process.platform !== "win32")(
  "preserves the actual source entry and body on a Windows case-alias conflict",
  async () => {
    await scope(async (directory, ctx) => {
      const error = await (await ApplyPatchTool.init())
        .execute({ patchText: patch("Readme.md") }, ctx)
        .catch((error) => error)
      expect(error).toMatchObject({
        code: "EEXIST",
        message: `apply_patch verification failed: Move to target already exists: ${path.join(directory, "Readme.md")}`,
      })
      expect(await fs.readFile(path.join(directory, "README.md"), "utf8")).toBe(before)
      expect(await fs.readFile(path.join(directory, "Readme.md"), "utf8")).toBe(before)
      expect((await fs.readdir(directory)).filter((name) => name.toLowerCase() === "readme.md")).toEqual(["README.md"])
    })
  },
)

test("exclusive creation returns EEXIST and preserves both bodies when a real observer occupies a prevalidated destination", async () => {
  await scope(async (directory, ctx) => {
    const destination = path.join(directory, "arrived.md"),
      earlier = path.join(directory, "earlier.txt")
    await fs.writeFile(earlier, "original section\n")
    const unsubscribe = Bus.subscribe(File.Event.Edited, async (event) => {
      if (event.properties.file === earlier) await fs.writeFile(destination, independent, { flag: "wx" })
    })
    try {
      const text = patch("arrived.md").replace(
        "*** Begin Patch\n",
        "*** Begin Patch\n*** Update File: earlier.txt\n@@\n-original section\n+edited section\n",
      )
      const error = await (await ApplyPatchTool.init()).execute({ patchText: text }, ctx).catch((error) => error)
      expect(error).toMatchObject({ code: "EEXIST" })
      expect(await fs.readFile(earlier, "utf8")).toBe("edited section\n")
      expect(await fs.readFile(destination, "utf8")).toBe(independent)
      expect(await fs.readFile(path.join(directory, "README.md"), "utf8")).toBe(before)
    } finally {
      unsubscribe()
    }
  })
})

test("public patch helpers share the same successful move and existing-target error contract", async () => {
  await scope(async (directory) => {
    const source = path.join(directory, "README.md"),
      destination = path.join(directory, "moved.md")
    const moved = await Patch.applyPatch(patch(destination, source))
    expect(moved).toEqual({ added: [], modified: [destination], deleted: [] })
    expect(await fs.readFile(destination, "utf8")).toBe(after)
    await fs.writeFile(source, before)
    const collision = await Patch.applyPatch(patch(destination, source)).catch((error) => error)
    expect(collision).toMatchObject({
      code: "EEXIST",
      message: `apply_patch verification failed: Move to target already exists: ${destination}`,
    })
    const verified = await Patch.maybeParseApplyPatchVerified(["apply_patch", patch(destination, source)], directory)
    expect(verified).toMatchObject({ type: Patch.MaybeApplyPatchVerified.CorrectnessError, error: { code: "EEXIST" } })
    expect(await fs.readFile(source, "utf8")).toBe(before)
    expect(await fs.readFile(destination, "utf8")).toBe(after)
  })
})
