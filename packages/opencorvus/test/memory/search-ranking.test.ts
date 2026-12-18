import { afterEach, expect, test } from "bun:test"
import { Memory } from "../../src/memory"
import { MemoryChunkTable } from "../../src/memory/memory.sql"
import { MemorySearch } from "../../src/memory/search"
import { Instance } from "../../src/project/instance"
import { Database, eq } from "../../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("weighted memory winners agree across page sizes, minimum scores and automatic recall", async () => {
  await using project = await memoryProject("weighted-memory-page")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectId = Instance.project.id
    const query = "dockledger"
    const scope = { projectId, source: "user", kind: "fact" } as const
    for (let i = 0; i < 8; i++) {
      Memory.writeFile({ ...scope, title: `Draft ${i}`, content: `${query} ${query}`, importance: 0, confidence: 0 })
    }
    const winner = Memory.writeFile({
      ...scope, title: "Signed receipt", content: `Use the signed ${query} entry.`, importance: 100, confidence: 100,
    })
    await Database.awaitEffectIdle(30_000)
    Database.close()

    const winners = (resultUnit: "file" | "chunk") => [1, 2, 9].map(limit => {
      const hits = Memory.search({ projectId, query, resultUnit, limit, minScore: 0.2, passageExcerpts: true })
      return hits.map(hit => hit.fileId)
    })
    const expected = [[winner.id], [winner.id], [winner.id]]
    expect({
      files: winners("file"), chunks: winners("chunk"),
      recall: Memory.recall({ projectId, query, limit: 1 }).map(hit => hit.fileId),
    }).toEqual({ files: expected, chunks: expected, recall: [winner.id] })

    Memory.writeFile({
      ...scope, title: "Index", importance: 0, confidence: 0,
      content: Array.from({ length: 210 }, (_, i) => `## Batch ${i}\n${query} ${query} ${query}`).join("\n\n"),
    })
    const matches = Memory.search({ projectId, query, limit: 50, minScore: 0.2 })
    expect(matches.map(hit => hit.fileId)).toEqual([winner.id])
  } })
}, 60_000)

test("weighted relevance uses stored metrics and accepts the exact threshold", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectId = Instance.project.id
    const scope = { projectId, source: "user", kind: "fact", content: "inboundreceipt" } as const
    const files = [0, 50, 100].map(metric => Memory.writeFile({
      ...scope, title: "Receipt", importance: metric, confidence: metric,
    }))
    const search = { projectId, query: scope.content, minScore: 0 }
    const hits = Memory.search(search)
    expect(hits.map(hit => hit.fileId)).toEqual(files.map(file => file.id).toReversed())
    expect(hits[0]!.score / hits[2]!.score).toBeCloseTo((1.3 * 1.25) / (0.8 * 0.85), 10)
    expect(hits[1]!.score / hits[2]!.score).toBeCloseTo((1.05 * 1.05) / (0.8 * 0.85), 10)
    expect(Memory.search({ ...search, minScore: hits[0]!.score })).toEqual([hits[0]!])
  } })
})

test("temporal decay is opt-in and favors the more recent of two otherwise equal records", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectId = Instance.project.id
    const scope = { projectId, source: "user", title: "Receipt", content: "receiptcode" } as const
    const old = Memory.writeFile(scope)
    const fresh = Memory.writeFile(scope)
    const now = Date.now()
    Database.use(db => {
      db.update(MemoryChunkTable).set({ time_created: now - 60 * 86_400_000 }).where(eq(MemoryChunkTable.file_id, old.id)).run()
      db.update(MemoryChunkTable).set({ time_created: now }).where(eq(MemoryChunkTable.file_id, fresh.id)).run()
    })
    const search = { projectId, query: scope.content, minScore: 0 }
    const equal = Memory.search(search)
    expect(equal.map(hit => hit.fileId)).toEqual([fresh.id, old.id])
    expect(equal[0]!.score).toEqual(equal[1]!.score)
    const decayed = Memory.search({ ...search, temporalDecay: true })
    expect(decayed.map(hit => hit.fileId)).toEqual([fresh.id, old.id])
    expect(decayed[1]!.score / decayed[0]!.score).toBeCloseTo(0.25, 10)
  } })
})

test("memory metrics normalize to their persisted range and defaults", () => {
  expect(MemorySearch.clampScore(Number.NaN, 60)).toBe(60)
  expect(MemorySearch.clampScore(10_000, 75)).toBe(100)
})
