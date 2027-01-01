import { afterEach, expect, test } from "bun:test"
import { createRightSidebarConversationSession } from "../src/chat/session"
import { Event as EngineEvent } from "../src/engine/model"
import { EngineProtocol } from "../src/engine/protocol"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { Identifier } from "../src/id/id"
import { ensureMissionSession } from "../src/mission/session"
import { Instance } from "../src/project/instance"
import { Server } from "../src/server/server"
import { Session } from "../src/session"
import { Database } from "../src/storage/db"
import { listWorkLedger, readWorkLedgerSelection } from "../src/work-ledger/projection"
import { WorkLedgerList } from "@opencorvus-ai/transport-protocol"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function createTask(title: string, mission?: { id: string; missionID: string }) {
  const taskID = Identifier.ascending("task")
  const packageRevision = {
    scope: "built_in" as const,
    projectID: null,
    namespace: "builtin",
    id: "base",
    version: "2026.08.13.1",
    packageDigest: "a".repeat(64),
  }
  const now = Date.now()
  persistEstablishedTask({
    taskID,
    title,
    request: "Verify Work Ledger lastSettledAt projection",
    rootSession: Session.prepareRootNext({ kind: "root", directory: Instance.directory, title }),
    now,
    productPillar: "work",
    source: mission ? "mission" : "right-sidebar-conversation",
    projectID: Instance.project.id,
    metadata: mission
      ? { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } }
      : { actor: "user" },
    packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  return taskID
}

async function appendAssistantTurn(input: {
  sessionID: string
  directory: string
  createdAt: number
  completedAt?: number
  summary?: boolean
  agent?: string
}) {
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: input.sessionID,
    role: "user",
    author: "user",
    time: { created: input.createdAt },
    agent: input.agent ?? "chat",
    model: { providerID: "test", modelID: "test" },
  })
  return Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: input.sessionID,
    role: "assistant",
    author: input.agent ?? "chat",
    parentID: user.id,
    time: {
      created: input.createdAt + 1,
      ...(input.completedAt !== undefined ? { completed: input.completedAt } : {}),
    },
    ...(input.summary ? { summary: true } : {}),
    agent: input.agent ?? "chat",
    providerID: "test",
    modelID: "test",
    path: { cwd: input.directory, root: input.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
  })
}

test("Work Ledger projects durable lastSettledAt across chat, task, and mission turns", async () => {
  await using project = await memoryProject("work-ledger-last-settled")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const chat = await createRightSidebarConversationSession("chat", { title: "Multi-turn Chat" })
      const mission = await ensureMissionSession({
        missionID: "settled-mission",
        defaultCwd: project.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      const standaloneTaskID = await createTask("Standalone Task")
      const childTaskID = await createTask("Mission Child Task", mission)

      const base = Date.now()
      // Turn 1 settles on chat, followed by a compaction summary message and a rename.
      await appendAssistantTurn({ sessionID: chat.id, directory: project.path, createdAt: base, completedAt: base + 100 })
      await appendAssistantTurn({
        sessionID: chat.id,
        directory: project.path,
        createdAt: base + 150,
        completedAt: base + 200,
        summary: true,
      })
      await Session.setTitle({ sessionID: chat.id, title: "Renamed Multi-turn Chat" })

      // Standalone task settles once.
      const taskReceipt = Database.transaction(() => {
        return EngineProtocol.emitInTransaction(
          EngineEvent.TaskSettled,
          {
            taskID: standaloneTaskID,
            ingressID: Identifier.ascending("artifact"),
            dispositionID: Identifier.ascending("artifact"),
            summary: "Turn 1 settled",
          },
          { source: "task-control", emittedAt: base + 300 },
        )
      })

      // Mission replies at base + 400, then child task settles later at base + 500.
      await appendAssistantTurn({
        sessionID: mission.id,
        directory: project.path,
        createdAt: base + 350,
        completedAt: base + 400,
        agent: "mission",
      })
      const childReceipt = Database.transaction(() => {
        return EngineProtocol.emitInTransaction(
          EngineEvent.TaskSettled,
          {
            taskID: childTaskID,
            ingressID: Identifier.ascending("artifact"),
            dispositionID: Identifier.ascending("artifact"),
            summary: "Child settled",
          },
          { source: "task-control", emittedAt: base + 500 },
        )
      })

      const response = await Server.App().request("/work-ledger?" + new URLSearchParams({ directory: project.path }))
      expect(response.status).toBe(200)
      const list = WorkLedgerList.parse(await response.json())

      const chatRow = list.rows.find((row) => row.kind === "chat" && row.id === chat.id)
      const taskRow = list.rows.find((row) => row.kind === "task" && row.id === standaloneTaskID)
      const missionRow = list.rows.find((row) => row.kind === "mission" && row.id === mission.missionID)

      expect(chatRow).toMatchObject({ kind: "chat", id: chat.id, lastSettledAt: base + 100 })
      expect(taskReceipt.time.emitted).toBeGreaterThanOrEqual(base + 300)
      expect(childReceipt.time.emitted).toBeGreaterThanOrEqual(base + 500)
      expect(taskRow).toMatchObject({ kind: "task", id: standaloneTaskID, lastSettledAt: taskReceipt.time.emitted })
      expect(missionRow).toMatchObject({ kind: "mission", id: mission.missionID, lastSettledAt: childReceipt.time.emitted })
      expect(missionRow?.kind === "mission" ? missionRow.tasks[0]?.lastSettledAt : undefined).toBe(childReceipt.time.emitted)

      // Turn 2 advances chat lastSettledAt; readWorkLedgerSelection matches listWorkLedger.
      await appendAssistantTurn({ sessionID: chat.id, directory: project.path, createdAt: base + 600, completedAt: base + 700 })
      const updatedList = await listWorkLedger({ directory: project.path })
      const updatedChat = updatedList.rows.find((row) => row.kind === "chat" && row.id === chat.id)
      expect(updatedChat).toMatchObject({ kind: "chat", id: chat.id, lastSettledAt: base + 700 })

      const selectedChat = await readWorkLedgerSelection({ kind: "session", id: chat.id, directory: project.path })
      expect(selectedChat).toMatchObject({ kind: "chat", id: chat.id, lastSettledAt: base + 700 })

      const selectedTask = await readWorkLedgerSelection({ kind: "task", id: standaloneTaskID, directory: project.path })
      expect(selectedTask).toMatchObject({ kind: "task", id: standaloneTaskID, lastSettledAt: taskReceipt.time.emitted })
    },
  })
}, 60_000)
