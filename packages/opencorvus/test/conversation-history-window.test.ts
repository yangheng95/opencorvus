import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { conversationHistoryBoundary, conversationHistoryState } from "../src/conversation/history-window"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { MessageStore } from "../src/session/message-store"
import { MessageTable, PartTable } from "../src/session/session.sql"
import { Database } from "../src/storage/db"
import { timelineOrderKey } from "../src/timeline/order"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

function message(index: number, time = 1000 + index) {
  const id = `msg_${String(index).padStart(3, "0")}`
  return {
    info: { id, sessionID: index < 3 ? "primary" : "member", time: { created: time } },
    orderKey: timelineOrderKey({ domain: "message", time, id }),
  }
}

async function persist(directory: string, transcript: ReturnType<typeof message>[]) {
  return Instance.provide({ directory, fn: async () => {
    const primary = await Session.create({ kind: "assistant", title: "Primary" })
    const member = await Session.create({ kind: "assistant", title: "Member", parentID: primary.id })
    Database.immediateTransaction(db => {
      db.insert(MessageTable).values(transcript.map(({ info, orderKey }) => ({
        id: info.id,
        session_id: info.sessionID === "primary" ? primary.id : member.id,
        time_created: info.time.created,
        time_updated: info.time.created,
        data: {
          role: "user" as const, author: "user" as const, agent: "chat", time: info.time, orderKey,
          model: { providerID: "test", modelID: "test" },
        },
      }))).run()
    })
    return [primary.id, member.id]
  } })
}

