/**
 * The prompt is the delivered history verbatim.
 *
 * A user Message persisted while the Session is answering an earlier one is
 * queued at write time (`pendingDelivery` on the Message itself — durable,
 * visible in debug bundles). The loop delivers every queued Message at the
 * next Turn boundary. There is no read-time slicing of the history at all.
 *
 * This replaced `promptMessagePrefix`, which hid later arrivals by cutting
 * the history around the reply target. One mid-Turn arrival then cut the
 * Turn's own Messages out of the prompt, freezing it byte-identical and
 * looping the model on one Tool call forever (Mission ses_-zUXWiACkzzlEtt8eqES,
 * 2026-08-17: `messagePayloadChars: 445377` unchanged across 29 steps).
 */
import { afterEach, describe, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionLoop } from "@/session/loop"
import { advancedFailedReplyID } from "@/session/completed-reply"
import { timelineMessageOrderKey } from "@/timeline/order"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { MessageStore } from "@/session/message-store"
import { MessageTable } from "@/session/session.sql"
import { Database } from "@/storage/db"
import type { Message } from "@/session/message"
import { markPendingDeliveryIfTurnInFlight } from "@/session/prompt/parts"
import { SessionPromptState } from "@/session/prompt/state"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

const { partitionPendingDelivery, currentUnacceptedInputBatch } = SessionLoop.TestHooks

function user(id: string, pendingDelivery?: boolean): Message.WithParts {
  return { info: { id, role: "user", ...(pendingDelivery ? { pendingDelivery } : {}) } as Message.Info, parts: [] }
}

function assistant(id: string, parentID: string): Message.WithParts {
  return { info: { id, role: "assistant", parentID } as Message.Info, parts: [] }
}

const ids = (messages: Message.WithParts[]) => messages.map((message) => message.info.id)

describe("partitionPendingDelivery", () => {
  test("a resumed turn owns its delivered batch through the last step without an attached caller", () => {
    const history = [user("source"), assistant("tool", "source"), user("queued", true)]
    const callbacks = new Set(["queued"])
    const active = ["source"]
    expect(ids(partitionPendingDelivery(history, callbacks, active).visible)).toEqual(["source", "tool"])
    history.push(assistant("final", "source"))
    expect(ids(partitionPendingDelivery(history, callbacks, active).visible)).toEqual(["source", "tool", "final"])
    const next = partitionPendingDelivery(history, callbacks)
    expect(ids(next.deliver)).toEqual(["queued"])
    expect(currentUnacceptedInputBatch(next.visible, history[2]!.info as Message.User, next.deliver)).toEqual(["queued"])
  })

  test("a queued arrival stays out of the prompt while a delivered target is being answered", () => {
    const history = [
      user("u1"),
      assistant("a1", "u1"),
      user("u2"),
      assistant("a2", "u2"),
      user("u3-queued", true),
      assistant("a3", "u2"),
    ]

    const { visible } = partitionPendingDelivery(history, new Set(["u2", "u3-queued"]))

    // The Turn's own work stays visible — hiding it is what froze the prompt.
    expect(ids(visible)).toEqual(["u1", "a1", "u2", "a2", "a3"])
  })

  test("the prompt grows as the Turn produces work, so the context cannot freeze", () => {
    const base = [user("u1"), user("u2-queued", true)]
    const targets = new Set(["u1", "u2-queued"])
    const afterOne = partitionPendingDelivery([...base, assistant("a1", "u1")], targets)
    const afterTwo = partitionPendingDelivery([...base, assistant("a1", "u1"), assistant("a2", "u1")], targets)

    expect(ids(afterOne.visible)).toEqual(["u1", "a1"])
    expect(ids(afterTwo.visible)).toEqual(["u1", "a1", "a2"])
    expect(afterTwo.visible.length).toBeGreaterThan(afterOne.visible.length)
  })

  test("delivers every queued Message once no delivered target is in flight", () => {
    const history = [user("u1"), assistant("a1", "u1"), user("u2-queued", true), user("u3-queued", true)]

    const { visible, deliver } = partitionPendingDelivery(history, new Set(["u2-queued", "u3-queued"]))

    expect(ids(visible)).toEqual(["u1", "a1", "u2-queued", "u3-queued"])
    expect(ids(deliver)).toEqual(["u2-queued", "u3-queued"])
  })

  test("delivers queued Messages when nothing is attached at all", () => {
    const history = [user("u1"), assistant("a1", "u1"), user("u2-queued", true)]

    const { visible, deliver } = partitionPendingDelivery(history, new Set())

    expect(ids(visible)).toEqual(["u1", "a1", "u2-queued"])
    expect(ids(deliver)).toEqual(["u2-queued"])
  })

  test("a history with no queued Messages passes through untouched", () => {
    const history = [user("u1"), assistant("a1", "u1"), assistant("a2", "u1")]

    const { visible } = partitionPendingDelivery(history, new Set(["u1"]))

    expect(visible).toBe(history)
  })
})

