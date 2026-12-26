import type { QuestionInteraction } from "../src/utils/question-interaction"
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { parseEventReplay } from "../src/services/conversation"
import { olderCursor, parseHistoryState } from "../src/services/conversation-history-path"
import { markSelectedLiveEventConsumed, resetSelectedLiveCursor, selectedLiveReplayQuery } from "../src/services/selected-stream-cursor"
import { applyEvent, ingestPersistedConversationMessage, resetWriter, rewindConversationTree,
  validateConversationBoardInteractions } from "../src/services/tree-writer"
import { flushBufferedPartDeltas } from "../src/services/tree/deltas"
import { runningReviews, sessions, terminalReviewOrderKeys } from "../src/services/tree/indexes"
import { cardTreeStore, setCardTreeStore } from "../src/store/card-tree"
import { interactionToCardSeeds } from "../src/utils/interaction"
import { testEventOrderKey, testInteractionOrderKey, testMessageOrderKey, testPartOrderKey,
  testSessionOrderKey } from "./fixtures/timeline-order"

const frame = globalThis.requestAnimationFrame
const cancel = globalThis.cancelAnimationFrame
beforeAll(() => {
  globalThis.requestAnimationFrame = (callback) => Number(setTimeout(() => callback(performance.now()), 0))
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
})
afterAll(() => {
  globalThis.requestAnimationFrame = frame
  globalThis.cancelAnimationFrame = cancel
})
afterEach(() => {
  resetWriter()
  resetSelectedLiveCursor()
})

test("history accepts complete cursors including zero and explicit page exhaustion", () => {
  const key = testMessageOrderKey("msg_1", 1)
  const history = { oldestTimestamp: 0, oldestOrderKey: key, oldestMessageID: "msg_1", limit: 8, hasMore: true }
  expect(olderCursor(history)).toEqual({ before: 0, beforeOrderKey: key, beforeID: "msg_1" })
  const exhausted = { oldestTimestamp: null, oldestOrderKey: null, oldestMessageID: null, hasMore: false, limit: 8 }
  expect(parseHistoryState(exhausted)).toEqual(exhausted)
  for (const invalid of [{ hasMore: "true" }, { limit: true }, { limit: 1.1 }, { limit: 0 }, { oldestTimestamp: "123" },
    { oldestTimestamp: false }, { oldestMessageID: true }, { oldestTimestamp: null }, { oldestOrderKey: null }, { oldestOrderKey: "123" },
    { oldestTimestamp: Number.MAX_SAFE_INTEGER + 1 }])
    expect(() => parseHistoryState({ ...history, ...invalid })).toThrow(/history/)
})

test("replay distinguishes filtered exhaustion and pending pages from malformed bounds", () => {
  const page = { cursor: 0, latestSequence: 3, complete: false, sinceTimestamp: 0, limit: 2 }
  expect(parseEventReplay(page)).toEqual(page)
  const final = { ...page, complete: true, cursor: 2 }
  expect(parseEventReplay(final)).toEqual(final)
  for (const invalid of [{ cursor: "0" }, { cursor: 3 }, { cursor: 4 }, { latestSequence: false }, { sinceTimestamp: "1" },
    { limit: true }, { limit: 2.1 }, { complete: "false" }, { sinceTimestamp: Infinity }, { latestSequence: 2 ** 53 }])
    expect(() => parseEventReplay({ ...page, ...invalid })).toThrow(/eventReplay/)
})

test("live reconnect keeps one monotone sequence per epoch until explicit selection reset", () => {
  const mark = (live_sequence: number, live_epoch: number) => markSelectedLiveEventConsumed({ live_sequence, live_epoch })
  resetSelectedLiveCursor()
  expect(selectedLiveReplayQuery()).toEqual({ after_live: "0" })
  mark(987, 4)
  mark(17, 4)
  expect(selectedLiveReplayQuery()).toEqual({ after_live: "987", after_live_epoch: "4" })
  mark(2, 5)
  mark(999, 4)
  mark(3.5, 5)
  markSelectedLiveEventConsumed({ live_sequence: 70 })
  expect(selectedLiveReplayQuery()).toEqual({ after_live: "2", after_live_epoch: "5" })
  mark(3, 5)
  expect(selectedLiveReplayQuery()).toEqual({ after_live: "3", after_live_epoch: "5" })
  resetSelectedLiveCursor()
  mark(1, 2)
  expect(selectedLiveReplayQuery()).toEqual({ after_live: "1", after_live_epoch: "2" })
})

test("pending and resolved interactions validate the original identity, time and order domain", () => {
  const pending: QuestionInteraction = {
    type: "question", status: "pending", id: "q", time: { created: 2 }, orderKey: testInteractionOrderKey("q", 2),
    sessionID: "ses_wave63", directory: "/project",
    payload: { questions: [{ header: "Review", question: "Continue?", options: [{ value: "yes", label: "Yes", description: "Proceed" }] }] },
  }
  expect(interactionToCardSeeds(pending)[0].info).toEqual({
    id: "ctx:interaction:q", orderKey: pending.orderKey, role: "system", time: { created: 2 },
  })
  const expired = { ...pending, status: "expired" as const, responseOrderKey: testInteractionOrderKey("q", 3),
    time: { created: 2, resolved: 3 }, response: { origin: "deadline" } }
  expect(interactionToCardSeeds(expired).map(({ info }) => [info.id, info.time.created])).toEqual([
    ["ctx:interaction:q:request", 2], ["ctx:interaction:q:response", 3],
  ])
  for (const item of [{ ...pending, id: undefined }, { ...pending, type: "other" }, { ...pending, time: {} },
    { ...pending, time: { created: "2" } }, { ...pending, orderKey: testPartOrderKey("q", 2) },
    { ...expired, time: { created: 2 } }, { ...expired, response: { origin: "other" } }])
    expect(() => validateConversationBoardInteractions(null, [item as QuestionInteraction])).toThrow(/interaction|question/)
})

