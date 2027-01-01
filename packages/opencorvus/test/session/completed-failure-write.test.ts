import { afterEach, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { Database } from "@/storage/db"
import { SessionEventLog } from "@/session/event-log"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

for (const entry of ["import", "persist"] as const) {
  test(`${entry} atomically retains completed assistant failure evidence and authored text`, async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Failure history" })
      const parentID = Identifier.ascending("message")
      const id = Identifier.ascending("message")
      const now = Date.now()
      const user: Message.User = { id: parentID, sessionID: session.id, role: "user", author: "user", agent: "chat", model: { providerID: "test", modelID: "test" }, time: { created: now } }
      await Session.saveMessage(user)
      const error = { name: "APIError" as const, data: { message: "Provider unavailable", isRetryable: false } }
      const anchor = { session_id: session.id, assistant_message_id: id, error_name: error.name }
      const info: Message.Assistant = {
        id, sessionID: session.id, role: "assistant", author: "chat", agent: "chat", parentID,
        time: { created: now + 1, completed: now + 2 }, finish: "error", error, failureOccurrence: anchor,
        convergenceFailure: { failure_occurrence: anchor, unconverged_part_ids: [], write_errors: [], inspection_error: "Diagnostic inspection failed" },
        observationFailures: [{ phase: "snapshot_patch", message: "Snapshot observation failed" }],
        modelID: "test", providerID: "test", cost: 0, path: { cwd: project.path, root: project.path },
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }
      const part: Message.TextPart = { id: Identifier.ascending("part"), messageID: id, sessionID: session.id, type: "text", text: "Partial answer preserved" }
      if (entry === "import") await Session.importSnapshot({ info: session, messages: [{ info, parts: [part] }] })
      else await Session.persistMessage({ info, parts: [part] })
      const stored = (await Session.messages({ sessionID: session.id })).find((message) => message.info.id === id)!
      expect(stored.info).toMatchObject(info)
      expect(stored.parts).toMatchObject([part])
    } })
  })

  test(`${entry} seals the final streamed values and round-trips an accepted transcript`, async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Round trip" })
      const sessionID = session.id
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
        time: { created: Date.now() }, model: { providerID: "local", modelID: "replay" },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"), sessionID, messageID: user.id, type: "text", text: "Summarize",
      })
      const id = Identifier.ascending("message")
      const draft = await Session.beginAssistantReply({
        id, sessionID, parentID: user.id, acceptedInputMessageIDs: [user.id], role: "assistant",
        author: "chat", agent: "chat", modelID: "replay", providerID: "local",
        path: { cwd: project.path, root: project.path }, cost: 0, time: { created: Date.now() },
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      const text = await Session.updatePart({
        id: Identifier.ascending("part"), sessionID, messageID: id, type: "text", text: "Draft",
      })
      const info = Message.Assistant.parse({ ...draft, finish: "stop", time: { ...draft.time, completed: Date.now() } })
      const part = Message.TextPart.parse({
        ...text, text: "Draft finished", metadata: { evidence: { file: "report", lines: [1, 2] }, kind: "summary" },
      })
      const write = (parts: Message.Part[]) => entry === "import"
        ? Session.importSnapshot({ info: session, messages: [{ info, parts }] })
        : Session.persistMessage({ info, parts })
      const mismatch = { ...part, id: Identifier.ascending("part"), orderKey: undefined, messageID: user.id }
      const mismatchedWrite = async () => write([part, mismatch])
      if (entry === "import") {
        await expect(mismatchedWrite()).rejects.toMatchObject({
          name: "ZodError",
          issues: [{ code: "custom", path: ["messages", 0, "parts", 1, "messageID"] }],
        })
      } else {
        await expect(mismatchedWrite()).rejects.toMatchObject({
          name: "HostProcessingFaultError", message: `Part ${mismatch.id} does not belong to Message ${id}`,
        })
      }
      expect((await Session.messages({ sessionID }))[1]).toMatchObject({ info: draft, parts: [text] })
      await write([part])
      const saved = await Session.messages({ sessionID })
      expect(saved[1]).toMatchObject({ info, parts: [part] })
      const history = SessionEventLog.list(sessionID)
      const snapshot = JSON.parse(JSON.stringify({ info: await Session.get(sessionID), messages: saved }))
      Database.close()
      await Session.importSnapshot(snapshot)
      await write([{ ...part, metadata: { kind: "summary", evidence: { lines: [1, 2], file: "report" } } }])
      await expect(write([{ ...part, metadata: { kind: "summary", evidence: { lines: [2, 1], file: "report" } } }]))
        .rejects.toMatchObject({ code: "immutable_part" })
      expect(await Session.messages({ sessionID })).toEqual(saved)
      expect(SessionEventLog.list(sessionID)).toEqual(history)
    } })
  })
}
