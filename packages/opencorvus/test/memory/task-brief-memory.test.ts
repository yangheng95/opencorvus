import { afterEach, expect, test } from "bun:test"
import { EffectiveConfig } from "../../src/config/effective"
import { EngineTaskTable } from "../../src/engine"
import { insertTaskPackageRevisionBinding } from "../../src/engine/task-package-revision-binding"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { Identifier } from "../../src/id/id"
import { Memory } from "../../src/memory"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { Database, eq } from "../../src/storage/db"
import { EngineService } from "../../src/task-api"
import { WorkbenchBriefSnapshotTable } from "../../src/workbench/workbench.sql"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("the board and brief reflect project corrections while the original task stays unchanged", async () => {
  await using project = await memoryProject("brief-memory")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const title = "栖岸清单"
      const session = await Session.create({ kind: "root", title })
      const taskID = Identifier.ascending("task")
      const packageRevision = await PromptProfileResolver.resolveActivePackageRevision({
        projectDirectory: Instance.project.worktree,
        config: await EffectiveConfig.snapshotCurrent(),
      })
      const timeCreated = Date.now()
      Database.immediateTransaction((db) => {
        db.insert(EngineTaskTable).values({
          id: taskID,
          project_id: projectId,
          session_id: session.id,
          source: "test",
          product_pillar: "work",
          title,
          request: "到货签收",
          time_created: timeCreated,
        }).run()
        insertTaskPackageRevisionBinding({ db, taskID, packageRevision, timeCreated })
      })
      const brief = async () => (await EngineService.getBrief({ taskID })).content
      const original = await brief()
      const note = { projectId, title: "交接约定", key: "handoff", source: "agent", kind: "fact" } as const
      const file = Memory.writeFile({ ...note, content: "栖岸清单于周三到货签收。" })
      const first = await brief()
      expect(first).toContain("交接约定: 栖岸清单于周三到货签收。")

      Memory.writeFile({ ...note, content: "栖岸清单于周六到货签收。" })
      const board = await EngineService.getBoard(taskID)
      expect(board.brief.content).toBe(first.replace("周三", "周六"))
      expect(await brief()).toBe(board.brief.content)
      expect((await EngineService.getBoard(taskID)).brief).toEqual(board.brief)

      const evidence = "栖岸清单在东侧三号台到货签收。"
      const otherSection = "## 到货签收\n到货签收后入库。"
      Memory.writeFile({ ...note, content: "当日货物逐项登记。".repeat(80) + evidence + "\n\n" + otherSection })
      const passages = (await brief()).split("\n").filter((line) => line.startsWith("- [project]"))
      expect(passages).toEqual([expect.stringContaining(evidence)])
      Memory.deleteFileInProject({ fileId: file.id, projectId })
      expect(await brief()).toBe(original)
      const snapshots = Database.use((db) =>
        db.select().from(WorkbenchBriefSnapshotTable).where(eq(WorkbenchBriefSnapshotTable.task_id, taskID)).all(),
      )
      expect(snapshots).toHaveLength(5)
    },
  })
})
