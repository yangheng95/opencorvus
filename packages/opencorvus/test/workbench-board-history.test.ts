import { afterEach, expect, test } from "bun:test"
import { recordTaskInfrastructureError } from "@/engine/persist"
import { compileBoard, compileConversationBoard } from "@/workbench/board"
import { Instance } from "@/project/instance"
import { createTask } from "./fixture/conversation-artifact"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { describeTask, renderTaskDescription } from "@/engine/describe"

afterEach(resetMemoryDatabase)

test("a board returns the ordered recent evidence window under the wire budget", async () => {
  await using project = await memoryProject()
  const { taskID } = await createTask(project.path, "Bounded incident history")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const start = Date.now()
      const ids = Array.from({ length: 300 }, (_, i) =>
        recordTaskInfrastructureError({
          taskID,
          component: "history",
          operation: "inspect",
          reason: "detail " + i + "测".repeat(800),
          now: start + i,
        }),
      )
      const board = compileBoard({ taskID })
      expect(board.artifacts.map((item) => item.id)).toEqual(ids.slice(-256))
      expect(board.processIncidents.map((item) => item.id)).toEqual(ids.slice(-256))
      expect(compileConversationBoard(taskID).board.processIncidents.at(-1)?.id).toBe(ids.at(-1))
      expect(Buffer.byteLength(JSON.stringify(board))).toBeLessThanOrEqual(1024 * 1024)
      expect(renderTaskDescription(await describeTask(taskID))).toContain("Bounded incident history")
    },
  })
}, 90_000)
