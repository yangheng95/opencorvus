import { afterEach, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Memory } from "../../src/memory"
import { ProjectMemory } from "../../src/memory/project-memory"
import { Instance } from "../../src/project/instance"
import { Database } from "../../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("independent writers return one stable keyed identity per project and commit matching text and index", async () => {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Memory writers require the repository test runtime")
  await using a = await memoryProject("east")
  await using b = await memoryProject("west")
  const east = await Instance.provide({ directory: a.path, fn: async () => Instance.project.id })
  const west = await Instance.provide({ directory: b.path, fn: async () => Instance.project.id })
  expect(new Set([east, west]).size).toBe(2)
  const writers = [east, east, west, west].map((projectId, index) => {
    const writer = `peer${index}`
    const child = Bun.spawn([
      process.execPath,
      `--config=${path.resolve(import.meta.dir, "../empty-bunfig.toml")}`,
      path.resolve(import.meta.dir, "../fixture/memory-writer.ts"),
      root, Database.Path(), projectId, writer,
    ], { cwd: path.resolve(import.meta.dir, "../.."), env: process.env, stdout: "pipe", stderr: "pipe" })
    const result = Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    return { child, projectId, writer, result, ready: path.join(root, `memory-writer-${writer}.ready`) }
  })
  try {
    const deadline = Date.now() + 40_000
    while (writers.some((worker) => !fs.existsSync(worker.ready))) {
      const failed = writers.find((worker) => worker.child.exitCode !== null)
      if (failed) throw new Error(`Writer failed during startup: ${(await failed.result)[2]}`)
      if (Date.now() > deadline) throw new Error("Memory writers did not become ready")
      await Bun.sleep(10)
    }
    fs.writeFileSync(path.join(root, "memory-writers.start"), "start")
    const results = await Promise.all(writers.map((worker) => worker.result))
    for (const [code, , message] of results) expect(code, message).toBe(0)
    for (const projectId of [east, west]) {
      const document = ProjectMemory.read(projectId)
      expect(document).toMatchObject({ revision: 0, status: "idle", pendingCount: 0 })
      const files = Memory.listFiles({ projectId, kinds: ["fact"] })
      expect(files).toHaveLength(1)
      const file = files[0]!
      const finalTitles: string[] = []
      for (const [index, worker] of writers.entries()) {
        if (worker.projectId !== projectId) continue
        finalTitles.push(`handoff ${worker.writer} revision 16`)
        expect(JSON.parse(results[index]![1])).toEqual({
          created: document.timeCreated,
          receipts: Array.from({ length: 16 }, (_, i) => ({
            id: file.id, title: `handoff ${worker.writer} revision ${i + 1}`, projectId,
          })),
        })
      }
      expect(finalTitles).toContain(file.title)
      const writer = file.title.split(" ")[1]
      const receipt = `## Receipt\n\nConfirmed ${writer} / 16`
      const record = Memory.readFileInProject({ fileId: file.id, projectId })
      expect(record?.content).toBe(`## Dispatch\n\n${file.title}\n\n${receipt}`)
      expect(Memory.search({ projectId, query: "Confirmed" }).map((hit) => hit.content)).toEqual([receipt])
    }
  } finally {
    for (const { child } of writers) if (child.exitCode === null) child.kill()
    await Promise.all(writers.map((worker) => worker.result))
  }
}, 90_000)
