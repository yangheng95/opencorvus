import { afterEach, expect, test } from "bun:test"
import { Session } from "@/session"
import { SessionWake } from "@/session/wake"
import { Instance } from "@/project/instance"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { Identifier } from "@/id/id"
import { Database } from "@/storage/db"
import { MessageStore } from "@/session/message-store"
import { isCompletedReplyToUserMessage, isSettledReplyToUserMessage, settledRecoveryReplyExistsInTransaction } from "@/session/completed-reply"
import { completedSchedulerWakeReplyExistsInTransaction } from "@/protocol/session-wake-state"
import { withHandoffDrainToolResultControl, withImmediateParkToolResultControl } from "@/session/tool-result-control"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("Scheduler and delegated recovery share the Session completed-step, typed-control and accepted-batch contract", async () => {
  await using fixture = await memoryProject()
  await Instance.provide({
    directory: fixture.path,
    fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Delegation owner" })
      const cases = [
        { name: "ordinary-tool-step", finish: "tool-calls", tool: true, expected: "needs_reply" },
        {
          name: "typed-park",
          finish: "tool-calls",
          control: withImmediateParkToolResultControl({}),
          tool: true,
          expected: "succeeded",
        },
        {
          name: "typed-handoff",
          finish: "tool-calls",
          control: withHandoffDrainToolResultControl({}, { requestID: "request", dispatchLineageID: "lineage" }),
          tool: true,
          expected: "succeeded",
        },
        { name: "summary", finish: "stop", summary: true, expected: "needs_reply" },
        { name: "missing-finish", expected: "needs_reply" },
        { name: "normal-stop", finish: "stop", expected: "succeeded" },
        { name: "empty-handoff", finish: "stop", text: "  ", expected: "succeeded", managed: "error" as const },
        { name: "output-limit", finish: "length", expected: "succeeded", managed: "error" as const },
        { name: "filtered", finish: "content-filter", expected: "succeeded", managed: "error" as const, batch: true },
        { name: "unrecognized", finish: "other", expected: "succeeded", managed: "error" as const },
        { name: "error-finish", finish: "error", expected: "settled_failure" },
        { name: "provider-error", finish: "error", error: { name: "UnknownError" as const, data: { message: "Provider failed" } }, expected: "settled_failure" },
        { name: "interrupted-process", finish: "error", error: { name: "ProcessExecutionInterruptedError" as const, data: { message: "Original process ended" } }, expected: "settled_failure", recovery: "needs_recovery", managed: "aborted" as const },
        { name: "unfinished-reply", finish: "stop", incomplete: true, expected: "needs_reply" },
        { name: "accepted-batch", finish: "stop", batch: true, expected: "succeeded" },
        { name: "accepted-error-batch", finish: "error", batch: true, error: { name: "UnknownError" as const, data: { message: "Batch failed" } }, expected: "settled_failure" },
      ]
      for (const item of cases) {
        const session = await Session.createNext({
          kind: "assistant", title: item.name, parentID: parent.id, directory: fixture.path,
          metadata: { delegation: { kind: "session-local", parentAgent: "chat" } },
        })
        const inputID = Identifier.ascending("message"),
          secondID = Identifier.ascending("message"),
          assistantID = Identifier.ascending("message")
        const now = Date.now()
        for (const id of item.batch ? [inputID, secondID] : [inputID])
          await Session.persistMessage({
            info: {
              id,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "chat",
              time: { created: now },
              model: { providerID: "local", modelID: "boundary" },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                messageID: id,
                sessionID: session.id,
                type: "text",
                text: `Original ${item.name} input`,
              },
            ],
          })
        const text = {
          id: Identifier.ascending("part"), messageID: assistantID, sessionID: session.id,
          type: "text" as const, text: item.text ?? item.name,
        }
        await Session.persistMessage({
          info: {
            id: assistantID,
            sessionID: session.id,
            parentID: item.batch ? secondID : inputID,
            role: "assistant",
            author: "agent",
            agent: "chat",
            time: { created: now + 1, ...(item.incomplete ? {} : { completed: now + 3 }) },
            providerID: "local",
            modelID: "boundary",
            path: { cwd: fixture.path, root: fixture.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            ...(item.finish ? { finish: item.finish } : {}),
            ...(item.summary ? { summary: true } : {}),
            ...(item.error ? { error: item.error } : {}),
            ...(item.batch ? { acceptedInputMessageIDs: [inputID, secondID] } : {}),
          },
          parts: item.tool
            ? [
                text,
                {
                  id: Identifier.ascending("part"),
                  messageID: assistantID,
                  sessionID: session.id,
                  type: "tool",
                  callID: `call-${item.name}`,
                  tool: "read",
                  state: {
                    status: "completed",
                    input: {},
                    output: "Actual persisted Tool output",
                    title: item.name,
                    metadata: item.control ?? {},
                    time: { start: now + 1, end: now + 2 },
                  },
                },
              ]
            : [text],
        })
        const message = await MessageStore.get({ sessionID: session.id, messageID: assistantID })
        const state = (completed: boolean, settled: boolean) =>
          completed ? "succeeded" : settled ? "settled_failure" : "needs_reply"
        for (const id of item.batch ? [inputID, secondID] : [inputID]) {
          const actual = Database.use((db) => ({
            terminal: completedSchedulerWakeReplyExistsInTransaction(db, { sessionID: session.id, messageID: id }) ? "terminal" : "incomplete",
            recovery: settledRecoveryReplyExistsInTransaction(db, { sessionID: session.id, messageID: id }) ? "settled" : "needs_recovery",
          }))
          expect({
            case: item.name,
            persisted: actual,
            session: state(isCompletedReplyToUserMessage(message, id), isSettledReplyToUserMessage(message, id)),
          }).toEqual({
            case: item.name,
            persisted: {
              terminal: item.expected === "needs_reply" ? "incomplete" : "terminal",
              recovery: item.recovery ?? (item.expected === "needs_reply" ? "needs_recovery" : "settled"),
            },
            session: item.expected,
          })
          if (item.expected === "succeeded" || item.error?.name === "UnknownError") {
            const completion = await SessionWake.resumePersistedWake({
              sessionID: session.id, messageID: id, directory: fixture.path,
            })
            expect(completion).toEqual(item.error ? { ok: false, error: item.error.data.message } : { ok: true })
          }
        }
      }
      const expected = cases.map((item) => {
        const status: "completed" | "aborted" | "error" = item.managed ?? (item.expected === "succeeded" ? "completed" :
          item.expected === "needs_reply" ? "aborted" : "error")
        return { title: item.name, status, handoff: status === "completed" ? item.name : undefined }
      })
      const children = SubagentRuntime.listManagedRuns(parent.id)
      const ids = cases.map((item) => children.find((child) => child.title === item.name)!.sessionID)
      const waited = await SubagentRuntime.waitManagedRuns({ parentSessionID: parent.id, sessionIDs: ids, waitMs: 0 })
      expect(waited.snapshots.map(({ title, status, handoff }) => ({ title, status, handoff }))).toEqual(expected)
    },
  })
}, 60_000)
