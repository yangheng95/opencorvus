import { afterEach, describe, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { SessionControlEventTable } from "@/session/session.sql"
import { SessionCompaction } from "@/session/compaction"
import { Database } from "@/storage/db"
import { SessionEventLog } from "@/session/event-log"
import { SessionLoop } from "@/session/loop"
import { timelineMessageOrderKey } from "@/timeline/order"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Append-only SessionEventLog and event-driven standby wake", () => {
  test("compaction replay returns its winner and publishes each committed transition once", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Replay control" })
        const source = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "coding",
          model: { providerID: "test-provider", modelID: "test-model" }, time: { created: Date.now() },
        })
        if (source.role !== "user") throw new Error("Expected the stored user message")
        await Database.awaitEffectIdle(10_000)
        const id = Identifier.ascending("session_control")
        const create = () => SessionCompaction.create({ id, sessionID, source, auto: true })
        const wakeSequences: number[] = []
        const start = SessionEventLog.latestSeq(sessionID)
        const unsubscribe = SessionEventLog.subscribeWake(sessionID, () => {
          wakeSequences.push(SessionEventLog.latestSeq(sessionID))
        })
        try {
          const [first, second, third] = await Promise.all([create(), create(), create()])
          expect(first).toMatchObject({ id, sessionID, status: "pending" })
          expect([second, third]).toEqual([first, first])
          const request = { id, sessionID, kind: first.kind, payload: first.payload }
          const conflict = `Session control identity ${id} belongs to different persisted semantics`
          expect(() => SessionControl.create({ ...request, status: "consumed" })).toThrow(conflict)
          const winner = SessionControl.fail({ id, sessionID, error: "interrupted" })
          expect(await create()).toEqual(winner)
          const terminal = { ...request, status: "failed" as const }
          expect(SessionControl.create({ ...terminal, payload: { ...request.payload, error: "interrupted" } })).toEqual(winner)
          expect(() => SessionControl.create({ ...terminal, payload: { ...request.payload, error: "different" } }))
            .toThrow(conflict)
          expect(() => SessionControl.create({ ...request, status: "consumed" })).toThrow(conflict)
          await Database.awaitEffectIdle(10_000)
          expect(SessionControl.list(sessionID)).toEqual([winner])
          expect(SessionEventLog.list(sessionID, { afterSeq: start }).map((event) => [event.ref_id, event.payload.action]))
            .toEqual([[id, "created"], [id, "failed"]])
          expect(wakeSequences).toEqual([start + 1, start + 2])
        } finally {
          unsubscribe()
        }
      },
    })
  }, 30_000)

  test("an already consumed wake replays its original receipt and a different owner conflicts", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Consumed wake" })
        const peer = await Session.create({ kind: "assistant", title: "Separate session" })
        const id = Identifier.ascending("session_control")
        const request = {
          id, sessionID, kind: "wake_reason" as const, status: "consumed" as const, owner: "test-owner",
          payload: { messageID: Identifier.ascending("message") },
        }
        const receipt = SessionControl.create(request)
        expect(receipt).toMatchObject({ sessionID, status: "consumed", time: { consumed: expect.any(Number) } })
        expect(SessionControl.create(request)).toEqual(receipt)
        expect(() => SessionControl.create({ ...request, sessionID: peer.id }))
          .toThrow(`Session control identity ${id} belongs to different persisted semantics`)
        expect(SessionEventLog.list(sessionID, { kinds: ["session_control"] }).map((event) => event.payload))
          .toEqual([{ control_id: id, control_kind: "wake_reason", action: "consumed" }])
      },
    })
  })

  test("pending, list and get fold amendments in receipt order and retain the exact terminal payload", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Control projection" })
        const peer = await Session.create({ kind: "assistant", title: "Peer control" })
        const source = Identifier.ascending("message")
        const request = { sessionID, kind: "manual_summarize" as const, payload: { source_user_message_id: source } }
        const first = SessionControl.create(request)
        const second = SessionControl.create({ ...request, kind: "compaction_request" })
        const separate = SessionControl.create({ ...request, sessionID: peer.id })
        const amended = { ...request.payload, focus: "current revision" }
        const timestamp = first.time.created
        const entries = [request.payload, amended].map((payload) => ({
          id: Identifier.ascending("session_control"), control_id: first.id, kind: "amended" as const,
          payload, time_created: timestamp,
        }))
        Database.immediateTransaction((db) => db.insert(SessionControlEventTable).values(entries.reverse()).run())
        expect(SessionControl.pending(sessionID)).toEqual([{ ...first, payload: amended }, second])
        const failure = SessionControl.fail({ sessionID, id: first.id, error: "cancelled" })
        expect(failure).toMatchObject({ status: "failed", payload: { ...amended, error: "cancelled" } })
        expect(SessionControl.pending(sessionID)).toEqual([second])
        const payload = { ...second.payload, result_summary_message_id: Identifier.ascending("message") }
        const success = SessionControl.consume({ sessionID, id: second.id, payload })
        expect(success).toMatchObject({ status: "consumed", payload, time: { consumed: expect.any(Number) } })
        expect(SessionControl.get(first.id)).toEqual(failure)
        expect(SessionControl.get(second.id)).toEqual(success)
        expect(SessionControl.list(sessionID)).toEqual([failure, success])
        expect(SessionControl.pending(peer.id)).toEqual([separate])
      },
    })
  })

  test("canonical Session writes append strictly monotonic session_event entries and roundtrip through JSONL Rollout", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Event Log Contract" })
        const now = Date.now()
        const userID = Identifier.ascending("message")
        const user = await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test-provider", modelID: "test-model" },
          time: { created: now },
        })
        const assistantID = Identifier.ascending("message")
        await Session.updateMessage({
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          parentID: user.id,
          agent: "coding",
          providerID: "test-provider",
          modelID: "test-model",
          mode: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 15, input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 1 },
        })
        const toolPartID = Identifier.ascending("part")
        await Session.updatePart({
          id: toolPartID,
          sessionID: session.id,
          messageID: assistantID,
          type: "tool",
          callID: "call_read_1",
          tool: "read",
          state: {
            status: "running",
            input: { filePath: "README.md" },
            time: { start: now + 2 },
          },
        })
        await Session.persistCompletedToolResult({
          tool: {
            id: toolPartID,
            sessionID: session.id,
            messageID: assistantID,
            type: "tool",
            callID: "call_read_1",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "README.md" },
              output: "hello",
              title: "read README.md",
              metadata: {},
              time: { start: now + 2, end: now + 3 },
            },
          },
        })
        const control = SessionControl.create({
          sessionID: session.id,
          kind: "compaction_request",
          payload: { source_user_message_id: user.id },
        })
        SessionControl.consume({ id: control.id, sessionID: session.id })

        const events = SessionEventLog.list(session.id)
        expect(events.map((event) => ({ seq: event.seq, kind: event.kind, ref: event.ref_id }))).toEqual([
          { seq: 1, kind: "user_input", ref: userID },
          { seq: 2, kind: "assistant_turn", ref: assistantID },
          { seq: 3, kind: "tool_call", ref: toolPartID },
          { seq: 4, kind: "tool_result", ref: toolPartID },
          { seq: 5, kind: "session_control", ref: control.id },
          { seq: 6, kind: "session_control", ref: control.id },
        ])
        expect(SessionEventLog.latestSeq(session.id)).toBe(6)

        // Pure-function projection summary
        const summary = SessionEventLog.projectSummary(events)
        expect(summary).toEqual({
          totalEvents: 6,
          latestSeq: 6,
          counts: {
            user_input: 1,
            assistant_turn: 1,
            tool_call: 1,
            tool_result: 1,
            compaction_checkpoint: 0,
            permission_decision: 0,
            session_control: 2,
          },
          toolCallCounts: { read: 1 },
        })

        // JSONL Rollout export -> parse -> import into replay session
        const jsonl = SessionEventLog.exportJsonl(session.id)
        const parsed = SessionEventLog.parseJsonl(jsonl)
        expect(parsed).toHaveLength(6)
        expect(parsed[0]!.version).toBe(1)

        const replay = await Session.create({ kind: "assistant", title: "Replay Target" })
        const imported = SessionEventLog.importJsonl(replay.id, jsonl)
        expect(imported.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6])
        expect(SessionEventLog.projectSummary(SessionEventLog.list(replay.id))).toEqual(summary)
      },
    })
  })

  test("event-driven waitForUserMessage wakes immediately on persisted message without repeating poll timers", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Event-Driven Wake" })
        const t0 = Date.now()
        const seed = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test-provider", modelID: "test-model" },
          time: { created: t0 },
        })
        const afterOrderKey = timelineMessageOrderKey({ info: seed })
        const controller = new AbortController()
        let wokeAt: number | undefined
        const waiting = SessionLoop.TestHooks.waitForUserMessage(session.id, controller.signal, afterOrderKey).then(() => {
          wokeAt = Date.now()
        })

        await Bun.sleep(25)
        const persistedAt = Date.now()
        const followUpID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: followUpID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test-provider", modelID: "test-model" },
            time: { created: persistedAt + 1 },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: followUpID,
              type: "text",
              text: "event-driven wake signal",
            },
          ],
        })
        await Promise.race([
          waiting,
          Bun.sleep(1000).then(() => {
            throw new Error("waitForUserMessage did not wake on event-log commit")
          }),
        ])
        expect(wokeAt).toBeDefined()
        // Immediate post-commit wake (well under old 100ms-500ms poll latency)
        expect(wokeAt! - persistedAt).toBeLessThan(80)
        controller.abort()
      },
    })
  })
})
