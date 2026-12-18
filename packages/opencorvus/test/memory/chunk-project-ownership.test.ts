import { afterEach, expect, spyOn, test } from "bun:test"
import { Memory } from "../../src/memory"
import { ProjectMemory, ProtectedProjectMemoryError } from "../../src/memory/project-memory"
import { Instance } from "../../src/project/instance"
import { Database, NotFoundError, sql } from "../../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("one replacement preserves the same file, receipt and indexed passage times after reopen", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectId = Instance.project.id
    const query = "annualmanifest"
    const content = Array.from({ length: 64 }, (_, i) => `## Section ${i}\n${query}`).join("\n\n")
    const note = { projectId, title: "Report", source: "user", key: "report", content } as const
    const first = Memory.writeFile({ ...note, content: "Draft" })
    const file = Memory.writeFile(note)
    const target = { projectId, fileId: file.id }
    const direct = Memory.createFile({ projectId, title: "Supplement", source: "agent" })
    const receipt = Memory.writeChunks(direct.id, projectId, content)
    await Database.awaitEffectIdle(30_000)
    Database.close()

    const updated = Memory.readFileInProject(target)!
    const replaced = Memory.readFileInProject({ projectId, fileId: direct.id })!
    const times = (rows: Memory.MemoryChunk[]) => [...new Set(rows.flatMap(row => [row.timeCreated, row.timeUpdated]))]
    const hits = Memory.search({ projectId, query, limit: 8, sources: ["user"] })
    expect(file.id).toBe(first.id)
    expect(updated.file).toEqual(file)
    expect({
      file: times(updated.chunks), indexed: [...new Set(hits.map(hit => hit.timeCreated))],
      direct: times(replaced.chunks), receipt: times(receipt),
    }).toEqual({
      file: [file.timeUpdated], indexed: [file.timeUpdated],
      direct: [replaced.file.timeUpdated], receipt: [replaced.file.timeUpdated],
    })
    expect(replaced.chunks).toEqual(receipt)
    expect(hits.map(hit => hit.chunkId)).toEqual(updated.chunks.slice(0, 8).map(chunk => chunk.id))
  } })
}, 60_000)

function writeError(fileID: string, projectID: string): unknown {
  try {
    Memory.writeChunks(fileID, projectID, "replacementtoken replacement content")
  } catch (error) {
    return error
  }
}

test("owned chunks publish their original file identity and searchable content", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const file = Memory.createFile({ projectId: projectID, title: "Owned note", source: "user", kind: "note" })
      const chunks = Memory.writeChunks(file.id, projectID, "ownedchunkcontract original content")
      expect(chunks.map(({ fileId, projectId, content }) => ({ fileId, projectId, content }))).toEqual([
        { fileId: file.id, projectId: projectID, content: "ownedchunkcontract original content" },
      ])
      expect(chunks[0]!.tokenCount).toBeGreaterThan(0)
      expect(
        Memory.search({ projectId: projectID, query: "ownedchunkcontract" }).map(({ fileId, fileTitle, content }) => ({
          fileId,
          fileTitle,
          content,
        })),
      ).toEqual([{ fileId: file.id, fileTitle: "Owned note", content: "ownedchunkcontract original content" }])
    },
  })
})

test("a file from another project maps to the explicit missing-parent error", async () => {
  await using owner = await memoryProject("chunk-owner-project")
  await using caller = await memoryProject("chunk-caller-project")
  let ownerProjectID = ""
  let ownerFileID = ""
  await Instance.provide({
    directory: owner.path,
    fn: async () => {
      ownerProjectID = Instance.project.id
      ownerFileID = Memory.writeFile({
        projectId: ownerProjectID,
        title: "Owner note",
        source: "user",
        content: "owneroriginaltoken original owner content",
      }).id
    },
  })
  await Instance.provide({
    directory: caller.path,
    fn: async () => {
      const projectID = Instance.project.id
      const local = Memory.writeFile({
        projectId: projectID,
        title: "Caller note",
        source: "user",
        content: "calleroriginaltoken original caller content",
      })
      const error = writeError(ownerFileID, projectID)
      expect(error).toBeInstanceOf(NotFoundError)
      expect((error as InstanceType<typeof NotFoundError>).data).toEqual({
        message: `Memory file ${ownerFileID} not found for project ${projectID}`,
      })
      expect(
        Memory.readFileInProject({ fileId: ownerFileID, projectId: ownerProjectID })!.chunks.map(({ content }) => content),
      ).toEqual(["owneroriginaltoken original owner content"])
      expect(
        Memory.readFileInProject({ fileId: local.id, projectId: projectID })!.chunks.map(({ content }) => content),
      ).toEqual(["calleroriginaltoken original caller content"])
      expect(
        Memory.search({ projectId: projectID, query: "calleroriginaltoken" }).map(({ fileId, content }) => ({
          fileId,
          content,
        })),
      ).toEqual([{ fileId: local.id, content: "calleroriginaltoken original caller content" }])
    },
  })
})

test("an unknown file maps to the same explicit missing-parent contract", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const error = writeError("mem_unknown_owned_file", projectID)
      expect(error).toBeInstanceOf(NotFoundError)
      expect((error as InstanceType<typeof NotFoundError>).data).toEqual({
        message: `Memory file mem_unknown_owned_file not found for project ${projectID}`,
      })
      const file = Memory.writeFile({
        projectId: projectID,
        title: "Valid after rejection",
        source: "user",
        content: "validaftererror original content",
      })
      expect(
        Memory.search({ projectId: projectID, query: "validaftererror" }).map(({ fileId, content }) => ({
          fileId,
          content,
        })),
      ).toEqual([{ fileId: file.id, content: "validaftererror original content" }])
    },
  })
})

