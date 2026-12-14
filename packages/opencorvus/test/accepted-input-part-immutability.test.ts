import { afterEach, expect, test } from "bun:test"
import { LOCAL_FILE_CONTEXT_METADATA_KEY, LocalFileContextMetadataSchema, RUNTIME_CONTEXT_METADATA_KEY } from "@opencorvus-ai/transport-protocol"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import type { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("freezes every user Part in an accepted multi-Message reply batch", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Accepted batch" })
      const first = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        time: { created: Date.now() },
        agent: "work",
        model: { providerID: "test", modelID: "accepted-batch" },
      })
      const firstPartID = Identifier.ascending("part")
      await Session.updatePart({
        id: firstPartID,
        sessionID: session.id,
        messageID: first.id,
        type: "text",
        text: "Original complete task.",
      })
      const second = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        time: { created: Date.now() },
        agent: "work",
        model: { providerID: "test", modelID: "accepted-batch" },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: session.id,
        messageID: second.id,
        type: "text",
        text: "Proceed as discussed.",
      })
      const reply: Message.Assistant = {
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "assistant",
        author: "work",
        parentID: second.id,
        acceptedInputMessageIDs: [first.id, second.id],
        time: { created: Date.now() + 1 },
        agent: "work",
        providerID: "test",
        modelID: "accepted-batch",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
      }
      const calendar = SessionRuntimeContext.formatCalendar()
      const context = SessionRuntimeContext.buildContextPart({
        sessionID: session.id, messageID: second.id, kind: "calendar", snapshot: calendar,
        text: SessionRuntimeContext.formatCalendarUpdateText(calendar),
      })
      const memory = SessionRuntimeContext.buildContextPart({
        sessionID: session.id, messageID: second.id, kind: "project_memory", snapshot: "project:1",
        text: "Review updated project memory.",
      })
      const originalID = (await MessageStore.get({ sessionID: session.id, messageID: second.id })).parts[0]!.id
      await expect(Session.beginAssistantReplyWithCommit(reply, () => {}, [{ ...context, id: originalID }]))
        .rejects.toThrow(`Part ${originalID} already exists`)
      const capture: Message.TextPart = {
        id: Identifier.ascending("part"), sessionID: session.id, messageID: second.id,
        type: "text", kind: "context", source: "system", text: "1: Project instructions.",
        metadata: {
          [LOCAL_FILE_CONTEXT_METADATA_KEY]: LocalFileContextMetadataSchema.parse({
            version: 1, captureID: crypto.randomUUID(), kind: "file",
          }),
        },
      }
      for (const invalid of [
        { ...capture, source: "user" as const },
        { ...capture, metadata: { [RUNTIME_CONTEXT_METADATA_KEY]: { version: 1, kind: "calendar" } } },
      ]) {
        await expect(Session.beginAssistantReplyWithCommit(reply, () => {}, [context, invalid]))
          .rejects.toThrow(`Invalid runtime context Part ${capture.id} for assistant Message ${reply.id}`)
      }
      const wrongParent = { ...memory, messageID: first.id }
      await expect(Session.beginAssistantReplyWithCommit(reply, () => {}, [context, wrongParent]))
        .rejects.toThrow(`Invalid runtime context Part ${memory.id} for assistant Message ${reply.id}`)
      const read = () => MessageStore.get({ sessionID: session.id, messageID: second.id })
      expect((await read()).parts).toMatchObject([{ type: "text", text: "Proceed as discussed." }])
      await Session.beginAssistantReplyWithCommit(reply, () => {}, [context, memory, capture])
      expect((await read()).parts).toMatchObject([
        { type: "text", text: "Proceed as discussed." },
        { id: context.id, text: context.text, metadata: context.metadata },
        { id: memory.id, text: memory.text, metadata: memory.metadata },
        { id: capture.id, text: capture.text, metadata: capture.metadata },
      ])

      const error = `Task-root causal Message ${first.id} is immutable`
      await expect(
        Session.updatePartData({ partID: firstPartID, data: { type: "text", text: "Changed task." } }),
      ).rejects.toThrow(error)
      await expect(
        Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: first.id,
          type: "text",
          text: "Late requirement.",
        }),
      ).rejects.toThrow(error)
      await expect(
        Session.removePart({ sessionID: session.id, messageID: first.id, partID: firstPartID }),
      ).rejects.toThrow(error)
    },
  })
})
