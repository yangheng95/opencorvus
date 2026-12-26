import { afterEach, expect, test } from "bun:test"
import { LOCAL_FILE_CONTEXT_METADATA_KEY, LocalFileContextMetadataSchema, RUNTIME_CONTEXT_METADATA_KEY } from "@opencorvus-ai/transport-protocol"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import type { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("an erased asynchronous commit rolls back the message before synchronous retry", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant" })
    const info: Message.User = {
      id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
      model: { providerID: "local", modelID: "review" }, time: { created: 100 },
    }
    // A callback arriving through a void-typed boundary still needs the runtime check.
    const erased: () => void = async () => {}
    await expect(Session.persistMessageWithCommit({ info, parts: [] }, erased))
      .rejects.toThrow("Session.persistMessageWithCommitInTransaction callback must be synchronous")
    const saved = await Session.persistMessageWithCommit({ info, parts: [] }, () => {
      Database.requireActiveTransaction("synchronous retry")
    })
    expect(saved.info).toMatchObject({ id: info.id, role: "user", sessionID })
  } })
})

test("deferred message reads return the accepted user and final reply with their current parts", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant" })
    const userID = Identifier.ascending("message")
    const model = { providerID: "local", modelID: "review" }
    const queued = Session.persistMessageWithCommitInTransaction({
      info: {
        id: userID, sessionID, role: "user", author: "user", agent: "chat", model, pendingDelivery: true,
        time: { created: 100 },
      },
      parts: [{ id: Identifier.ascending("part"), sessionID, messageID: userID, type: "text", text: "Review." }],
    }, () => {})
    const reply: Message.Assistant = {
      id: Identifier.ascending("message"), sessionID, role: "assistant", agent: "chat", author: "chat",
      parentID: userID, acceptedInputMessageIDs: [userID], ...model, time: { created: 110 },
      path: { cwd: project.path, root: project.path }, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    }
    await Session.beginAssistantReply(reply)
    const started = Session.persistMessageWithCommitInTransaction({ info: reply, parts: [] }, () => {})
    const part = {
      id: Identifier.ascending("part"), sessionID, messageID: reply.id, type: "text" as const, text: "Reviewed.",
    }
    await Session.persistMessage({
      info: { ...reply, finish: "stop", time: { ...reply.time, completed: 120 } }, parts: [part],
    })
    await Database.awaitEffectIdle(10_000)
    Database.close()
    const received: Message.WithParts[] = await Promise.all([queued.complete(), started.complete()])
    expect(received).toEqual(await Session.messages({ sessionID }))
    expect(received[1]).toMatchObject({
      info: { id: reply.id, finish: "stop", time: { completed: 120 }, acceptedInputMessageIDs: [userID] },
      parts: [part],
    })
  } })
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

      const accepted = await read()
      const replay: Message.WithParts = await Session.persistMessage(accepted)
      expect(replay).toEqual(accepted)
      await expect(Session.updateMessage({ ...reply, acceptedInputMessageIDs: [second.id] }))
        .rejects.toMatchObject({ code: "immutable_message" })
      const error = `Task-root causal Message ${first.id} is immutable`
      await expect(
        Session.updatePart({ id: firstPartID, sessionID: session.id, messageID: first.id, type: "text", text: "Changed task." }),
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

test("message identity, input ownership and snapshot ancestry survive conflicting writers", async () => {
  await using source = await memoryProject("message-ownership-a")
  await using destination = await memoryProject("message-ownership-b")
  const origin = await Instance.provide({
    directory: source.path, fn: () => Session.create({ kind: "assistant", title: "Origin" }),
  })
  await Instance.provide({ directory: destination.path, fn: async () => {
    const target = await Session.create({ kind: "assistant", title: "Destination" })
    const sibling = await Session.create({ kind: "assistant", title: "Sibling" })
    const draft = (sessionID: string): Message.User => ({
      id: Identifier.ascending("message"), sessionID, role: "user", author: "user",
      time: { created: Date.now() }, agent: "chat", model: { providerID: "local", modelID: "test" },
    })
    const user = await Session.updateMessage(draft(target.id))
    const other = draft(sibling.id)
    const text: Message.TextPart = {
      type: "text", id: Identifier.ascending("part"), sessionID: target.id, messageID: user.id, text: "Original",
    }
    await Session.updatePart(text)
    const collision = { ...user, sessionID: sibling.id, agent: "work" }
    for (const write of [
      () => Session.updateMessage(collision),
      () => Session.saveMessage(collision),
      () => Session.persistMessage({ info: collision, parts: [] }),
      () => Session.importSnapshot({ info: sibling, messages: [{ info: collision, parts: [] }] }),
    ]) {
      await expect(write()).rejects.toMatchObject({
        name: "MessageOccurrenceClaimConflictError", sessionID: sibling.id, messageID: user.id, existingSessionID: target.id,
      })
    }
    const wrongPart = { ...text, text: "Replaced" }
    for (const info of [other, draft(target.id)]) {
      await expect(Session.persistMessage({ info, parts: [wrongPart] })).rejects.toThrow(
        `Part ${text.id} does not belong to Message ${info.id}`,
      )
    }
    await expect(Session.importSnapshot({
      info: { ...target, title: "Partial import" }, messages: [
        { info: draft(target.id), parts: [] }, { info: other, parts: [] },
      ],
    })).rejects.toThrow(`Message ${other.id} does not belong to snapshot Session ${target.id}`)
    await expect(Session.importSnapshot({
      info: { ...origin, projectID: target.projectID, directory: target.directory }, messages: [],
    })).rejects.toThrow(`Session snapshot ${origin.id} cannot change its project or parent`)
    const assistant: Message.Assistant = {
      id: Identifier.ascending("message"), sessionID: sibling.id, role: "assistant", author: "chat", agent: "chat",
      parentID: user.id, time: { created: Date.now() }, providerID: "local", modelID: "test",
      path: { cwd: destination.path, root: destination.path }, cost: 0,
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    await expect(Session.updateMessage(assistant)).rejects.toThrow(
      `Assistant Message ${assistant.id} accepted missing Session input ${user.id}`,
    )
    Database.close()
    expect(await Session.get(origin.id)).toMatchObject({ projectID: origin.projectID, title: "Origin" })
    expect(await Session.get(target.id)).toMatchObject({ projectID: target.projectID, title: "Destination" })
    expect(await Session.messages({ sessionID: target.id })).toMatchObject([{ info: user, parts: [text] }])
    expect(await Session.updatePart({ ...text, text: "Owner edit" })).toMatchObject({ ...text, text: "Owner edit" })
    const recovered = await Session.persistMessage({ info: other, parts: [] })
    expect((await Session.messages({ sessionID: sibling.id })).map((m) => m.info.id)).toEqual([recovered.info.id])
  } })
})