test("the owned host document retains its protected-write error and original content", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const document = ProjectMemory.read(projectID)
      const fileID = ProjectMemory.TestHooks.documentFile(projectID)
      const error = writeError(fileID, projectID)
      expect(error).toBeInstanceOf(ProtectedProjectMemoryError)
      expect((error as InstanceType<typeof ProtectedProjectMemoryError>).data).toEqual({
        message: `Project memory ledger file ${fileID} is read-only`,
        code: "protected_project_memory",
        fileID,
      })
      const current = ProjectMemory.read(projectID)
      expect({ content: current.content, revision: current.revision }).toEqual({
        content: document.content,
        revision: document.revision,
      })
    },
  })
})

test("the production writeFile path updates the same keyed file and current full-text content", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const original = Memory.writeFile({
        projectId,
        title: "Original keyed note",
        source: "user",
        key: "owned-key",
        content: "first keyed content",
      })
      const updated = Memory.writeFile({
        projectId,
        title: "Updated keyed note",
        source: "user",
        key: "owned-key",
        content: "currentkeyedtoken updated content",
      })
      expect({ id: updated.id, projectId: updated.projectId, title: updated.title, key: updated.key }).toEqual({
        id: original.id,
        projectId,
        title: "Updated keyed note",
        key: "owned-key",
      })
      expect(
        Memory.search({ projectId, query: "currentkeyedtoken" }).map(({ fileId, fileTitle, content }) => ({
          fileId,
          fileTitle,
          content,
        })),
      ).toEqual([
        { fileId: original.id, fileTitle: "Updated keyed note", content: "currentkeyedtoken updated content" },
      ])
    },
  })
})

test("memory previews check the matched file for sibling passages", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectId = Instance.project.id
    const scope = { projectId, source: "user", title: "Inspection" } as const
    const query = "signedintake"
    const single = Memory.writeFile({ ...scope, content: query })
    const multi = Memory.writeFile({ ...scope, content: `## Record\n${query}\n\n## Copies\nFiled` })
    await Database.awaitEffectIdle(30_000)
    Database.close()
    const db = Database.Client()
    using observed = spyOn(db, "all")
    const hits = Memory.search({ projectId, query, passageExcerpts: true })
    expect(new Map(hits.map(hit => [hit.fileId, hit.onlyChunk]))).toEqual(new Map([[single.id, true], [multi.id, false]]))
    const statement = observed.mock.calls[0]![0]
    const plan = db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${statement}`)
    expect(plan.map(row => row.detail)).toContainEqual(expect.stringContaining("memory_chunk_file_idx"))
  } })
}, 60_000)

test("replacement and deletion each retire the exact set of indexed passages in one operation", async () => {
  await using project = await memoryProject("index-replace")
  await using other = await memoryProject("index-neighbor")
  const scope = { title: "Dispatch", source: "user", content: "otherreceipt" } as const
  const neighbor = await Instance.provide({ directory: other.path, fn: async () => {
    const projectId = Instance.project.id
    const file = Memory.writeFile({ ...scope, projectId })
    return Memory.readFileInProject({ fileId: file.id, projectId })!.chunks[0]!.id
  } })
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectId = Instance.project.id
    const document = (size: number) => Array.from({ length: size }, (_, i) => `## Dispatch ${i}\nreceipt ${i}`).join("\n\n")
    const kept = Memory.writeFile({ ...scope, projectId })
    const keptId = Memory.readFileInProject({ fileId: kept.id, projectId })!.chunks[0]!.id
    const file = Memory.writeFile({ ...scope, projectId, content: document(36) })
    const target = { fileId: file.id, projectId }
    const current = () => Memory.readFileInProject(target)!.chunks.map(chunk => chunk.id)
    const indexed = () => Database.allFinalized<{ chunk_id: string }>("SELECT chunk_id FROM memory_fts ORDER BY chunk_id")
      .map(row => row.chunk_id)
    const original = current()
    expect(original).toHaveLength(36)
    const abort = new Error("withdraw replacement")
    expect(() => Database.immediateTransaction((): void => {
      Memory.writeChunks(file.id, projectId, "withdrawn")
      throw abort
    })).toThrow(abort)
    expect(current()).toEqual(original)
    expect(indexed()).toEqual([...original, keptId, neighbor].sort())

    using prepared = spyOn(Database.Client().$client, "prepare")
    const cleanups = () => prepared.mock.calls.filter(([statement]) => /delete from memory_fts\b/i.test(statement)).length
    const updated = Memory.writeChunks(file.id, projectId, document(12))
    const replacements = cleanups()
    expect(indexed()).toEqual([...updated.map(chunk => chunk.id), keptId, neighbor].sort())
    expect(Memory.deleteFileInProject(target)?.id).toBe(file.id)
    const deletions = cleanups() - replacements
    prepared.mockRestore()
    await Database.awaitEffectIdle(30_000)
    Database.close()
    expect(indexed()).toEqual([keptId, neighbor].sort())
    expect(Memory.search({ projectId, query: scope.content }).map(hit => hit.fileId)).toEqual([kept.id])
    expect({ replacements, deletions }).toEqual({ replacements: 1, deletions: 1 })
  } })
}, 60_000)
