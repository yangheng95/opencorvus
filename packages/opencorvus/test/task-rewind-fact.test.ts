import { afterEach, describe, expect, test } from "bun:test"
import { ProtocolStore } from "@/protocol/store"
import { timelineMessageOrderKey, timelineOrderKey } from "@/timeline/order"
import { conforms, documentFor, request as requestJSON } from "./fixture/openapi"
import { EngineTaskTable } from "@/engine/engine.sql"
import { clearRewindCursor, rewindTask, taskRewindCursor } from "@/engine/rewind"
import { Event } from "@/engine/model"
import { requireTask } from "@/engine/store"
import { Server } from "@/server/server"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Session } from "@/session"
import type { Message } from "@/session/message"
import { Database, asc, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Task rewind fact projection", () => {
  test.each(["orchestrator", "assistant"] as const)("a reopened Task pages from the rewind anchor before a full %s tail", async kind => {
    await using project = await memoryProject("rewind-history-cut")
    const { taskID, sessionID, later, ids } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Rewind history" })
        const { id: sessionID } = await Session.create({
          kind: "orchestrator", parentID: requireTask(taskID).session_id!, title: "Agent: orchestrator",
        })
        const later = kind === "orchestrator" ? sessionID : (await Session.create({
          kind, parentID: sessionID, title: "Delegated history",
        })).id
        const ids: string[] = []
        for (let i = 0; i < 88; i++) {
          const id = Identifier.ascending("message")
          const owner = i < 5 ? sessionID : later
          await Session.persistMessage({
            info: {
              id, sessionID: owner, role: "user", author: "user", agent: owner === sessionID ? "orchestrator" : "chat",
              time: { created: Date.now() }, model: { providerID: "test", modelID: "test" },
            },
            parts: [{ id: Identifier.ascending("part"), sessionID: owner, messageID: id, type: "text", text: `Step ${i}` }],
          })
          ids.push(id)
        }
        return { taskID, sessionID, later, ids }
      },
    })
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    const request = async (route: string, body?: object) => {
      const response = await Server.App().request(`/task/${taskID}/${route}`, {
        method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
      })
      const result = await response.json()
      if (response.status !== 200) throw new Error(`${route}: ${response.status} ${JSON.stringify(result)}`)
      return result
    }
    if (kind === "assistant") {
      const mixed = await request("conversation?tail_limit=80")
      expect(messageIDs(mixed)).toEqual([...ids.slice(0, 5), ...ids.slice(8)])
      expect(mixed.history).toMatchObject({ oldestMessageID: ids[8], hasMore: true })
      const previous = new URLSearchParams({
        before: String(mixed.history.oldestTimestamp), before_order_key: mixed.history.oldestOrderKey, limit: "10",
      })
      expect(messageIDs(await request(`conversation/history?${previous}`))).toEqual(ids.slice(0, 8))
    }
    const child = `conversation/session/${later}`
    const resume = (page: { liveEpoch: number; lastLiveSequence: number }) =>
      request(`${child}?after_live_epoch=${page.liveEpoch}&after_live_sequence=${page.lastLiveSequence}`)
    const full = await request(child)
    const all = kind === "assistant" ? ids.slice(5) : ids
    expect(messageIDs(full)).toEqual(all)
    const rewind = await request("rewind", { anchor: { kind: "message", sessionID, messageID: ids[4] } })
    expect(rewind).toMatchObject({ taskID, anchorKind: "message", rewindCount: 1 })
    const cut = await resume(full)
    expect(cut).toMatchObject({ transcriptMode: "snapshot", liveEpoch: 0, lastLiveSequence: 0 })
    const atAnchor = kind === "assistant" ? [] : ids.slice(0, 5)
    expect(messageIDs(cut)).toEqual(atAnchor)
    expect(cut.history).toMatchObject({ hasMore: false, oldestMessageID: atAnchor[0] ?? null })
    expect(messageIDs(await resume(cut))).toEqual(atAnchor)
    await Database.awaitEffectIdle(10_000)
    await Instance.disposeAll()
    Server.resetProjectRoutesAppForTest()
    Database.close()
    const tail = await request("conversation?tail_limit=2")
    function messageIDs(page: { transcript: { info: { id: string } }[] }) {
      return page.transcript.map(row => row.info.id)
    }
    const visible = tail.agentView.messages.map((row: { messageID: string }) => row.messageID)
    expect({ transcript: messageIDs(tail), lastSeenByAgent: visible.at(-1), history: tail.history }).toMatchObject({
      transcript: ids.slice(3, 5),
      lastSeenByAgent: ids[4],
      history: { hasMore: true, oldestMessageID: ids[3] },
    })
    expect(tail.transcript.at(-1).info.time.created).toBe(rewind.cursorTime)
    const before = new URLSearchParams({
      before: String(tail.history.oldestTimestamp), before_order_key: tail.history.oldestOrderKey, limit: "3",
    })
    before.set("before_id", ids[3]!)
    const page = await request(`conversation/history?${before}`)
    expect(messageIDs(page)).toEqual(ids.slice(0, 3))
    expect(page.history).toMatchObject({ hasMore: false, oldestMessageID: ids[0] })
    if (kind === "assistant") {
      const document = await documentFor(project.path)
      for (const [field, value] of [
        ["before", String(tail.history.oldestTimestamp - 1)],
        ["before_id", ids[0]!],
        ["before_order_key", "invalid"],
      ] as const) {
        const params = new URLSearchParams(before)
        params.set(field, value)
        const error = await requestJSON(project.path, "GET", `/task/${taskID}/conversation/history?${params}`)
        expect(error.status).toBe(400)
        expect(error.body).toMatchObject({ success: false, error: [{ path: [field] }] })
        conforms(document, "task.conversation.history", error)
      }
    }
    expect(await request("rewind/clear", {})).toBe(true)
    const reopened = await resume(cut)
    expect(reopened.transcriptMode).toBe("snapshot")
    expect(messageIDs(reopened)).toEqual(all)
    expect(await resume(reopened)).toMatchObject({ transcriptMode: "delta", transcript: [] })
    const restored = await request("conversation?tail_limit=2")
    const expected = kind === "assistant" ? [...ids.slice(3, 5), ...ids.slice(-2)] : ids.slice(-2)
    expect(messageIDs(restored)).toEqual(expected)
  }, 120_000)

  test("Task history places late completions by input and errors by Session creation across a rewind", async () => {
    await using project = await memoryProject("task-history-event-window")
    const { taskID, sessionID, before, lifecycle, error } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Execution window" })
        const owner = await Session.create({
          kind: "orchestrator", parentID: requireTask(taskID).session_id!, title: "Agent: orchestrator",
        })
        const child = await Session.create({ kind: "assistant", parentID: owner.id, title: "Later member" })
        const time = owner.time.created
        const inputs: Message.VisibleInfo[] = []
        // Session writes advance monotonically. A real timestamp tie spans two Sessions.
        for (const [session, offset] of [
          [owner, 0], [owner, 1], [owner, 2], [owner, 3], [owner, 4], [child, 1], [child, 5],
        ] as const) {
          inputs.push(await Session.updateMessage({
            id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user",
            time: { created: time + offset }, agent: session === owner ? "orchestrator" : "chat",
            model: { providerID: "test", modelID: "test" },
          }))
        }
        const error = await ProtocolStore.appendEvent({
          kind: "event", type: "session.error", aggregate: "task", aggregate_id: taskID, session_id: owner.id,
          source: "session.bridge", emitted_at: time + 1,
          order_key: timelineOrderKey({ domain: "session", time, id: owner.id }),
          payload: { summary: "Execution interrupted" },
        })
        expect([inputs[1]!.time.created, inputs[5]!.time.created]).toEqual([time + 1, time + 1])
        const lifecycle: string[] = []
        for (const input of inputs) {
          const event = await ProtocolStore.appendEvent({
            kind: "event", type: "agent.execution.lifecycle", aggregate: "task", aggregate_id: taskID,
            source: "session.bridge", session_id: input.sessionID, emitted_at: time + 10,
            order_key: timelineOrderKey({ domain: "session", time: input.time.created, id: input.id }),
            payload: { inputMessageID: input.id, status: { type: "terminal", reason: "completed" } },
          })
          lifecycle.push(event.id)
        }
        return { taskID, sessionID: owner.id, before: inputs[2]!, lifecycle, error }
      },
    })
    await Database.awaitEffectIdle(10_000)
    await Instance.disposeAll()
    Database.close()
    const params = new URLSearchParams({
      before: String(before.time.created), before_order_key: timelineMessageOrderKey({ info: before }), limit: "3",
    })
    const read = async (suffix: string) => {
      const response = await requestJSON(project.path, "GET", `/task/${taskID}/conversation/${suffix}`)
      expect(response.status).toBe(200)
      return response.body.events.map((event: { event_id: string }) => event.event_id)
    }
    const history = `history?${params}`
    const session = `session/${sessionID}`
    expect(await read(history)).toEqual([error.id, lifecycle[0], lifecycle[1], lifecycle[5]])
    // Both lifecycle keys follow every message at their millisecond.
    params.set("limit", "1")
    expect(await read(`history?${params}`)).toEqual([lifecycle[1], lifecycle[5]])
    expect(await read(session)).toEqual([error.id, ...lifecycle.slice(0, 5)])
    const rewind = await requestJSON(project.path, "POST", `/task/${taskID}/rewind`, {
      anchor: { kind: "message", sessionID, messageID: before.id },
    })
    expect(rewind.status).toBe(200)
    expect(await read(history)).toEqual([error.id])
    expect(await read(session)).toEqual([error.id])
  }, 120_000)

  test("projects rewind and clear from the append-only protocol facts", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const session = await Session.create({ kind: "root", title: "Rewind fact" })
        const now = Date.now()
        Database.transaction((db) => {
          db.insert(EngineTaskTable).values({
            id: taskID,
            project_id: Instance.project.id,
            session_id: session.id,
            source: "test",
            product_pillar: "code",
            title: "Rewind fact",
            request: "Project one cursor",
            time_created: now,
          }).run()
        })

        expect(await rewindTask({ taskID, anchor: { kind: "cursorTime", cursorTime: now + 10 } })).toMatchObject({
          taskID,
          cursorTime: now + 10,
          rewindCount: 1,
        })
        expect(taskRewindCursor(taskID)).toBe(now + 10)
        await clearRewindCursor(taskID)

        const facts = Database.use((db) => db.select({ payload: ProtocolEventTable.payload })
          .from(ProtocolEventTable)
          .where(eq(ProtocolEventTable.type, Event.TaskRewound.type))
          .orderBy(asc(ProtocolEventTable.seq)).all())
        expect({ cursor: taskRewindCursor(taskID), facts: facts.map((row) => row.payload) }).toEqual({
          cursor: null,
          facts: [
            { cursorTime: now + 10, anchorKind: "cursorTime" },
            { cursorTime: 0, anchorKind: "cursorTime", reason: "cursor cleared" },
          ],
        })
      },
    })
  })
})
