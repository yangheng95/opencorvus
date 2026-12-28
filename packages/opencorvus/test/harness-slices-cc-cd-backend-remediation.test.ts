import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "../src/project/instance"
import { Project } from "../src/project/project"
import { Database, eq } from "../src/storage/db"
import { Server } from "../src/server/server"
import { Session } from "../src/session"
import { deletionCandidates } from "../src/cli/cmd/session"
import { SessionArchiveDeleteQuery, ArchiveDeleteQuery } from "../src/server/query-schema"
import { Ripgrep } from "../src/file/ripgrep"
import { planReplace } from "../src/file/replace-plan"
import { resolveMissionLaunchExpertSquadIDs } from "../src/mission/expert-squad-authority"
import { readMissionDurableActivity } from "../src/engine/durable-activity"
import { createContinuousGoal, updateContinuousGoal } from "../src/continuous-goal/store"
import { ProtocolStore } from "../src/protocol/store"
import { Message } from "../src/session/message"
import { MessageStore } from "../src/session/message-store"
import { recordProviderActivityEvent } from "../src/session/provider-activity-facts"
import { UsageLedger, UsageStats } from "../src/usage"
import { ProviderUnmeasuredAttemptTable, ProviderUsageEventTable } from "../src/usage/usage.sql"
import { Identifier } from "../src/id/id"
import { EngineService } from "../src/task-api"
import { listWorkLedger, readWorkLedgerSelection } from "../src/work-ledger/projection"
import { SessionPromptState } from "../src/session/prompt/state"
import { ProjectTable } from "../src/project/project.sql"
import { SessionTable } from "../src/session/session.sql"
import { completeInterruptedAssistant } from "../src/session/assistant-commits"
import { settleInboxOnLoopExit } from "../src/session/conversation-turn-adapter"
import { SessionInbox } from "../src/session/inbox"
import { SessionEventLog } from "../src/session/event-log"
import { Bus } from "../src/bus"
import { timelineOrderKey } from "../src/timeline/order"