describe("current input admission batch", () => {
  function admitted(history: Message.WithParts[], targets: string[] = []) {
    const { visible, deliver } = partitionPendingDelivery(history, new Set(targets))
    const lastUser = visible.findLast((message) => message.info.role === "user")!.info as Message.User
    return currentUnacceptedInputBatch(visible, lastUser, deliver)
  }

  test("accepts the moved participant and queued control as one ordered batch", () => {
    expect(
      admitted([user("previous"), assistant("reply", "previous"), user("participant"), user("control", true)]),
    ).toEqual(["participant", "control"])
  })

  test("accepts queued input before the previous final reply and new input after it", () => {
    expect(admitted([user("previous"), user("queued", true), assistant("reply", "previous"), user("new")])).toEqual([
      "queued",
      "new",
    ])
  })

  test("preserves timeline order for interleaved input kinds", () => {
    expect(
      admitted([
        user("previous"),
        user("queued-one", true),
        assistant("reply", "previous"),
        user("new-one"),
        user("queued-two", true),
        user("new-two"),
      ]),
    ).toEqual(["queued-one", "new-one", "queued-two", "new-two"])
  })

  test("accepts concurrent first inputs in the same Session", () => {
    expect(admitted([user("first"), user("second"), user("third", true)])).toEqual(["first", "second", "third"])
  })

  test("accepts the next input after completed history", () => {
    expect(admitted([user("previous"), assistant("reply", "previous"), user("next")])).toEqual(["next"])
  })

  test("retries the exact failed admission batch for an attached peer", () => {
    const failed = assistant("failed", "tail")
    failed.info = {
      ...failed.info,
      role: "assistant",
      parentID: "tail",
      acceptedInputMessageIDs: ["participant", "tail"],
      finish: "error",
      time: { created: 1, completed: 2 },
    } as Message.Assistant
    expect(
      SessionLoop.TestHooks.failedAcceptedInputBatch(
        [user("participant"), user("tail"), failed],
        new Set(["participant"]),
        "tail",
      ),
    ).toEqual(["participant", "tail"])
  })
})

