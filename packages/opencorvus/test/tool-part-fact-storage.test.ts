import { afterEach, describe, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { enrichMessageEventProperties, projectPersistedSessionMessage } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Server } from "@/server/server"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { PartTable, ToolPartOutcomeTable, ToolPartProgressTable, ToolPartRequestTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { SessionEventLog } from "@/session/event-log"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Tool effect fact storage", () => {
  test("projects one immutable request and one immutable outcome as a completed visible ToolPart", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Tool fact storage" })
        const now = Date.now()
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "assistant",
          model: { providerID: "openai", modelID: "gpt-5.6-terra" },
        })
        const userText = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: user.id,
          type: "text",
          text: "Build a Sokoban game",
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          parentID: user.id,
          role: "assistant",
          author: "assistant",
          time: { created: now + 1 },
          agent: "assistant",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        if (assistant.role !== "assistant") throw new Error("Expected the stored assistant reply")
        const partID = Identifier.ascending("part")
        const running = await Session.updatePart({
          id: partID,
          sessionID: session.id,
          messageID: assistant.id,
          type: "tool",
          callID: "call_fact_storage",
          tool: "read",
          state: { status: "running", input: { filePath: "README.md" }, time: { start: now + 2 } },
        })
        expect(running).toMatchObject({ type: "tool", state: { status: "running" } })
        const progress = await Session.appendToolProgress({
          sessionID: session.id,
          messageID: assistant.id,
          partID,
          title: "Reading README",
          metadata: { bytes: 128 },
        })
        expect(progress).toMatchObject({
          persisted: true,
          part: {
            type: "tool",
            state: { status: "running", title: "Reading README", metadata: { bytes: 128 } },
          },
        })
        const openArchive = await SessionEventLog.exportJsonl(session.id)
        const lines = openArchive.split("\n")
        const first = JSON.parse(lines[0]!)
        const entries = first.payload._rollout_hydration.messages[1].tool_requests[0].progress
        entries.push({ ...entries[0], time_created: entries[0].time_created - 1 })
        lines[0] = JSON.stringify(first)
        const invalidArchive = lines.join("\n")
        const text = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistant.id,
          type: "text",
          text: "Reading",
        })
        if (text.type !== "text" || running.type !== "tool") throw new Error("Expected text and a running tool")
        const streamedText = await Session.updatePart({ ...text, text: "Reading complete" })
        if (streamedText.type !== "text") throw new Error("Expected the updated text part")
        expect(streamedText.text).toBe("Reading complete")
        const finishedAssistant = await Session.updateMessage({
          ...assistant,
          time: { ...assistant.time, completed: now + 4 },
          finish: "tool-calls",
        })
        expect(finishedAssistant).toMatchObject({ finish: "tool-calls", time: { completed: now + 4 } })
        const completed = await Session.updatePart({
          ...running,
          state: {
            status: "completed",
            input: { filePath: "README.md" },
            output: "contents",
            title: "Read README",
            metadata: { truncated: false },
            time: { start: now + 2, end: now + 3 },
          },
        })
        expect(completed).toMatchObject({ type: "tool", state: { status: "completed", output: "contents" } })
        await expect(Session.updatePart({ ...streamedText, text: "mutated" })).rejects.toThrow(
          `Part ${streamedText.id} is immutable after assistant completion`,
        )
        await expect(
          Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: assistant.id,
            type: "text",
            text: "late",
          }),
        ).rejects.toThrow("is immutable after assistant completion")

        if (completed.type !== "tool") throw new Error("Expected the recorded tool result")
        const request = (id: string, body?: unknown, messageID = assistant.id) => Server.App().request(
          `/session/${session.id}/message/${messageID}/part/${id}`,
          {
            headers: { "content-type": "application/json", "x-opencorvus-directory": project.path },
            method: body ? "PATCH" : "DELETE",
            body: body ? JSON.stringify(body) : undefined,
          },
        )
        const rejected = async (id: string, body: unknown, code: string, field = "partID", messageID = assistant.id) => {
          const response = await request(id, body, messageID)
          expect(response.status).toBe(400)
          expect(await response.json()).toMatchObject({ success: false, error: [{ code, path: [field] }] })
        }
        await rejected(partID, undefined, "immutable_tool_request")
        await rejected(partID, { ...completed, tool: "write" }, "immutable_tool_request")
        await rejected(partID, { ...completed, state: { ...completed.state, output: "changed" } }, "immutable_tool_outcome")
        await rejected(streamedText.id, { ...streamedText, text: "changed" }, "immutable_part")
        await rejected(streamedText.id, { ...streamedText, id: partID }, "part_identity_mismatch", "id")
        await rejected(userText.id, undefined, "immutable_message", "messageID", user.id)
        const replay = await request(partID, completed)
        expect(replay.status).toBe(200)
        expect(await replay.json()).toMatchObject({ id: partID, state: { status: "completed", output: "contents" } })
        const sibling = await Session.create({ kind: "assistant", title: "Other conversation" })
        const deleteMessage = (sessionID: string) => Server.App().request(
          `/session/${sessionID}/message/${user.id}`,
          { method: "DELETE", headers: { "x-opencorvus-directory": project.path } },
        )
        const protectedMessage = await deleteMessage(session.id)
        expect(protectedMessage.status).toBe(400)
        expect(await protectedMessage.json()).toMatchObject({ error: [{ code: "immutable_message", path: ["messageID"] }] })
        const missing = [
          await request(Identifier.ascending("part")),
          await request(streamedText.id, undefined, user.id),
          await request(partID, undefined, user.id),
          await deleteMessage(sibling.id),
        ]
        expect(missing.map(response => response.status)).toEqual([404, 404, 404, 404])
        for (const response of missing) expect(await response.json()).toMatchObject({ name: "NotFoundError" })

        const facts = Database.use((db) => ({
          requests: db.select().from(ToolPartRequestTable).all(),
          progress: db.select().from(ToolPartProgressTable).all(),
          outcomes: db.select().from(ToolPartOutcomeTable).all(),
        }))
        expect(facts.requests).toEqual([
          {
            id: partID,
            message_id: assistant.id,
            data: {
              type: "tool-request",
              callID: "call_fact_storage",
              tool: "read",
              input: { filePath: "README.md" },
              time: { start: now + 2 },
            },
            time_created: expect.any(Number),
          },
        ])
        expect(facts.progress).toEqual([
          {
            id: expect.any(String),
            request_part_id: partID,
            title: "Reading README",
            metadata: { bytes: 128 },
            time_created: expect.any(Number),
          },
        ])
        expect(facts.outcomes).toEqual([
          {
            id: expect.any(String),
            request_part_id: partID,
            data: {
              outcome: "completed",
              output: "contents",
              title: "Read README",
              metadata: { truncated: false },
              time: { end: now + 3 },
            },
            time_created: expect.any(Number),
          },
        ])
        const persisted = await MessageStore.parts(assistant.id)
        expect(persisted).toEqual([
          expect.objectContaining({
            id: partID,
            type: "tool",
            state: expect.objectContaining({ status: "completed", output: "contents" }),
          }),
          expect.objectContaining({ id: streamedText.id, type: "text", text: "Reading complete" }),
        ])
        const history = await Session.messages({ sessionID: session.id })
        expect(history).toEqual([
          expect.objectContaining({
            info: expect.objectContaining({ id: user.id, role: "user" }),
            parts: [expect.objectContaining({ id: userText.id, type: "text", text: "Build a Sokoban game" })],
          }),
          expect.objectContaining({
            info: expect.objectContaining({ id: assistant.id, role: "assistant" }),
            parts: expect.arrayContaining([expect.objectContaining({ id: partID, type: "tool" })]),
          }),
        ])

        const projectedUser = projectPersistedSessionMessage({
          info: user,
          parts: await MessageStore.parts(user.id),
        })
        const projectedAssistant = projectPersistedSessionMessage({ info: finishedAssistant, parts: persisted })
        expect(projectedUser.parts).toEqual([
          expect.objectContaining({
            id: userText.id,
            type: "text",
            text: "Build a Sokoban game",
            orderKey: expect.any(String),
          }),
        ])
        expect(projectedAssistant.parts).toEqual([
          expect.objectContaining({ id: partID, type: "tool", orderKey: completed.orderKey }),
          expect.objectContaining({ id: streamedText.id, type: "text", orderKey: streamedText.orderKey }),
        ])

        // The tool-calls step is intermediate. A side chat includes the turn after its final reply.
        const replyID = Identifier.ascending("message")
        await Session.persistMessage({
          info: Message.Assistant.parse({
            ...assistant, id: replyID, orderKey: undefined, finish: "stop", time: { created: now + 5, completed: now + 6 },
          }),
          parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: replyID, type: "text", text: "Read complete." }],
        })
        const open = await Session.create({ kind: "assistant", title: "Running" })
        const settled = await Session.create({ kind: "assistant", title: "Settled" })
        await expect(SessionEventLog.importJsonl(open.id, invalidArchive)).rejects.toMatchObject({
          data: { code: "invalid_bundle" },
        })
        await SessionEventLog.importJsonl(open.id, openArchive)
        await SessionEventLog.importJsonl(settled.id, await SessionEventLog.exportJsonl(session.id))
        const openFork = await Session.fork({ sessionID: open.id })
        const settledFork = await Session.fork({ sessionID: settled.id, purpose: "side-chat" })
        Database.close()
        if (completed.type !== "tool") throw Error("Expected completed tool")
        for (const [copy, expected] of [
          [open, progress.part.state], [openFork, progress.part.state],
          [settled, completed.state], [settledFork, completed.state],
        ] as const) {
          const part = (await Session.messages({ sessionID: copy.id })).flatMap(m => m.parts).find(p => p.type === "tool")!
          const request = Database.use(db => db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, part.id)).get())
          expect(request!.data).toEqual(facts.requests[0]!.data)
          const progressRows = Database.use(db => db.select().from(ToolPartProgressTable)
            .where(eq(ToolPartProgressTable.request_part_id, part.id)).all())
          expect(progressRows).toMatchObject([{
            title: "Reading README", metadata: { bytes: 128 }, time_created: facts.progress[0]!.time_created,
          }])
          expect(part.state).toEqual(expected)
        }

        const liveToolEvent = enrichMessageEventProperties(
          Message.Event.PartUpdated.type,
          { part: completed },
          session.id,
        )
        expect(liveToolEvent).toMatchObject({
          orderKey: projectedAssistant.info.orderKey,
          part: { id: partID, orderKey: projectedAssistant.parts[0]?.orderKey },
        })
        expect(() => projectPersistedSessionMessage({ info: finishedAssistant, parts: [userText] })).toThrow(
          `bridge: part ${userText.id} belongs to ${session.id}/${user.id}; expected ${session.id}/${finishedAssistant.id}`,
        )

        expect(await (await request(streamedText.id)).json()).toBe(true)
        expect((await request(streamedText.id)).status).toBe(404)
        Database.close()
        expect(await MessageStore.parts(user.id)).toEqual([userText])
        expect(await MessageStore.parts(assistant.id)).toMatchObject([{ id: partID, state: completed.state }])

        // Simulate storage corruption across the independent Part and Tool request primary keys.
        Database.immediateTransaction(db => {
          db.insert(PartTable).values({
            id: partID, message_id: user.id, time_created: now, time_updated: now,
            data: { type: "text", text: "Conflicting part owner" },
          }).run()
        })
        const conflict = `Part ${partID} has conflicting persisted owners`
        expect(() => MessageStore.toolPartByCall({
          sessionID: session.id, messageID: assistant.id, callID: "call_fact_storage",
        })).toThrow(conflict)
        for (const id of [user.id, assistant.id]) {
          await expect(MessageStore.parts(id)).rejects.toThrow(conflict)
          await expect(MessageStore.part({ sessionID: session.id, messageID: id, partID })).rejects.toThrow(conflict)
        }
      },
    })
  })
})