const sessionID = "ses_wave63"
const messageID = "msg_owner"
const partID = "prt_wave63"
function seedPart() {
  ingestPersistedConversationMessage({
    info: { id: messageID, sessionID, role: "user", author: "user", agent: "mission", channel: "mission",
      model: { providerID: "local", modelID: "mission" }, resolvedRole: "user", agentID: "mission", sessionAgentID: "mission", originSource: "mission.operator",
      time: { created: 100 }, orderKey: testMessageOrderKey(messageID, 100) },
    parts: [{ id: partID, messageID, sessionID, orderKey: testPartOrderKey(partID, 101), type: "text", text: "one" }],
  })
  return sessions.get(sessionID)!.partIndex.get(partID)!
}
const delta = { type: "message.part.delta", properties: { messageID, sessionID, partID, field: "text", partType: "text", value: "two" } }

test("coalesced complete values resolve the exact indexed message and type twice", () => {
  const { cardID, index } = seedPart()
  for (const change of [{ messageID: "msg_other" }, { partType: "reasoning" }])
    expect(() => applyEvent({ ...delta, properties: { ...delta.properties, ...change } })).toThrow("owner/type mismatch")
  applyEvent(delta)
  const final = { ...delta, properties: { ...delta.properties, value: "three" } }
  applyEvent(final)
  final.properties.value = "subsequent input"
  flushBufferedPartDeltas()
  expect(cardTreeStore.cards[cardID].parts[index]).toMatchObject({ id: partID, messageID, text: "three" })
  applyEvent(delta)
  setCardTreeStore("cards", cardID, "parts", index, { messageID: "msg_moved" })
  expect(() => flushBufferedPartDeltas()).toThrow("owner/type mismatch")
  expect(cardTreeStore.cards[cardID].parts[index]).toMatchObject({ messageID: "msg_moved", text: "three" })
})

const reviewID = "integrity:" + sessionID
const agentID = "integrity"
const review = (action: string, time: number, fields: Record<string, unknown>) => {
  const type = "review.stream." + action
  return { type, orderKey: testEventOrderKey(type, time), emittedAt: time,
    properties: { taskID: "tsk_review", reviewID, phase: "integrity", agentID, ...fields } }
}
const chunk = (time: number, delta: string, attempt = 1) => review("chunk", time, { attempt, kind: "reasoning", delta })
const card = () => cardTreeStore.cards["integrity:session:" + sessionID]
const reasoning = () => card().parts.flatMap((part) => part.type === "reasoning" ? [part.text] : [])
test("review chunks preserve order, numeric retries, terminal tombstones and subsequent occurrences", () => {
  applyEvent(review("started", 10, { sessionID }))
  applyEvent(review("progress", 11, { attempt: 1, elapsedMs: 1 }))
  const first = chunk(12, "hi")
  applyEvent(first)
  applyEvent(first)
  expect(reasoning()).toEqual(["hi"])
  expect(runningReviews.get(reviewID)).toMatchObject({ attempt: 1, orderKey: first.orderKey, lastChunk: { orderKey: first.orderKey, attempt: 1 } })
  applyEvent(chunk(13, "!"))
  applyEvent(first)
  applyEvent(review("progress", 14, { attempt: 2, elapsedMs: 4 }))
  applyEvent(chunk(15, "late", 1))
  applyEvent(chunk(16, "again", 2))
  expect(card().reviewStream).toMatchObject({ phase: "integrity", attempt: 2 })
  expect(reasoning()).toEqual(["hi!", "again"])
  const terminal = testSessionOrderKey(sessionID, 17)
  applyEvent({ type: "agent.execution.lifecycle", orderKey: terminal, emittedAt: 18, properties: {
    sessionID, inputMessageID: "msg_review", agentID, sessionAgentID: agentID, channel: "integrity",
    resolvedRole: agentID, status: { type: "terminal", reason: "completed" },
  } })
  applyEvent(chunk(19, "late", 2))
  expect(terminalReviewOrderKeys.get(reviewID)).toBe(terminal)
  expect(reasoning()).toEqual(["hi!", "again"])
  applyEvent(review("started", 20, { sessionID }))
  applyEvent(chunk(21, "new"))
  expect(runningReviews.get(reviewID)).toMatchObject({ startedAt: 20, attempt: 1 })
  expect(reasoning()).toEqual(["hi!", "again", "new"])
})

test("a first chunk reconstructs once and a rewind retires that occurrence", () => {
  applyEvent(chunk(120, "resumed", 2))
  applyEvent(chunk(120, "resumed", 2))
  expect(reasoning()).toEqual(["resumed"])
  rewindConversationTree(100)
  applyEvent(chunk(110, "replayed", 2))
  expect(runningReviews.get(reviewID)).toMatchObject({ startedAt: 110, attempt: 2 })
  expect(reasoning()).toEqual(["replayed"])
})
