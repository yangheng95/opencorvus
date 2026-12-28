import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "../src/project/instance"
import { Project } from "../src/project/project"
import { Database, eq } from "../src/storage/db"
import { Server } from "../src/server/server"
import { EngineService } from "../src/task-api"
import { createMissionDraft } from "../src/mission/session"
import { readMissionDurableActivity } from "../src/engine/durable-activity"
import { ProtocolStore } from "../src/protocol/store"
import { Session } from "../src/session"
import { Message } from "../src/session/message"
import { MessageStore } from "../src/session/message-store"
import { createContinuousGoal, updateContinuousGoal } from "../src/continuous-goal/store"
import { File } from "../src/file"
import { Pty } from "../src/pty"
import { UsageStats } from "../src/usage"
import { ProviderUnmeasuredAttemptTable } from "../src/usage/usage.sql"
import { recordProviderActivityEvent } from "../src/session/provider-activity-facts"
import { createProcessorStreamParts } from "../src/session/processor-stream-parts"
import { createProcessorToolState } from "../src/session/processor-tool-state"
import { projectMissionTurnArtifacts } from "../src/conversation/turn-artifacts"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { Identifier } from "../src/id/id"
import { SessionRolloutMemory } from "../src/memory/rollout-summary"
import { findEligibleSessions } from "../src/memory/rollout-summary-facts"
import { MemoryRolloutSummaryTable } from "../src/memory/memory.sql"
import { topRowCandidates } from "../src/work-ledger/candidate-query"
import { ProjectTable } from "../src/project/project.sql"
import { sessionDeletionRetainedWorktrees } from "../src/session/deletion-cleanup"