describe("markPendingDeliveryIfTurnInFlight", () => {
  afterEach(async () => {
    await Instance.disposeAll()
    await resetMemoryDatabase()
  })

  function userInfo(sessionID: string): Message.User {
    return {
      id: Identifier.ascending("message"),
      role: "user",
      sessionID,
      author: "operator",
      time: { created: Date.now() },
      agent: "conversation",
      model: { providerID: "test", modelID: "test" },
    }
  }

  test.each(["earlier", "later"])("retry and wake use stored order for a same-time %s input", async position => {
    const later = position === "later"
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Recovered turn" })
      const now = Date.now()
      const first = await Session.updateMessage({ ...userInfo(sessionID), time: { created: now - 1 } })
      const [low, high] = ["msg_\uE000", "msg_\u{10000}"]
      const failed: Message.Assistant = {
        id: later ? low : high, sessionID, author: "chat", agent: "chat", role: "assistant",
        parentID: first.id, acceptedInputMessageIDs: [first.id], providerID: "test", modelID: "test",
        path: { cwd: project.path, root: project.path }, time: { created: now, completed: now + 1 },
        cost: 0, tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        finish: "error",
      }
      await Session.persistMessage({ info: failed, parts: [] })
      // Historical imports can retain equal creation times. New appends advance the clock.
      const { author, agent, model } = userInfo(sessionID)
      const data = { role: "user" as const, author, agent, model, time: { created: now } }
      Database.immediateTransaction(db => db.insert(MessageTable).values({
        id: later ? high : low, session_id: sessionID, time_created: now, time_updated: now, data,
      }).run())
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const history = await Session.messages({ sessionID })
      expect(history.map(row => row.info.id)).toEqual([first.id, low, high])
      const afterOrderKey = timelineMessageOrderKey({ info: failed })
      expect({
        newInput: MessageStore.hasUserMessageAfter(sessionID, afterOrderKey),
        supersededFailure: advancedFailedReplyID(sessionID, first.id),
      }).toEqual({ newInput: later, supersededFailure: later ? failed.id : undefined })
      if (later) {
        const controller = new AbortController()
        const deadline = setTimeout(() => controller.abort(), 2_000)
        try {
          await SessionLoop.TestHooks.waitForUserMessage({ sessionID, afterOrderKey, abort: controller.signal })
          expect(controller.signal.aborted ? "timeout" : "ready").toBe("ready")
        } finally {
          clearTimeout(deadline)
        }
      }
    } })
  }, 60_000)

  test("standby and snapshots agree on local queued inputs across long history and reopen", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Long conversation" })
      const other = await Session.create({ kind: "assistant", title: "Independent conversation" })
      const queue = async (sessionID: string, copied = false) => {
        const info = userInfo(sessionID)
        await Session.persistMessage({
          info: { ...info, pendingDelivery: true, ...(copied ? { copySources: [] } : {}) }, parts: [],
        })
      }
      const read = async (id: string) => [
        MessageStore.hasPendingInput(id), (await SessionHarnessDriver.open(id).snapshot()).pendingDirectMessageCount,
      ]
      await queue(other.id)
      const created = Date.now() - 10_000
      Database.immediateTransaction(db => {
        for (let page = 0; page < 32; page++) {
          db.insert(MessageTable).values(Array.from({ length: 64 }, (_, index) => {
            const { id, sessionID, ...info } = userInfo(session.id)
            const time = created + page * 64 + index
            return { id, session_id: sessionID, time_created: time, time_updated: time, data: { ...info, time: { created: time } } }
          })).run()
        }
      })
      await queue(session.id, true)
      expect(await read(session.id)).toEqual([false, 0])
      await queue(session.id)
      await queue(session.id)
      await queue(session.id, true)
      expect(await read(session.id)).toEqual([true, 2])
      await Database.awaitEffectIdle(10_000)
      Database.close()
      expect(await read(session.id)).toEqual([true, 2])
      expect(await read(other.id)).toEqual([true, 1])
    } })
  }, 60_000)

  test("queues a Message persisted while the Session is answering an earlier one", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "root", title: "pending delivery write side" })
        const abort = SessionPromptState.start(session.id)
        const attached = SessionPromptState.attach(session.id, undefined, "reply", "msg_earlier-target")
        attached.catch(() => undefined)
        try {
          const info = userInfo(session.id)
          markPendingDeliveryIfTurnInFlight(info)
          expect(info.pendingDelivery).toBe(true)
        } finally {
          await SessionPromptState.finish(session.id, abort ?? undefined)
        }
      },
    })
  })

  test("preserves the authored identity on an idle Session", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "root", title: "pending delivery idle side" })
        const info = userInfo(session.id)
        markPendingDeliveryIfTurnInFlight(info)
        expect(info).toMatchObject({ role: "user", sessionID: session.id, author: "operator", agent: "conversation" })
      },
    })
  })
})