describe("conversation history coverage", () => {
  for (const kind of ["single", "selected", "page"] as const) {
    test(`${kind} history reads the message and parts from one revision across a peer commit`, async () => {
      await using project = await memoryDirectory()
      const [sessionID] = await persist(project.path, [message(0)])
      const messageID = "msg_000"
      Database.immediateTransaction(db => db.insert(PartTable).values({
        id: "prt_revision", message_id: messageID, time_created: 1100,
        data: { type: "text", text: "Before" },
      }).run())
      const read = async () => {
        const row = kind === "single" ? await MessageStore.get({ sessionID: sessionID!, messageID })
          : kind === "selected" ? (await MessageStore.byIDs({ sessionID: sessionID!, messageIDs: [messageID] }))[0]!
          : (await MessageStore.pageAcrossSessions({ sessionIDs: [sessionID!], limit: 1 })).messages[0]!
        return [row.info.agent, row.parts.map(part => part.type === "text" ? part.text : part.type)]
      }
      const peer = new SQLite(Database.Path(), { readwrite: true })
      try {
        const client = Database.Client().$client
        const prepare = client.prepare.bind(client)
        let written = false
        // Let a real second connection commit between header and part reads.
        using hook = spyOn(client, "prepare").mockImplementation((query, ...args) => {
          if (!written && query.includes('from "part"')) {
            written = true
            peer.transaction(() => {
              peer.run("UPDATE message SET data=json_set(data,'$.agent','review') WHERE id=?", [messageID])
              peer.run("UPDATE part SET data=json_set(data,'$.text','After') WHERE message_id=?", [messageID])
            })()
          }
          return prepare(query, ...args)
        })
        expect([await read(), await read()]).toEqual([["chat", ["Before"]], ["review", ["After"]]])
      } finally {
        peer.close()
      }
    })
  }

  test("protected primary messages leave a reachable boundary for middle member history", () => {
    const transcript = Array.from({ length: 32 }, (_, index) => message(index))
    const returned = [...transcript.slice(0, 3), ...transcript.slice(29)]
    expect(conversationHistoryState(transcript, returned, 3)).toEqual({
      oldestTimestamp: 1029,
      oldestOrderKey: transcript[29]!.orderKey,
      oldestMessageID: "msg_029",
      hasMore: true,
      limit: 3,
    })
  })

  test("real before pages fill the complete protected-window gap and reach the terminal boundary", async () => {
    await using project = await memoryDirectory()
    const transcript = Array.from({ length: 32 }, (_, index) => message(index))
    const sessionIDs = await persist(project.path, transcript)
    const returned = [...transcript.slice(0, 3), ...transcript.slice(29)]
    let history = conversationHistoryState(transcript, returned, 3)
    const loaded = new Set(returned.map((item) => item.info.id))
    const pages: string[][] = []
    while (history.hasMore) {
      const { messages, hasMore } = await MessageStore.pageAcrossSessions({
        sessionIDs, before: { timeCreated: history.oldestTimestamp!, id: history.oldestMessageID! }, limit: 10,
      })
      pages.push(messages.map((item) => item.info.id))
      for (const item of messages) loaded.add(item.info.id)
      history = conversationHistoryBoundary(messages[0], hasMore, 10)
    }
    expect(pages.map((page) => [page[0], page.at(-1), page.length])).toEqual([
      ["msg_019", "msg_028", 10],
      ["msg_009", "msg_018", 10],
      ["msg_000", "msg_008", 9],
    ])
    expect([...loaded].sort()).toEqual(transcript.map((item) => item.info.id))
    expect(history).toEqual({
      oldestTimestamp: 1000,
      oldestOrderKey: transcript[0]!.orderKey,
      oldestMessageID: "msg_000",
      hasMore: false,
      limit: 10,
    })
  })

  test("selected history rejoins the tail page with its persisted part positions", async () => {
    await using project = await memoryDirectory()
    const transcript = [message(0, 2000), message(1, 2000), message(2, 2000)]
    const [sessionID] = await persist(project.path, transcript)
    Database.immediateTransaction(db => {
      for (const { info } of transcript) {
        db.insert(PartTable).values(["b", "a"].map(suffix => ({
          id: `prt_${info.id}_${suffix}`, message_id: info.id, time_created: 2100,
          data: { type: "text" as const, text: `${info.id} ${suffix}` },
        }))).run()
      }
    })
    await Database.awaitEffectIdle(10_000)
    Database.close()
    const page = await MessageStore.pageAcrossSessions({ sessionIDs: [sessionID!], limit: 1 })
    const earlier = await MessageStore.byIDs({
      sessionID: sessionID!, messageIDs: ["msg_001", "msg_000", "msg_001"],
      partIDs: ["prt_msg_001_b", "prt_msg_000_a"],
    })
    page.messages.unshift(...earlier)
    const positions = page.messages.flatMap(m => m.parts.map(p => [m.info.id, p.orderKey]))
    expect(positions).toEqual(["000_a", "001_b", "002_a", "002_b"].map(key => [
      `msg_${key.slice(0, 3)}`, timelineOrderKey({ domain: "part", time: 2100, id: `prt_msg_${key}` }),
    ]))
  })

  test("equal timestamps advance by canonical message order across a protected gap", async () => {
    await using project = await memoryDirectory()
    const transcript = Array.from({ length: 5 }, (_, index) => message(index, 2000))
    const sessionIDs = await persist(project.path, transcript)
    const history = conversationHistoryState(transcript, [transcript[0]!, transcript[4]!], 1)
    const { messages, hasMore } = await MessageStore.pageAcrossSessions({
      sessionIDs, before: { timeCreated: history.oldestTimestamp!, id: history.oldestMessageID! }, limit: 2,
    })
    expect(history.oldestMessageID).toBe("msg_004")
    expect(messages.map((item) => item.info.id)).toEqual(["msg_002", "msg_003"])
    expect(conversationHistoryBoundary(messages[0], hasMore, 2)).toMatchObject({
      oldestMessageID: "msg_002", oldestTimestamp: 2000, hasMore: true,
    })
  })

  test("contiguous, exact and empty windows expose their current history state", async () => {
    await using project = await memoryDirectory()
    const sessionIDs = await persist(project.path, [message(2), message(1), message(0)])
    const tail = await MessageStore.pageAcrossSessions({ sessionIDs, limit: 2 })
    expect(tail.messages.map((item) => item.info.id)).toEqual(["msg_001", "msg_002"])
    expect(tail.hasMore).toBe(true)
    const exact = await MessageStore.pageAcrossSessions({ sessionIDs, limit: 3 })
    expect(conversationHistoryBoundary(exact.messages[0], exact.hasMore, 3)).toMatchObject({
      oldestMessageID: "msg_000", hasMore: false, limit: 3,
    })
    const empty = await MessageStore.pageAcrossSessions({ sessionIDs, limit: 8, beforeOrAt: 999 })
    expect(empty).toEqual({ messages: [], hasMore: false })
    expect(conversationHistoryBoundary(empty.messages[0], empty.hasMore, 8)).toEqual({
      oldestTimestamp: null, oldestOrderKey: null, oldestMessageID: null, hasMore: false, limit: 8,
    })
  })
})
