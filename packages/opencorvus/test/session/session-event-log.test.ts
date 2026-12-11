import { afterEach, describe, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { SessionEventLog } from "@/session/event-log"
import { SessionLoop } from "@/session/loop"
import { timelineMessageOrderKey } from "@/timeline/order"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Append-only SessionEventLog and event-driven standby wake", () => {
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