describe("Harness Slices CC & CC-2 backend positive contracts", () => {
  test("CC-01: deletionCandidates respects explicit directory boundary across project worktrees", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const rootSession = await Session.create({ kind: "assistant", title: "RootAlphaTarget" })
        const provisioned = await Session.provisionWorktree({
          requestID: "cc01-wt-scope",
          title: "WorktreeAlphaTarget",
        })

        const rootOnly = deletionCandidates(Session.listGlobal, Instance.project.id, tmp.path)
        expect(rootOnly.map((s) => s.id)).toContain(rootSession.id)
        expect(rootOnly.every((s) => Project.samePath(s.directory, tmp.path))).toBe(true)

        const worktreeOnly = deletionCandidates(Session.listGlobal, Instance.project.id, provisioned.directory)
        expect(worktreeOnly.map((s) => s.id)).toContain(provisioned.id)
        expect(worktreeOnly.every((s) => Project.samePath(s.directory, provisioned.directory))).toBe(true)
      },
    })
  })

  test("CC-02: ArchiveDeleteQuery and SessionArchiveDeleteQuery reject unrecognized keys with 400", async () => {
    expect(SessionArchiveDeleteQuery.safeParse({ expectedArchivedAt: "1700000000000" }).success).toBe(true)
    const bad = SessionArchiveDeleteQuery.safeParse({ expectedArchiveAt: "1700000000000" })
    expect(bad.success).toBe(false)
    expect(ArchiveDeleteQuery.safeParse({ expectedArchiveAt: "1700000000000" }).success).toBe(false)

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const app = Server.App()
        const createRes = await app.request(
          `http://localhost/coding/chat/session?directory=${encodeURIComponent(tmp.path)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ requestID: "cc02-guard" }),
          },
        )
        expect(createRes.status).toBe(201)
        const created = await createRes.json()
        const sid = created.session.id as string

        const badDelete = await app.request(
          `http://localhost/coding/chat/session/${encodeURIComponent(sid)}?directory=${encodeURIComponent(tmp.path)}&expectedArchiveAt=1700000000000`,
          { method: "DELETE" },
        )
        expect(badDelete.status).toBe(400)
        // Session remains intact and readable after rejected misspelled query.
        const stillLive = await Session.get(sid)
        expect(stillLive.id).toBe(sid)
      },
    })
  })

  test("CC-03: panel memory routes use persisted-project authority and never resurrect a removed project", async () => {
    await using tmp = await tmpdir({ git: true })
    let projectID = ""
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        projectID = Instance.project.id
      },
    })
    const app = Server.App()
    const removeRes = await app.request(
      `http://localhost/project/current?directory=${encodeURIComponent(tmp.path)}`,
      {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ surface: "api", reason: "cc03 test removal" }),
      },
    )
    expect(removeRes.status).toBe(200)

    const searchRes = await app.request(
      `http://localhost/panel/knowledge/memory/search?directory=${encodeURIComponent(tmp.path)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "orchard", limit: 0 }),
      },
    )
    expect([400, 404]).toContain(searchRes.status)

    const getRes = await app.request(
      `http://localhost/panel/knowledge/memory/mem_missing_cc03?directory=${encodeURIComponent(tmp.path)}`,
    )
    expect(getRes.status).toBe(404)

    const projectRow = Database.use((db) =>
      db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, projectID)).get(),
    )
    expect(projectRow).toBeUndefined()
  })

  test("CC-04: Session.fork enforces Session.TitleSchema and rejects blank explicit titles", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const parent = await Session.create({ kind: "assistant", title: "CC04 parent" })
        let blankError: unknown
        try {
          await Session.fork({ sessionID: parent.id, title: "   " })
        } catch (error) {
          blankError = error
        }
        expect(blankError).toBeDefined()

        const validFork = await Session.fork({ sessionID: parent.id, title: "  Valid Fork Title  " })
        expect(validFork.title).toBe("Valid Fork Title")
      },
    })
  })

  test("CC-05: POST /session/provision replays same input with 200 and rejects changed title with 409", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const app = Server.App()
        const url = `http://localhost/session/provision?directory=${encodeURIComponent(tmp.path)}`
        const first = await app.request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestID: "cc05-prov", title: "Original Title" }),
        })
        expect(first.status).toBe(200)
        const firstBody = await first.json()

        const replaySame = await app.request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestID: "cc05-prov", title: "Original Title" }),
        })
        expect(replaySame.status).toBe(200)
        expect((await replaySame.json()).id).toBe(firstBody.id)

        const replayDifferent = await app.request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestID: "cc05-prov", title: "Different Title" }),
        })
        expect(replayDifferent.status).toBe(409)
        const errBody = await replayDifferent.json()
        expect(errBody.name).toBe("SessionProvisionReplayConflictError")
      },
    })
  })

  test("CC-06: Ripgrep searchHost and planReplace enforce glob filters on explicit file paths", async () => {
    await using tmp = await tmpdir({ git: true })
    await fs.writeFile(path.join(tmp.path, "note.txt"), "Updated text 0\n", "utf8")
    await fs.writeFile(path.join(tmp.path, "main.ts"), "export const v = 'Updated'\n", "utf8")

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const mismatched = await Ripgrep.searchHost({
          cwd: tmp.path,
          pattern: "Updated",
          path: "note.txt",
          glob: ["*.ts"],
        })
        expect(mismatched).toHaveLength(0)

        const matched = await Ripgrep.searchHost({
          cwd: tmp.path,
          pattern: "Updated",
          path: "note.txt",
          glob: ["*.txt"],
        })
        expect(matched).toHaveLength(1)

        let conflict: unknown
        try {
          await planReplace(
            {
              scope: "matches",
              pattern: "Updated",
              replacement: "Replaced",
              regex: false,
              caseSensitive: true,
              preserveCase: false,
              path: "note.txt",
              targets: [
                {
                  path: "note.txt",
                  matches: [{ lineNumber: 1, startByte: 0, endByte: 7, text: "Updated" }],
                  excludedLines: [],
                },
              ],
            },
            tmp.path,
            ["*.ts"],
          )
        } catch (error) {
          conflict = error
        }
        expect(conflict).toBeDefined()
        expect((conflict as { name?: string }).name).toBe("FileWriteConflictError")
      },
    })
  })

  test("CC-07: automation list and delete routes reject unknown query keys with 400", async () => {
    const app = Server.App()
    const badList = await app.request("http://localhost/global/automations?limit=1&extra=x")
    expect(badList.status).toBe(400)

    const goodList = await app.request("http://localhost/global/automations")
    expect(goodList.status).toBe(200)

    const badDelete = await app.request(
      "http://localhost/global/automations/atm_nonexistent?expectedRevisionId=rev1&requestId=typo",
      { method: "DELETE" },
    )
    expect(badDelete.status).toBe(400)
  })

  test("CC2-01: SessionPromptState cancellation settlement subscription wakes listeners on receipt clear", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CC2-01 cancel settle" })
        const owner = SessionPromptState.start(session.id, tmp.path)
        expect(owner).toBeDefined()
        let settledWakes = 0
        const stop = SessionPromptState.subscribeCancellationSettled(session.id, () => {
          settledWakes += 1
        })
        try {
          const receipt = SessionPromptState.cancel(session.id, tmp.path, {
            origin: {
              actor: "user",
              source: "session.abort",
              surface: "api",
              requestID: "cc201-req",
              reason: "operator abort",
            },
            settlementRequired: true,
          })
          expect(receipt).toBeDefined()
          expect(SessionPromptState.hasPendingCancellationSettlement(session.id)).toBe(true)
          await SessionPromptState.finish(session.id, owner!, tmp.path)
          await receipt!.finished
          // Still pending until explicit terminal status publication clears the receipt.
          expect(SessionPromptState.hasPendingCancellationSettlement(session.id)).toBe(true)
          SessionPromptState.clearCancellationReceipt(session.id, owner!)
          expect(SessionPromptState.hasPendingCancellationSettlement(session.id)).toBe(false)
          expect(settledWakes).toBe(1)
        } finally {
          stop()
        }
      },
    })
  })

  test("CC2-03: crash recovery labels paid stopped step as post_provider_finalization phase", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CC2-03 recovery phase" })
        const now = Date.now()
        const userMsg: Message.User = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          time: { created: now },
          agent: "build",
          model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
          author: "user",
        }
        await Session.updateMessage(userMsg)
        const assistantID = Identifier.ascending("message")
        const assistantMsg: Message.Assistant = {
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          time: { created: now + 5 },
          parentID: userMsg.id,
          modelID: "deepseek-v4-flash",
          providerID: "deepseek",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0.001,
          tokens: { total: 100, input: 80, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
          author: "agent",
        }
        await Session.updateMessage(assistantMsg)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistantID,
          type: "step-finish",
          reason: "stop",
          cost: 0.001,
          tokens: { total: 100, input: 80, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        const actID = Identifier.ascending("activity")
        recordProviderActivityEvent(assistantID, {
          type: "started",
          id: actID,
          sessionID: session.id,
          ts: now + 10,
          attempt: 1,
        })
        recordProviderActivityEvent(assistantID, {
          type: "terminal",
          id: actID,
          ts: now + 20,
          outcome: "done",
        })

        const interruption = new Error("Process exited before finalization completed")
        interruption.name = "ProcessExecutionInterruptedError"
        const settled = completeInterruptedAssistant(
          { sessionID: session.id, messageID: assistantID },
          { completedAt: now + 50, interruption },
        )
        expect(settled.status).toBe("completed")
        expect(settled.info.error?.name).toBe("ProcessExecutionInterruptedError")
        expect((settled.info.error?.data as { phase?: string }).phase).toBe("post_provider_finalization")
      },
    })
  })

  test("CC2-02: settleInboxOnLoopExit publishes standby capabilities even when queue is empty", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CC2-02 empty drain" })
        const published: Array<{ steer: boolean; resume: boolean; revision: number }> = []
        const unsub = Bus.subscribe(SessionInbox.Event.Updated, (event) => {
          if (event.properties.sessionID !== session.id) return
          published.push({
            steer: event.properties.view.capabilities.steer,
            resume: event.properties.view.capabilities.resume,
            revision: event.properties.view.revision,
          })
        })
        try {
          const owner = SessionPromptState.start(session.id, tmp.path)!
          const inputMsg: Message.User = {
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            time: { created: Date.now() },
            agent: "build",
            model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
            author: "user",
          }
          await Session.updateMessage(inputMsg)
          const { SessionStatus } = await import("../src/session/status")
          SessionStatus.beginExecutionOccurrence(session.id, inputMsg.id, owner)
          SessionInbox.publishCurrentView(session.id)
          expect(published.at(-1)?.steer).toBe(true)
          await SessionPromptState.enterStandby(session.id, owner, { idle: true })
          await SessionPromptState.finish(session.id, owner, tmp.path)
          await settleInboxOnLoopExit({ session, directory: tmp.path })
          const last = published.at(-1)
          expect(last).toBeDefined()
          expect(last?.steer).toBe(false)
          expect(last?.resume).toBe(true)
        } finally {
          unsub()
        }
      },
    })
  })

  test("CC2-04: reconnecting to GET /session/:id/events downgrades unresolved historical error to tier 3 and omits superseded error", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CC2-04 reconnect error" })
        const t0 = Date.now()
        const orderKey = timelineOrderKey({ domain: "session", time: session.time.created, id: session.id })
        await ProtocolStore.appendEvent({
          kind: "event",
          source: "session.compaction",
          aggregate: "session",
          aggregate_id: session.id,
          type: "session.error",
          order_key: orderKey,
          payload: {
            error: { name: "UnknownError", data: { message: "not_smaller" } },
          },
          emitted_at: t0,
        })

        const readInitialFrames = async () => {
          const controller = new AbortController()
          const app = Server.App()
          const res = await app.request(
            `http://localhost/session/${encodeURIComponent(session.id)}/events?directory=${encodeURIComponent(tmp.path)}`,
            { headers: { accept: "text/event-stream" }, signal: controller.signal },
          )
          expect(res.status).toBe(200)
          const reader = res.body!.getReader()
          const decoder = new TextDecoder()
          let raw = ""
          const deadline = Date.now() + 2000
          while (Date.now() < deadline) {
            const chunk = await Promise.race([
              reader.read(),
              new Promise<{ done: true; value: undefined }>((resolve) =>
                setTimeout(() => resolve({ done: true, value: undefined }), 400),
              ),
            ])
            if (chunk.done || !chunk.value) break
            raw += decoder.decode(chunk.value, { stream: true })
            if (raw.includes("session.error")) break
          }
          controller.abort()
          reader.cancel().catch(() => {})
          return raw
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => JSON.parse(line.slice(5).trim()) as { type: string; notify?: { tier: number } })
        }

        // Unsuperseded error replays with downgraded tier 3 (passive historical delivery).
        const framesBefore = await readInitialFrames()
        const errBefore = framesBefore.find((f) => f.type === "session.error")
        expect(errBefore).toBeDefined()
        expect(errBefore?.notify?.tier).toBe(3)

        // Commit a later successful session_control event superseding the older error.
        SessionEventLog.append({
          sessionID: session.id,
          kind: "session_control",
          refID: "sctl_cc204_ok",
          payload: { control_kind: "compaction", status: "succeeded" },
          timeCreated: t0 + 1000,
        })
        const framesAfter = await readInitialFrames()
        const initialTypes = framesAfter.map((f) => f.type)
        expect(initialTypes[0]).toBe("session.connected")
        expect(initialTypes).toEqual(initialTypes.filter((type) => type !== "session.error"))
      },
    })
  })

  test("CC2-05: orphaned surviving side-chat surfaces in Work Ledger after source session is deleted", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const app = Server.App()
        const createRes = await app.request(
          `http://localhost/coding/chat/session?directory=${encodeURIComponent(tmp.path)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ requestID: "cc205-parent" }),
          },
        )
        expect(createRes.status).toBe(201)
        const parentID = (await createRes.json()).session.id as string

        const side = await Session.fork({ sessionID: parentID, purpose: "side-chat" })
        // Delete parent session (tombstone because side-chat references it or direct deletion).
        await EngineService.deleteSession(parentID, {
          projectID: Instance.project.id,
          cancellationOrigin: {
            actor: "user",
            source: "session.delete",
            surface: "api",
            requestID: "cc205-del-parent",
            reason: "delete source chat",
          },
        })

        const ledger = await listWorkLedger({ directory: tmp.path, limit: 50 })
        const orphanedRow = ledger.rows.find((row) => row.kind === "chat" && row.id === side.id)
        expect(orphanedRow).toBeDefined()
        if (orphanedRow?.kind === "chat") {
          expect(orphanedRow.sideChat).toEqual({ sourceSessionID: parentID, sourceAvailable: false })
        }

        const selection = await readWorkLedgerSelection({ kind: "session", id: side.id, directory: tmp.path })
        expect(selection.kind).toBe("chat")
        expect(selection.id).toBe(side.id)
      },
    })
  })

  test("CC2-06: readMissionDurableActivity advances on ContinuousGoal completion and late linked usage", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { ensureMissionSession } = await import("../src/mission/session")
        const { openMissionThroughRealWake } = await import("./fixture/mission-opened")
        const resolvedSquads = await resolveMissionLaunchExpertSquadIDs({ productPillar: "code" })
        const ensured = await ensureMissionSession({
          missionID: "cc206-open-mission",
          defaultCwd: tmp.path,
          productPillar: "code",
          heldExpertSquadIDs: resolvedSquads,
        })
        const mission = { missionID: "cc206-open-mission", sessionID: ensured.id }
        await openMissionThroughRealWake({
          missionID: mission.missionID,
          sessionID: mission.sessionID,
          source: "mission.dispatch",
          requestID: "cc206-open",
        })
        const before = readMissionDurableActivity({
          projectID: Instance.project.id,
          missionID: mission.missionID,
          sessionID: mission.sessionID,
        })

        const goal = createContinuousGoal(
          { kind: "mission", id: mission.sessionID },
          { requestID: "cc206-g1", objective: "Inspect all modules", turnBudget: 1 },
          "user",
        )
        const afterGoalCreate = readMissionDurableActivity({
          projectID: Instance.project.id,
          missionID: mission.missionID,
          sessionID: mission.sessionID,
        })
        expect(afterGoalCreate.activity_sha256).not.toBe(before.activity_sha256)
        expect(afterGoalCreate.time_updated).toBeGreaterThanOrEqual(goal.createdAt)

        const usageID = UsageLedger.record({
          occurredAt: Date.now() + 100,
          providerID: "deepseek",
          modelID: "deepseek-v4-flash",
          purpose: "project_memory",
          tokens: { total: 500, input: 400, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
          costUSD: 0.0001,
          billing: { status: "priced" },
          sessionID: mission.sessionID,
        })
        await ProtocolStore.appendEvent({
          kind: "event",
          source: "continuous_goal",
          aggregate: "stream",
          aggregate_id: goal.id,
          type: "continuous_goal.usage",
          payload: { usage_id: usageID },
          emitted_at: Date.now() + 200,
        })
        const afterLateUsage = readMissionDurableActivity({
          projectID: Instance.project.id,
          missionID: mission.missionID,
          sessionID: mission.sessionID,
        })
        expect(afterLateUsage.activity_sha256).not.toBe(afterGoalCreate.activity_sha256)

        const completed = updateContinuousGoal(
          { kind: "mission", id: mission.sessionID },
          {
            requestID: "cc206-g1-done",
            goalID: goal.id,
            expectedRevision: goal.revision,
            status: "complete",
            reason: "operator verified",
          },
          "user",
        )
        const afterComplete = readMissionDurableActivity({
          projectID: Instance.project.id,
          missionID: mission.missionID,
          sessionID: mission.sessionID,
        })
        expect(afterComplete.activity_sha256).not.toBe(afterLateUsage.activity_sha256)
        expect(afterComplete.time_updated).toBeGreaterThanOrEqual(completed.updatedAt)
      },
    })
  })

  test("CC2-07: OCV2 v35 records providerActivityID/stepOrdinal on usage and per-model unmeasured attempts", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CC2-07 attribution" })
        const now = Date.now()
        const userMsg: Message.User = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          time: { created: now },
          agent: "build",
          model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
          author: "user",
        }
        await Session.updateMessage(userMsg)
        const assistantID = Identifier.ascending("message")
        await Session.updateMessage({
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          time: { created: now + 1 },
          parentID: userMsg.id,
          modelID: "deepseek-v4-flash",
          providerID: "deepseek",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          author: "agent",
        })

        const measuredAct = Identifier.ascending("activity")
        const usageID = UsageLedger.record({
          occurredAt: now + 5,
          providerID: "deepseek",
          modelID: "deepseek-v4-flash",
          purpose: "session",
          tokens: { total: 240, input: 200, output: 40, reasoning: 0, cache: { read: 0, write: 0 } },
          costUSD: 0.0002,
          billing: { status: "priced" },
          sessionID: session.id,
          agentID: "build",
          providerActivityID: measuredAct,
          stepOrdinal: 0,
        })
        const usageRow = Database.use((db) =>
          db.select().from(ProviderUsageEventTable).where(eq(ProviderUsageEventTable.id, usageID)).get(),
        )
        expect(usageRow?.provider_activity_id).toBe(measuredAct)
        expect(usageRow?.step_ordinal).toBe(0)

        const abortedAct = Identifier.ascending("activity")
        recordProviderActivityEvent(assistantID, {
          type: "started",
          id: abortedAct,
          sessionID: session.id,
          ts: now + 10,
          attempt: 1,
        })
        recordProviderActivityEvent(assistantID, {
          type: "terminal",
          id: abortedAct,
          ts: now + 20,
          outcome: "aborted",
          cls: "external_abort",
          error: { name: "MessageAbortedError", message: "aborted" },
        })
        const unmeasuredRow = Database.use((db) =>
          db
            .select()
            .from(ProviderUnmeasuredAttemptTable)
            .where(eq(ProviderUnmeasuredAttemptTable.request_id, abortedAct))
            .get(),
        )
        expect(unmeasuredRow?.provider_id).toBe("deepseek")
        expect(unmeasuredRow?.model_id).toBe("deepseek-v4-flash")
        expect(unmeasuredRow?.agent_id).toBe("build")

        const stats = await UsageStats.read({ period: "day", timeZone: "UTC" })
        const modelRow = stats.models.find(
          (row) => row.providerID === "deepseek" && row.modelID === "deepseek-v4-flash",
        )
        expect(modelRow?.summary.unmeasuredInterruptedAttempts).toBeGreaterThanOrEqual(1)
        const providerRow = stats.providers.find((row) => row.providerID === "deepseek")
        expect(providerRow?.summary.unmeasuredInterruptedAttempts).toBeGreaterThanOrEqual(1)
      },
    })
  })
})
