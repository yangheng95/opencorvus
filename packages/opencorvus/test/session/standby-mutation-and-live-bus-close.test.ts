import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { SessionPromptState } from "@/session/prompt/state"
import { Database } from "@/storage/db"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

function userMessageBundle(sessionID: string, text = "initial user message"): Message.WithParts {
  const messageID = Identifier.ascending("message")
  return {
    info: {
      id: messageID,
      sessionID,
      role: "user",
      author: "user",
      time: { created: Date.now() },
      agent: "coding",
      model: { providerID: "openai", modelID: "gpt-5" },
    },
    parts: [
      {
        id: Identifier.ascending("part"),
        sessionID,
        messageID,
        type: "text",
        text,
      },
    ],
  }
}

test("local idle standby permits external message/part mutations while active execution rejects with BusyError", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  await Instance.provide({
    directory,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Standby external mutation contract" })
      const first = userMessageBundle(session.id, "original message")
      const second = userMessageBundle(session.id, "second message")
      await Session.importSnapshot({ info: session, messages: [first, second] })

      const owner = SessionPromptState.start(session.id, directory)!
      expect(owner).toBeInstanceOf(AbortSignal)
      try {
        // Freshly started active prompt (not in standby) must reject external mutations.
        expect(() => Session.assertExternalMutationAllowed(session.id)).toThrow(Session.BusyError)
        await expect(
          Session.editPart({ ...first.parts[0]!, text: "blocked while active" } as Message.TextPart),
        ).rejects.toBeInstanceOf(Session.BusyError)

        // Transitioning into idle standby (the normal state after a completed turn) allows external edits & removals.
        await SessionPromptState.enterStandby(session.id, owner, { idle: true })
        Session.assertExternalMutationAllowed(session.id)

        const edited = await Session.editPart({
          ...first.parts[0]!,
          text: "updated during idle standby",
        } as Message.TextPart)
        expect(edited).toMatchObject({ id: first.parts[0]!.id, text: "updated during idle standby" })

        const removedPartID = await Session.removePart({
          sessionID: session.id,
          messageID: second.info.id,
          partID: second.parts[0]!.id,
        })
        expect(removedPartID).toBe(second.parts[0]!.id)

        const removedMessageID = await Session.removeMessage({
          sessionID: session.id,
          messageID: second.info.id,
        })
        expect(removedMessageID).toBe(second.info.id)

        // Leaving standby for a new execution occurrence immediately restores BusyError protection.
        SessionPromptState.beginExecutionOccurrence(session.id, first.info.id, owner)
        expect(() => Session.assertExternalMutationAllowed(session.id)).toThrow(Session.BusyError)
        await expect(
          Session.removeMessage({ sessionID: session.id, messageID: first.info.id }),
        ).rejects.toBeInstanceOf(Session.BusyError)
      } finally {
        await SessionPromptState.finish(session.id, owner, directory)
      }
    },
  })
})

test("local live-projection Bus publication delivers to subscribers without holding Database.effect open across Database.close", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  await Instance.provide({
    directory,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Live bus close contract" })
      const delivered = Promise.withResolvers<string>()
      const unsubscribe = Bus.subscribe(Message.Event.Updated, (event) => {
        if (event.properties.info.sessionID === session.id) {
          delivered.resolve(event.properties.info.id)
        }
      })
      try {
        const message = userMessageBundle(session.id, "live projection payload")
        await Session.updateMessage(message.info)
        // Synchronous Database.close immediately after a local live-projection write must succeed
        // rather than rejecting with an active post-commit effect.
        Database.close()
        expect(await delivered.promise).toBe(message.info.id)
        const persisted = await Session.messages({ sessionID: session.id })
        expect(persisted.map((entry) => entry.info.id)).toEqual([message.info.id])
      } finally {
        unsubscribe()
      }
    },
  })
})
