import { afterAll, describe, expect, test } from "bun:test"
import { Instance } from "../src/project/instance"
import { Database } from "../src/storage/db"
import { ProjectMemory } from "../src/memory/project-memory"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(async () => {
  await resetMemoryDatabase()
})

describe("Work Ledger interruption activity", () => {
  test("each ledger reader coalesces new memory publications by project across wakeups", async () => {
    await using first = await memoryProject("notice-first")
    await using second = await memoryProject("notice-second")
    const publish = (directory: string, generation: string) => Instance.provide({
      directory,
      fn: async () => {
        const projectID = Instance.project.id
        Database.immediateTransaction((db) => ProjectMemory.setStatusInTransaction(db, {
          projectID, generation, status: "capacity_reached", message: "Project memory capacity reached",
        }))
        return { projectID, sequence: expect.any(Number) }
      },
    })
    await publish(first.path, "before")
    const primary = ProjectMemory.createNoticeReader()
    const a = await publish(first.path, "revision-a")
    const secondary = ProjectMemory.createNoticeReader()
    const b = await publish(second.path, "revision-b")
    await publish(second.path, "revision-c")
    const both = primary()
    expect(both).toHaveLength(2)
    expect(both).toEqual(expect.arrayContaining([a, b]))
    expect(secondary()).toEqual([b])
    await publish(first.path, "revision-d")
    expect(primary()).toEqual([a])
    expect(secondary()).toEqual([a])
  })
})
