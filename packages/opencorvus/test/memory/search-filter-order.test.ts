import { afterEach, describe, expect, test } from "bun:test"
import { prefetchContext } from "../../src/agent/context-tools"
import { Memory } from "../../src/memory"
import { MemoryChunkTable } from "../../src/memory/memory.sql"
import { Instance } from "../../src/project/instance"
import { Database, eq } from "../../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

describe("Memory exact filter ordering", () => {
  test("a common term retains the strongest hit ahead of a newer passing mention", async () => {
    await using project = await memoryProject("memory-common-term")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectId = Instance.project.id
        const scope = { projectId, source: "user", kind: "fact" } as const
        const report = Memory.writeFile({ ...scope, title: "河口月报", content: "河口月报按自然月汇总。" })
        const handoff = Memory.writeFile({ ...scope, title: "库房交接", content: "此流程不影响河口月报。" })
        Database.use((db) =>
          db.update(MemoryChunkTable).set({ time_created: 1 }).where(eq(MemoryChunkTable.file_id, report.id)).run(),
        )

        for (const resultUnit of ["file", "chunk"] as const) {
          const query = { projectId, query: "河口月报", resultUnit }
          const hits = Memory.search({ ...query, limit: 2 })
          expect(hits.map((hit) => hit.fileId)).toEqual([report.id, handoff.id])
          expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score)
          expect(Memory.search({ ...query, limit: 1 }).map((hit) => hit.fileId)).toEqual([report.id])
        }
      },
    })
  })

  test("applies kind and source filters before the bounded full-text candidate window", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectId = Instance.project.id
        for (let index = 0; index < 12; index += 1) {
          const file = Memory.createFile({
            projectId,
            title: `Distractor ${index}`,
            source: "agent",
            kind: "note",
          })
          Memory.writeChunks(file.id, projectId, "exactfiltertoken")
        }
        const expected = Memory.createFile({
          projectId,
          title: "Filtered fact",
          source: "user",
          kind: "fact",
        })
        Memory.writeChunks(expected.id, projectId, "exactfiltertoken")

        expect(
          Memory.search({
            query: "exactfiltertoken",
            projectId,
            limit: 1,
            minScore: 0,
            kinds: ["fact"],
            sources: ["user"],
          }).map((result) => ({ fileId: result.fileId, kind: result.kind, source: result.source })),
        ).toEqual([{ fileId: expected.id, kind: "fact", source: "user" }])
      },
    })
  })

  test("file results reserve candidate slots for distinct notes in the current project", async () => {
    await using project = await memoryProject("memory-file-search")
    await using other = await memoryProject("memory-file-search-other")
    const query = "receivingledger"
    const bestPassage = `## Intake summary\n${Array(10).fill(query).join(" ")}`
    await Instance.provide({
      directory: other.path,
      fn: async () => {
        Memory.writeFile({
          projectId: Instance.project.id,
          title: "Other dock handbook",
          source: "user",
          kind: "note",
          content: bestPassage,
        })
      },
    })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectId = Instance.project.id
        const westText = `${query} used for the original inspection record, which is printed and kept on the west dock.`
        const eastText = `${query} used for the original cart count. The signed handoff remains in the east dock binder.`
        const west = Memory.writeFile({ projectId, source: "user", kind: "note", title: "West seals", content: westText })
        const east = Memory.writeFile({ projectId, source: "user", kind: "note", title: "East carts", content: eastText })
        const handbook = Memory.writeFile({
          projectId,
          source: "user",
          kind: "note",
          title: "Intake handbook",
          content: [bestPassage, ...Array.from({ length: 230 }, (_, i) => `## Section ${i + 1}\n${query} ${query} intake steps.`)].join("\n\n"),
        })

        const chunks = Memory.search({ projectId, query, limit: 50 })
        expect(chunks.map((result) => result.fileId)).toEqual(Array(50).fill(handbook.id))

        const results = Memory.search({ projectId, query, limit: 50, resultUnit: "file" })
        expect(results).toHaveLength(3)
        const expected = new Map([
          [handbook.id, bestPassage],
          [west.id, westText],
          [east.id, eastText],
        ])
        expect(new Map(results.map(({ fileId, content }) => [fileId, content]))).toEqual(expected)

        const recalled = Memory.recall({ projectId, query, limit: 3 })
        expect(new Map(recalled.map(({ fileId, content }) => [fileId, content]))).toEqual(expected)
        const context = prefetchContext(query, "")
        expect(context).toContain(bestPassage.replace(/\s+/g, " "))
        expect(context).toContain(westText)
        expect(context).toContain(eastText)
        const event = Memory.writeFile({ projectId, source: "user", kind: "episode", title: "Unload", content: query })
        const withEvent = Memory.recall({ projectId, query, limit: 4 })
        expect(withEvent.map((item) => item.fileId)).toEqual([...recalled.map((item) => item.fileId), event.id])
      },
    })
  })

  test("file excerpts show the stored accented match beyond a shared opening", async () => {
    await using project = await memoryProject("memory-file-excerpt")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectId = Instance.project.id
        const opening = "Keep the delivery record and the signed checklist at the receiving desk. ".repeat(8)
        const morningText = opening + "The priority is café intakeledger for station seven."
        const nightText = opening + "The priority is intakeledger for the south ramp."
        const morning = Memory.writeFile({ projectId, source: "user", kind: "note", title: "Morning", content: morningText })
        const night = Memory.writeFile({ projectId, source: "user", kind: "note", title: "Night", content: nightText })
        const broad = Memory.search({ projectId, query: "intakeledger", resultUnit: "file" })
        expect(broad).toEqual(expect.arrayContaining([
          expect.objectContaining({ fileId: morning.id, content: morningText, excerpt: expect.stringContaining("café intakeledger for station seven") }),
          expect.objectContaining({ fileId: night.id, content: nightText, excerpt: expect.stringContaining("intakeledger for the south ramp") }),
        ]))

        const accented = Memory.search({ projectId, query: "CAFE intakeledger", resultUnit: "file" })
        expect(accented).toMatchObject([{
          fileId: morning.id,
          content: morningText,
          excerpt: expect.stringContaining("café intakeledger"),
        }])
      },
    })
  })

  test("ranks across kinds by relevance instead of letting kind weight override the score", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectId = Instance.project.id
        // Same term, same document length: only importance and kind weight
        // separate these two. `profile` carries the higher kind weight (1.45 vs
        // 1.1) while `fact` carries the higher importance multiplier, so the
        // combined score favours the fact. Ranking by kind first — which the
        // comparator used to do — put the profile first regardless.
        const profile = Memory.createFile({
          projectId,
          title: "Low importance profile",
          source: "agent",
          kind: "profile",
          importance: 0,
        })
        Memory.writeChunks(profile.id, projectId, "crossrankingtoken")
        const fact = Memory.createFile({
          projectId,
          title: "High importance fact",
          source: "agent",
          kind: "fact",
          importance: 100,
        })
        Memory.writeChunks(fact.id, projectId, "crossrankingtoken")

        const results = Memory.search({ query: "crossrankingtoken", projectId, limit: 10, minScore: 0 })

        expect(new Set(results.map((result) => result.kind))).toEqual(new Set(["profile", "fact"]))
        expect(results.map((result) => result.score)).toEqual(
          [...results.map((result) => result.score)].sort((left, right) => right - left),
        )
        expect(results[0]?.fileId).toBe(fact.id)
      },
    })
  })

  test("rejects singleton document kinds instead of silently returning nothing for them", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectId = Instance.project.id
        // Rejected before the empty-project short circuit, so the caller error
        // does not depend on whether this project has any memory yet.
        expect(() => Memory.search({ query: "anything", projectId, kinds: ["project_context"] })).toThrow(
          /expected one of: profile, lesson, fact, note, episode; received: project_context/,
        )
        expect(() => Memory.search({ query: "anything", projectId, kinds: ["user_message"] })).toThrow(
          /received: user_message/,
        )

        const note = Memory.createFile({ projectId, title: "Real note", source: "agent", kind: "note" })
        Memory.writeChunks(note.id, projectId, "singletondoctoken")
        expect(() => Memory.search({ query: "singletondoctoken", projectId, kinds: ["user_message"] })).toThrow(
          /received: user_message/,
        )
      },
    })
  })
})
