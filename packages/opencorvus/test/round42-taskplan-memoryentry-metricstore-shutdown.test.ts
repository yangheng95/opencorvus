import { afterEach, describe, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { sanitizeJSON } from "@/memory/project-memory-entry"
import { TaskPlan } from "@/memory/task-plan"
import { TaskPlanTable } from "@/memory/task-plan.sql"
import { readSpecsForTask, registerBaselineSpec } from "@/metrics/store"
import { Instance } from "@/project/instance"
import {
  clearServerShutdownHandler,
  registerServerShutdownHandler,
  requestServerShutdown,
} from "@/server/shutdown"
import { Session } from "@/session"
import { Database, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 42: TaskPlan.toMarkdown cyclic parent_id safety", () => {
  test("renders all tasks once without stack overflow when parent_id edges form a cycle", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "root", title: "Cycle safety" })
        const firstID = Identifier.ascending("task")
        const secondID = Identifier.ascending("task")
        Database.transaction((db) => {
          db.insert(TaskPlanTable)
            .values([
              { id: firstID, session_id: session.id, parent_id: null, goal: "Cycle A", priority: 2 },
              { id: secondID, session_id: session.id, parent_id: firstID, goal: "Cycle B", priority: 1 },
            ])
            .run()
          db.update(TaskPlanTable).set({ parent_id: secondID }).where(eq(TaskPlanTable.id, firstID)).run()
        })

        const markdown = TaskPlan.toMarkdown(session.id)
        expect(markdown).toContain(`[ ] Cycle A [${firstID}]`)
        expect(markdown).toContain(`  [ ] Cycle B [${secondID}]`)
      },
    })
  })
})

describe("Round 42: project-memory-entry sanitizeJSON DAG and cycle contract", () => {
  test("sanitizes shared non-cyclic sibling objects cleanly and marks true cycles without stack overflow", () => {
    const shared = { note: "password=super-secret-value" }
    const dag = { first: shared, second: shared }
    expect(sanitizeJSON(dag)).toEqual({
      first: { note: "password=<redacted>" },
      second: { note: "password=<redacted>" },
    })

    const cyclic: Record<string, unknown> = { note: "token=my-secret-token" }
    cyclic.self = cyclic
    expect(sanitizeJSON(cyclic as never)).toEqual({
      note: "token=<redacted>",
      self: "[circular]",
    })
  })
})

describe("Round 42: registerBaselineSpec write-time schema validation", () => {
  test("rejects negative weight, non-finite target/floor, and blank name before writing to SQLite", async () => {
    await using project = await memoryProject()
    const taskID = Identifier.ascending("task")
    const base = {
      task_id: taskID,
      scope: "global" as const,
      goal_id: null,
      name: "valid_metric",
      description: "Validate baseline metric spec at write time",
      unit: "ratio",
      direction: "higher_better" as const,
      target: 1,
      floor: 0,
      weight: 1,
      observation_class: "quality" as const,
      evaluator_kind: "prebuilt" as const,
      evaluator_config: {},
    }

    await Instance.provide({
      directory: project.path,
      fn: () => {
        expect(() => registerBaselineSpec({ ...base, weight: -1 })).toThrow()
        expect(() => registerBaselineSpec({ ...base, target: Number.NaN })).toThrow()
        expect(() => registerBaselineSpec({ ...base, floor: Number.POSITIVE_INFINITY })).toThrow()
        expect(() => registerBaselineSpec({ ...base, name: "" })).toThrow()
        expect(readSpecsForTask(taskID)).toEqual([])
      },
    })
  })
})

describe("Round 42: requestServerShutdown synchronous-throw async contract", () => {
  test("returns a rejected Promise instead of throwing synchronously when the shutdown handler throws", async () => {
    const boom = new Error("round42 synchronous shutdown failure")
    const handler = () => {
      throw boom
    }
    registerServerShutdownHandler(handler)
    try {
      const outcome = requestServerShutdown({ source: "http-client", reason: "round42-sync-throw" })
      expect(outcome).toBeInstanceOf(Promise)
      await expect(outcome as Promise<void>).rejects.toBe(boom)
    } finally {
      clearServerShutdownHandler(handler)
    }
  })
})