describe("Harness Slices BY, BY-2, and BZ backend positive contracts", () => {
  test("BY-01: GET /gateway/stats?limit=1 preserves full project task totals and status counts", async () => {
    const previousMode = process.env.OPENCORVUS_TASK_PROCESS_MODE
    process.env.OPENCORVUS_TASK_PROCESS_MODE = "native"
    try {
      await using tmp = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          for (const [title, request] of [
            ["Gateway stats task 1", "First task"],
            ["Gateway stats task 2", "Second task"],
            ["Gateway stats task 3", "Third task"],
          ] as const) {
            await EngineService.createTask(
              { title, request, productPillar: "code", promptProfile: "base" },
              { actor: "user" },
            )
          }

          const app = Server.App()
          const response = await app.request(
            `http://localhost/gateway/stats?directory=${encodeURIComponent(tmp.path)}&limit=1`,
          )
          expect(response.status).toBe(200)
          const body = await response.json()
          expect(body.tasks.total).toBe(3)
          expect(body.tasks.summary.total_tasks).toBe(3)
          expect(body.tasks.summary.running_tasks + body.tasks.summary.inactive_tasks).toBe(3)
          expect((body.tasks.status.running ?? 0) + (body.tasks.status.inactive ?? 0)).toBe(3)
          expect(body.tasks.recent).toHaveLength(1)
        },
      })
    } finally {
      if (previousMode === undefined) delete process.env.OPENCORVUS_TASK_PROCESS_MODE
      else process.env.OPENCORVUS_TASK_PROCESS_MODE = previousMode
    }
  })

  test("BY-02: readMissionDurableActivity advances cursor and digest on durable mission.execution.closed", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const mission = await createMissionDraft({
          title: "Closure cursor mission",
          request: "Audit closure cursor",
          productPillar: "code",
          resolveExpertSquadIDs: async () => ["base"],
        })
        const before = readMissionDurableActivity({
          projectID: Instance.project.id,
          missionID: mission.missionID,
          sessionID: mission.id,
        })
        const closedAt = before.time_updated + 5_000
        Database.immediateTransaction(() => {
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "mission.execution.closed",
            aggregate: "session",
            aggregate_id: mission.id,
            session_id: mission.id,
            source: "test",
            emitted_at: closedAt,
            payload: { mission_id: mission.missionID, reason: "operator_closed" },
          })
        })
        const after = readMissionDurableActivity({
          projectID: Instance.project.id,
          missionID: mission.missionID,
          sessionID: mission.id,
        })
        expect(after.time_updated).toBe(closedAt)
        expect(after.activity_sha256).not.toBe(before.activity_sha256)
      },
    })
  })

  test("BY-03: replaying an older completed Continuous Goal requestID returns revision_conflict once superseded by Goal B", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({
          kind: "assistant",
          metadata: { conversation: { surface: "right-sidebar", experience: "chat" } },
        })
        const owner = { kind: "chat" as const, id: session.id }
        const goalA = createContinuousGoal(owner, { requestID: "cg1", objective: "Goal A", turnBudget: 1 }, "user")
        // Same requestID while Goal A is still the current goal replays cleanly.
        const replayCurrent = createContinuousGoal(owner, { requestID: "cg1", objective: "Goal A", turnBudget: 1 }, "user")
        expect(replayCurrent.id).toBe(goalA.id)

        updateContinuousGoal(
          owner,
          { requestID: "cg1-done", goalID: goalA.id, expectedRevision: goalA.revision, status: "complete", reason: "done" },
          "user",
        )
        const goalB = createContinuousGoal(owner, { requestID: "cg2", objective: "Goal B", turnBudget: 2 }, "user")
        expect(goalB.id).not.toBe(goalA.id)

        let caught: unknown
        try {
          createContinuousGoal(owner, { requestID: "cg1", objective: "Goal A", turnBudget: 1 }, "user")
        } catch (error) {
          caught = error
        }
        expect(caught).toBeDefined()
        const app = Server.App()
        const httpRes = await app.request(
          `http://localhost/continuous-goal/chat/${encodeURIComponent(session.id)}?directory=${encodeURIComponent(tmp.path)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ requestID: "cg1", objective: "Goal A", turnBudget: 1 }),
          },
        )
        expect(httpRes.status).toBe(409)
        const payload = await httpRes.json()
        expect(payload.data?.code).toBe("revision_conflict")
      },
    })
  })

  test("BY-04 & BY-07: strict query validation rejects unknown query keys on task events, expert squad search, and artifact space", async () => {
    const previousMode = process.env.OPENCORVUS_TASK_PROCESS_MODE
    process.env.OPENCORVUS_TASK_PROCESS_MODE = "native"
    try {
      await using tmp = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const app = Server.App()
          const taskID = await EngineService.createTask(
            { title: "Strict query task", request: "Check strict query", productPillar: "code", promptProfile: "base" },
            { actor: "user" },
          )
          const task = { id: taskID }

          const badTaskEvents = await app.request(
            `http://localhost/task/${encodeURIComponent(task.id)}/conversation/events?directory=${encodeURIComponent(tmp.path)}&cursor=1`,
          )
          expect(badTaskEvents.status).toBe(400)

          const goodTaskEvents = await app.request(
            `http://localhost/task/${encodeURIComponent(task.id)}/conversation/events?directory=${encodeURIComponent(tmp.path)}&after=0`,
          )
          expect(goodTaskEvents.status).toBe(200)

          const badSquadSearch = await app.request(
            `http://localhost/expert-squad/search?directory=${encodeURIComponent(tmp.path)}&search=finance`,
          )
          expect(badSquadSearch.status).toBe(400)

          const goodSquadSearch = await app.request(
            `http://localhost/expert-squad/search?directory=${encodeURIComponent(tmp.path)}&query=finance`,
          )
          expect(goodSquadSearch.status).toBe(200)

          const badSpace = await app.request(
            `http://localhost/space/artifacts?directory=${encodeURIComponent(tmp.path)}&query=harbor`,
          )
          expect(badSpace.status).toBe(400)

          const goodSpace = await app.request(
            `http://localhost/space/artifacts?directory=${encodeURIComponent(tmp.path)}&search=harbor`,
          )
          expect(goodSpace.status).toBe(200)
        },
      })
    } finally {
      if (previousMode === undefined) delete process.env.OPENCORVUS_TASK_PROCESS_MODE
      else process.env.OPENCORVUS_TASK_PROCESS_MODE = previousMode
    }
  })

  test("BY-05 & BY-06: PATCH /file/content returns refreshed entryIdentity for chained saves and resolves canonical on-disk casing", async () => {
    await using tmp = await tmpdir({ git: true })
    await fs.writeFile(path.join(tmp.path, "CaseNote.md"), "alpha\n", "utf8")
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const firstRead = await File.read("CaseNote.md")
        expect(firstRead.entryIdentity).toBeTruthy()
        expect(firstRead.revision).toBeTruthy()

        const firstSave = await File.writeText("CaseNote.md", "beta\n", firstRead.revision!, firstRead.entryIdentity)
        expect(firstSave.entryIdentity).toBeTruthy()
        expect(firstSave.revision).toBeTruthy()

        // Consecutive guarded save uses the entryIdentity directly from PATCH response.
        const secondSave = await File.writeText("CaseNote.md", "gamma\n", firstSave.revision!, firstSave.entryIdentity)
        expect(secondSave.content).toBe("gamma\n")
        expect(secondSave.entryIdentity).toBeTruthy()

        // Case-only rename on case-insensitive filesystems (Windows) reflects canonical spelling.
        if (process.platform === "win32") {
          await fs.rename(path.join(tmp.path, "CaseNote.md"), path.join(tmp.path, "casenote.md"))
          const statted = await File.stat("CaseNote.md")
          expect(statted.name).toBe("casenote.md")
          expect(statted.path).toBe("casenote.md")

          const download = await File.openDownload("CaseNote.md")
          try {
            expect(download.filename).toBe("casenote.md")
          } finally {
            download.stream.destroy()
          }
        }
      },
    })
  })

  test("BY-08: Pty.Info schema preserves confirmed size geometry", () => {
    const parsed = Pty.Info.parse({
      id: Identifier.ascending("pty"),
      title: "Shell",
      command: "pwsh",
      args: [],
      cwd: "C:/workspace",
      status: "running",
      pid: 1234,
      size: { rows: 32, cols: 110 },
    })
    expect(parsed.size).toEqual({ rows: 32, cols: 110 })
  })

  test("BY2-01: unmeasuredInterruptedAttempts persists in provider_unmeasured_attempt across physical session deletion", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({
          kind: "assistant",
          metadata: { conversation: { surface: "right-sidebar", experience: "chat" } },
        })
        const now = Date.now()
        const userID = Identifier.ascending("message")
        const assistantID = Identifier.ascending("message")
        await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "build",
          model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
        })
        await Session.updateMessage({
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          author: "agent",
          parentID: userID,
          modelID: "deepseek-v4-flash",
          providerID: "deepseek",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 }, total: 0 },
          time: { created: now, completed: now + 50 },
        })
        const reqID = `llm_by2_01_${Identifier.ascending("part")}`
        recordProviderActivityEvent(assistantID, {
          type: "started",
          id: reqID,
          sessionID: session.id,
          provider: "deepseek",
          model: "deepseek-v4-flash",
          ts: now,
        })
        recordProviderActivityEvent(assistantID, {
          type: "terminal",
          id: reqID,
          sessionID: session.id,
          provider: "deepseek",
          model: "deepseek-v4-flash",
          ts: now + 40,
          outcome: "aborted",
          cls: "external_abort",
          error: { name: "AbortError", message: "Stopped mid-stream" },
        })

        const beforeDelete = await UsageStats.read({ period: "day", timeZone: "UTC" })
        const countBefore = beforeDelete.current.summary.unmeasuredInterruptedAttempts ?? 0
        expect(countBefore).toBeGreaterThanOrEqual(1)

        const deleted = await EngineService.deleteSession(session.id)
        expect(deleted.status).toBe("physically_deleted")

        const row = Database.use((db) =>
          db
            .select()
            .from(ProviderUnmeasuredAttemptTable)
            .where(eq(ProviderUnmeasuredAttemptTable.request_id, reqID))
            .get(),
        )
        expect(row).toBeDefined()
        expect(row?.project_id).toBe(Instance.project.id)
        expect(row?.outcome).toBe("aborted")

        const afterDelete = await UsageStats.read({ period: "day", timeZone: "UTC" })
        expect(afterDelete.current.summary.unmeasuredInterruptedAttempts).toBe(countBefore)
      },
    })
  })

  test("BY2-02: reasoning parts flush durable draft checkpoints via draftPublisher before reasoning-end", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const now = Date.now()
        const userID = Identifier.ascending("message")
        const assistant: Message.Assistant = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "agent",
          parentID: userID,
          modelID: "deepseek-v4-flash",
          providerID: "deepseek",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 }, total: 0 },
          time: { created: now },
        }
        await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "build",
          model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
        })
        await Session.updateMessage(assistant)

        const tools = createProcessorToolState({
          assistantMessage: assistant,
          sessionID: session.id,
          model: { providerID: "deepseek", id: "deepseek-v4-flash" } as never,
          abort: new AbortController().signal,
          owner: { kind: "chat", id: session.id },
        })
        const parts = createProcessorStreamParts({ assistantMessage: assistant }, tools)
        const reasoningPart: Message.ReasoningPart = {
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistant.id,
          type: "reasoning",
          text: "",
          time: { start: now },
        }
        await Session.updatePart(reasoningPart)
        reasoningPart.text = "Incremental durable reasoning prefix surviving sudden termination"
        parts.dirtyDrafts.add(reasoningPart)
        parts.draftPublisher.schedule(new AbortController().signal)
        await Bun.sleep(260)
        await parts.draftPublisher.join()

        const persisted = await MessageStore.parts(assistant.id)
        const storedReasoning = persisted.find((p) => p.id === reasoningPart.id)
        expect(storedReasoning?.type).toBe("reasoning")
        if (storedReasoning?.type === "reasoning") {
          expect(storedReasoning.text).toBe("Incremental durable reasoning prefix surviving sudden termination")
        }
      },
    })
  })

  test("BY2-03: projectMissionTurnArtifacts surfaces stopped child Task settlements after Mission closure without a wake turn", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const mission = await createMissionDraft({
          title: "Stopped task visibility",
          request: "Dispatch child task",
          productPillar: "code",
          resolveExpertSquadIDs: async () => ["base"],
        })
        const now = Date.now()
        const userID = Identifier.ascending("message")
        const dispatchAssistantID = Identifier.ascending("message")
        await Session.updateMessage({
          id: userID,
          sessionID: mission.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "mission",
          model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
        })
        const dispatchAssistant: Message.Assistant = {
          id: dispatchAssistantID,
          sessionID: mission.id,
          role: "assistant",
          author: "agent",
          parentID: userID,
          modelID: "deepseek-v4-flash",
          providerID: "deepseek",
          mode: "mission",
          agent: "mission",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 }, total: 20 },
          time: { created: now + 10 },
        }
        await Session.updateMessage(dispatchAssistant)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: dispatchAssistantID,
          type: "text",
          text: "Dispatched child task to update testing.md.",
          time: { start: now + 10, end: now + 20 },
        })
        await Session.updateMessage({ ...dispatchAssistant, time: { created: now + 10, completed: now + 20 } })
        const childTaskID = Identifier.ascending("task")
        const childSession = await Session.create({ kind: "root", title: "Update testing.md" })
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: childTaskID,
              project_id: Instance.project.id,
              session_id: childSession.id,
              title: "Update testing.md",
              request: "Write test notes",
              source: "mission",
              product_pillar: "code",
              priority: "normal",
              metadata: {
                actor: "mission",
                mission: { id: mission.missionID, session_id: mission.id },
              },
              time_created: now + 50,
              time_updated: now + 50,
            })
            .run()
        })
        const stopEvent = Database.immediateTransaction(() =>
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "task.stop.settled",
            aggregate: "task",
            aggregate_id: childTaskID,
            session_id: childSession.id,
            source: "test",
            emitted_at: now + 100,
            payload: { reason: "mission_closed" },
          }),
        )

        const projected = projectMissionTurnArtifacts({ sessionIDs: [mission.id] })
        expect(projected).toHaveLength(1)
        expect(projected[0]).toMatchObject({
          messageID: dispatchAssistantID,
          userMessageID: userID,
          scope: "mission",
          settlementEventID: stopEvent.id,
          task: {
            id: childTaskID,
            title: "Update testing.md",
            status: "stopped",
            reason: "mission_closed",
            catalogAvailable: true,
          },
        })
      },
    })
  })

  test("BY2-04: sessionDeletionRetainedWorktrees discloses project sandbox worktrees preserved after fork session deletion", async () => {
    await using tmp = await tmpdir({ git: true })
    const sandboxDir = path.join(tmp.path, "..", `sandbox-${Date.now()}`)
    await fs.mkdir(sandboxDir, { recursive: true })
    try {
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          Database.immediateTransaction((db) => {
            db.update(ProjectTable)
              .set({ sandboxes: [sandboxDir] })
              .where(eq(ProjectTable.id, Instance.project.id))
              .run()
          })
          const retained = Database.use((db) =>
            sessionDeletionRetainedWorktrees(db, Instance.project.id, [sandboxDir, tmp.path]),
          )
          expect(retained).toEqual([{ directory: sandboxDir, owner: "project_sandbox" }])
        },
      })
    } finally {
      await fs.rm(sandboxDir, { recursive: true, force: true })
    }
  })

  test("BY2-05: MissingModelConfigError stops rollout retry loop instead of scheduling infinite 5-minute retries", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({
          kind: "assistant",
          metadata: { conversation: { surface: "right-sidebar", experience: "chat" } },
        })
        const now = Date.now() - 60_000
        const userID = Identifier.ascending("message")
        const assistantID = Identifier.ascending("message")
        await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "build",
          model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: userID,
          type: "text",
          text: "Remember that Harbor dispatches require explicit batch codes.",
        })
        const rolloutAssistant: Message.Assistant = {
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          author: "agent",
          parentID: userID,
          modelID: "deepseek-v4-flash",
          providerID: "deepseek",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { input: 20, output: 15, reasoning: 0, cache: { read: 0, write: 0 }, total: 35 },
          finish: "stop",
          time: { created: now + 1000 },
        }
        await Session.updateMessage(rolloutAssistant)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistantID,
          type: "text",
          text: "Acknowledged.",
          time: { start: now + 1000, end: now + 2000 },
        })
        await Session.updateMessage({ ...rolloutAssistant, time: { created: now + 1000, completed: now + 2000 } })

        let scheduledDeadline: number | null | undefined = -1
        const extraction = await SessionRolloutMemory.extractEligibleForProject({
          projectID: Instance.project.id,
          sessionID: session.id,
          minIdleMs: 0,
          schedule: (deadline) => {
            scheduledDeadline = deadline
          },
        })
        expect(extraction.failed).toBe(1)
        expect(scheduledDeadline).toBeNull()

        const row = Database.use((db) =>
          db
            .select()
            .from(MemoryRolloutSummaryTable)
            .where(eq(MemoryRolloutSummaryTable.session_id, session.id))
            .get(),
        )
        expect(row?.extraction_status).toBe("failed")
        expect(row?.retry_after).toBeNull()
        expect(row?.last_error).toContain("MissingModelConfigError:")

        const nextEligible = findEligibleSessions(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            minIdleMs: 0,
            maxRolloutAgeDays: 14,
            maxClaimed: 4,
          },
          Date.now() + 3_600_000,
        )
        expect(nextEligible.batch).toHaveLength(0)
        expect(nextEligible.deadline).toBeNull()
      },
    })
  })

  test("BZ-05 backend: Work Ledger global search matches persisted visible conversation message text", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({
          kind: "assistant",
          title: "Runbook handover notes",
          metadata: { conversation: { surface: "right-sidebar", experience: "chat" } },
        })
        const now = Date.now()
        const userID = Identifier.ascending("message")
        const assistantID = Identifier.ascending("message")
        await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "build",
          model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: userID,
          type: "text",
          text: "Prepare handover instructions.",
        })
        const searchAssistant: Message.Assistant = {
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          author: "agent",
          parentID: userID,
          modelID: "deepseek-v4-flash",
          providerID: "deepseek",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 }, total: 20 },
          finish: "stop",
          time: { created: now + 50 },
        }
        await Session.updateMessage(searchAssistant)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistantID,
          type: "text",
          text: "Prepared bilingual operator checklist for harbor turnover.",
          time: { start: now + 50, end: now + 100 },
        })
        await Session.updateMessage({ ...searchAssistant, time: { created: now + 50, completed: now + 100 } })

        const hits = topRowCandidates({ directory: tmp.path, search: "bilingual", limit: 20 })
        expect(hits.some((row) => row.kind === "chat" && row.id === session.id)).toBe(true)
      },
    })
  })
})
