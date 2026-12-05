import { describe, expect, test } from "bun:test"
import {
  conversationHistoryBefore,
  conversationHistoryState,
  conversationHistoryWindow,
} from "../src/conversation/history-window"
import { timelineOrderKey } from "../src/timeline/order"

function message(index: number, time = 1000 + index) {
  const id = `msg_${String(index).padStart(3, "0")}`
  return {
    info: { id, sessionID: index < 3 ? "primary" : "member", time: { created: time } },
    orderKey: timelineOrderKey({ domain: "message", time, id }),
  }
}

describe("conversation history coverage", () => {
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

  test("real before pages fill the complete protected-window gap and reach the terminal boundary", () => {
    const transcript = Array.from({ length: 32 }, (_, index) => message(index))
    const returned = [...transcript.slice(0, 3), ...transcript.slice(29)]
    let history = conversationHistoryState(transcript, returned, 3)
    const loaded = new Map(returned.map((item) => [item.info.id, item]))
    const pages: string[][] = []
    while (history.hasMore) {
      const page = conversationHistoryBefore(transcript, {
        before: history.oldestTimestamp!,
        beforeOrderKey: history.oldestOrderKey!,
        beforeID: history.oldestMessageID!,
        limit: 10,
      })
      pages.push(page.transcript.map((item) => item.info.id))
      for (const item of page.transcript) loaded.set(item.info.id, item)
      history = page.history
    }
    expect(pages.map((page) => [page[0], page.at(-1), page.length])).toEqual([
      ["msg_019", "msg_028", 10],
      ["msg_009", "msg_018", 10],
      ["msg_000", "msg_008", 9],
    ])
    expect([...loaded.keys()].sort()).toEqual(transcript.map((item) => item.info.id))
    expect(history).toEqual({
      oldestTimestamp: 1000,
      oldestOrderKey: transcript[0]!.orderKey,
      oldestMessageID: "msg_000",
      hasMore: false,
      limit: 10,
    })
  })

  test("equal timestamps advance by canonical message order across a protected gap", () => {
    const transcript = Array.from({ length: 5 }, (_, index) => message(index, 2000))
    const history = conversationHistoryState(transcript, [transcript[0]!, transcript[4]!], 1)
    const page = conversationHistoryBefore(transcript, {
      before: history.oldestTimestamp!,
      beforeOrderKey: history.oldestOrderKey!,
      limit: 2,
    })
    expect(history.oldestMessageID).toBe("msg_004")
    expect(page.transcript.map((item) => item.info.id)).toEqual(["msg_002", "msg_003"])
    expect(page.history).toMatchObject({ oldestMessageID: "msg_002", oldestTimestamp: 2000, hasMore: true })
  })

  test("contiguous, complete and empty windows expose their exact current history state", () => {
    const transcript = [message(0), message(1), message(2)]
    const tail = conversationHistoryWindow([...transcript].reverse(), { tailLimit: 2 })
    expect(tail.transcript.map((item) => item.info.id)).toEqual(["msg_001", "msg_002"])
    expect(tail.history).toMatchObject({ oldestMessageID: "msg_001", hasMore: true, limit: 2 })
    expect(conversationHistoryWindow(transcript, { tailLimit: 8 }).history).toMatchObject({
      oldestMessageID: "msg_000",
      hasMore: false,
      limit: 8,
    })
    expect(conversationHistoryWindow([], { tailLimit: 8 })).toEqual({
      transcript: [],
      history: { oldestTimestamp: null, oldestOrderKey: null, oldestMessageID: null, hasMore: false, limit: 8 },
    })
  })
})
