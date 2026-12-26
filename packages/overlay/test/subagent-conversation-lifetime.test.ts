import { expect, test } from "bun:test"
import {
  createSubagentTranscriptRefreshController, mergeSubagentConversation,
  createSubagentConversationLiveProjection, reconcileSubagentConversationLive, observeSubagentConversationLiveEvent,
  type SubagentConversationTranscript,
} from "../src/services/subagent-conversation"
import { testMessageOrderKey } from "./fixtures/timeline-order"

function snapshot(index: number): SubagentConversationTranscript {
  const messageID = "msg_" + index
  return {
    sessionID: "ses_one", targetKey: "one", transcriptMode: "snapshot", liveEpoch: 1,
    lastLiveSequence: index, removedMessageIDs: [], messages: [{
      sessionID: "ses_one", agentID: "worker", stage: "work", time: index,
      orderKey: testMessageOrderKey(messageID, index), messageID, info: {}, parts: [],
    }],
  }
}

test("one thousand authoritative snapshots retain only the displaced membership window", () => {
  let current = snapshot(1)
  for (let i = 2; i <= 1001; i++) current = mergeSubagentConversation(current, snapshot(i))
  expect(current.removedMessageIDs).toEqual(["msg_1000"])
  expect(current.messages.map(row => row.messageID)).toEqual(["msg_1001"])
  expect(current.lastLiveSequence).toBe(1001)
})

test("a synchronous refresh exception releases its occurrence for a trailing read", async () => {
  const recovered = Promise.withResolvers<number>()
  let count = 0
  const controller = createSubagentTranscriptRefreshController(() => {
    if (++count === 1) {
      controller.invalidate("one")
      throw new Error("interrupted")
    }
    recovered.resolve(count)
  }, 0)
  try {
    controller.observe("one", "1")
    controller.invalidate("one")
    expect(await recovered.promise).toBe(2)
  } finally { controller.dispose() }
})

test("a retired message stays covered after the exclusion window advances", () => {
  const observed = createSubagentConversationLiveProjection("ses_one")
  const latest = reconcileSubagentConversationLive(snapshot(1001), observed, observed)
  const event = {
    type: "message.updated", live_epoch: 1, live_sequence: 4,
    properties: { info: { sessionID: "ses_one", id: "msg_4" } },
  }
  const covered = observeSubagentConversationLiveEvent(latest, event)
  expect(covered).toBe(latest)
  const next = observeSubagentConversationLiveEvent(covered, { ...event, live_sequence: 1002 })
  expect(next.messageInfos.msg_4).toEqual(event.properties.info)
})
