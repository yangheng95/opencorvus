import { afterEach, expect, test } from "bun:test"
import { Memory } from "@/memory"
import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { ProjectIdentityConvergence } from "@/project/identity-convergence"
import { Database, eq, sql } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("full-text matches require canonical ownership and move with converged files", async () => {
  await using directory = await memoryProject()
  const canonical = await Instance.provide({ directory: directory.path, fn: () => Instance.project.id })
  await Instance.disposeAll()
  const duplicate = "duplicate-project"
  Database.immediateTransaction((db) => {
    const row = db.select().from(ProjectTable).where(eq(ProjectTable.id, canonical)).get()!
    db.insert(ProjectTable)
      .values({ ...row, id: duplicate, generation: crypto.randomUUID() })
      .run()
  })
  const query = "uniquepassage"
  const write = (projectId: string, title: string) =>
    Memory.writeFile({ projectId, source: "user", title, content: query, kind: "note" })
  const original = write(canonical, "Canonical")
  const moved = write(duplicate, "Moved")
  const matches = () =>
    Memory.search({ projectId: canonical, query })
      .map((hit) => hit.fileId)
      .sort()
  Database.immediateTransaction((db) =>
    db.run(sql`UPDATE memory_fts SET project_id=${canonical} WHERE project_id=${duplicate}`),
  )
  expect(matches()).toEqual([original.id])
  Database.immediateTransaction((db) =>
    db.run(sql`UPDATE memory_fts SET project_id=${duplicate} WHERE chunk_id IN
    (SELECT id FROM memory_chunk WHERE file_id=${moved.id})`),
  )
  await ProjectIdentityConvergence.converge({ worktree: directory.path, canonicalProjectID: canonical })
  expect(matches()).toEqual([original.id, moved.id].sort())
}, 60_000)
