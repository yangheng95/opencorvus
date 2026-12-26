import { afterEach, expect, test } from "bun:test"
import { mkdir, readFile } from "node:fs/promises"
import path from "node:path"
import { TeamBoardReplayConflictError } from "@/engine/team-board-reducer"
import {
  createTeamBoardItems,
  claimTeamBoardItem,
  updateTeamBoardItem,
  listTaskTeamMessages,
  recordTeamMessage,
} from "@/engine/team-collaboration"
import { listProjectTasks, projectTaskActivityCounts, requireTask } from "@/engine/store"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { Skill } from "@/skill/skill"
import { Database } from "@/storage/db"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "../fixture/engine-git"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("board receipts preserve their original projections and reject changed invocations", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Board windows" })
      const sessionID = requireTask(taskID).session_id!
      const actor = { taskID, sessionID, actorAgentID: "orchestrator" }
      const create = {
        ...actor,
        correlationID: "create",
        items: [
          { title: " First ", tempID: "first", ownedPaths: ["constructor", "toString"] },
          { title: "Next", dependsOn: ["first"] },
        ],
      }
      const created = createTeamBoardItems(create)
      expect(JSON.parse(JSON.stringify(created.board.fileOwnershipMap))).toEqual({
        constructor: ["item-1"],
        toString: ["item-1"],
      })
      const claim = { ...actor, correlationID: "claim", itemID: "item-1" }
      const claimed = claimTeamBoardItem(claim)
      const update = {
        ...actor,
        correlationID: "update",
        itemID: "item-1",
        status: "completed" as const,
        note: " Ready ",
      }
      const updated = updateTeamBoardItem(update)
      expect(updated.newlyReadyItemIDs).toEqual(["item-2"])
      expect(createTeamBoardItems(create)).toEqual({ ...created, createdNow: false })
      expect(claimTeamBoardItem(claim)).toEqual({ ...claimed, claimedNow: false })
      expect(updateTeamBoardItem({ ...update, note: "Ready" })).toEqual({ ...updated, createdNow: false })
      expect(() => createTeamBoardItems({ ...create, items: [{ title: "Changed" }, create.items[1]!] })).toThrow(
        TeamBoardReplayConflictError,
      )
      expect(() => claimTeamBoardItem({ ...claim, actorMemberName: "Changed" })).toThrow(TeamBoardReplayConflictError)
      expect(() => updateTeamBoardItem({ ...update, note: "Changed" })).toThrow(TeamBoardReplayConflictError)
      for (let i = 0; i < 129; i++) {
        updateTeamBoardItem({ ...update, correlationID: "note-" + i, note: String(i) })
      }
      const latest = updateTeamBoardItem({ ...update, correlationID: "last" })
      expect(latest.item.notes.length).toBe(131)
      const reader = ProtocolStore.createTaskEventReader()
      const other = await Session.create({ kind: "assistant", title: "Separate session" })
      Database.immediateTransaction(() => {
        for (let index = 0; index < 260; index++) {
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "session.sample",
            source: "probe",
            aggregate: "session",
            aggregate_id: other.id,
          })
        }
      })
      const send = (i: number) =>
        recordTeamMessage({
          taskID,
          sessionID,
          senderAgentID: "orchestrator",
          correlationID: "message-" + i,
          recipientType: "all",
          kind: i % 2 ? "finding" : "question",
          subject: "Window",
          body: String(i),
        })
      const first = send(0)
      expect(reader().map((event) => event.id)).toEqual([first.id])
      for (let index = 1; index <= 130; index++) send(index)
      expect(reader().length).toBe(130)
      expect(
        listTaskTeamMessages(taskID, { afterID: first.id, kind: "finding", limit: 2 }).map((item) => item.body),
      ).toEqual(["1", "3"])
      expect(
        listTaskTeamMessages(taskID, { scope: "mine", viewerSessionID: other.id, limit: 2 }).map((item) => item.body),
      ).toEqual(["129", "130"])
    },
  })
}, 120000)

test("a filtered page reaches older matching tasks beyond the first candidate batch", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ids: string[] = []
      for (let i = 0; i < 131; i++) {
        ids.push(
          await createEngineGitCheckpointTask(
            {
              projectPath: project.path,
              title: i === 0 ? "Find this title" : "Newer task " + i,
            },
            prepareDirectoryTaskBinding,
          ),
        )
      }
      const selected = listProjectTasks(Instance.project.id, {
        query: "FIND THIS",
        status: requireTask(ids[0]!).activity_status,
        limit: 1,
      })
      expect(selected.map((row) => row.id)).toEqual([ids[0]!])
      expect(projectTaskActivityCounts(Instance.project.id).total_tasks).toBe(131)
    },
  })
}, 120000)

test("paged metrics preserve complete history including cache reads and tool telemetry", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Metrics" })
      Database.immediateTransaction((db) =>
        SessionEventLog.appendBatchInTransaction(
          db,
          session.id,
          Array.from({ length: 270 }, (_, i) => ({
            kind: i % 2 ? ("tool_result" as const) : ("assistant_turn" as const),
            refID: "ref-" + i,
            payload:
              i % 2
                ? { tool: "read", outcome: "completed", duration_ms: 2, output: "x".repeat(5000) }
                : {
                    tokens: { input: 20, output: 10, cache: { read: 5 } },
                    agent: "coding",
                    provider_id: "p",
                    model_id: "m",
                    parent_id: "parent",
                  },
          })),
        ),
      )
      const metrics = SessionEventLog.evaluateHarnessScorecard(session.id)
      expect(metrics).toEqual(SessionEventLog.evaluateHarnessScorecard(session.id, SessionEventLog.list(session.id)))
      expect(metrics).toMatchObject({ assistantTurns: 135, totalPromptTokens: 3375 })
    },
  })
})

test("built-in readers retain their exact revision during a concurrent replacement", async () => {
  await using cache = await memoryDirectory()
  const install = (body: string) =>
    Skill.materializeBuiltinSource({
      cacheRoot: cache.path,
      label: "revision",
      source: {
        name: "window",
        skill: "---\nname: window\ndescription: Inspect the window\n---\n" + body,
        files: { "refs/data.txt": body },
      },
    })
  const original = await install("original")
  const [left, right] = await Promise.all([install("next"), install("next")])
  expect(left).toBe(right)
  for (const [location, body] of [
    [original, "original"],
    [left, "next"],
  ] as const) {
    expect(await readFile(location, "utf8")).toContain(body)
    expect(await readFile(path.join(path.dirname(location), "refs/data.txt"), "utf8")).toBe(body)
  }
})

test("sandbox registration and release use the same physical project identity", async () => {
  await using project = await memoryProject()
  await using other = await memoryDirectory()
  const sandbox = path.join(other.path, "Board")
  await mkdir(sandbox)
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const id = Instance.project.id
      const equivalent = process.platform === "win32" ? sandbox.toLowerCase() : sandbox + path.sep
      await Project.addSandbox(id, sandbox)
      expect((await Project.addSandbox(id, equivalent)).sandboxes).toHaveLength(1)
      expect((await Project.removeSandbox(id, equivalent)).sandboxes).toEqual([])
    },
  })
})
