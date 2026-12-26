import { usageTokens } from "./fixtures/tokens"
import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { cardTreeStore } from "../src/store/card-tree"
import { applyEvent, deferConversationTreeProjection, hydrateConversationView, ingestPersistedConversationMessage, resetWriter } from "../src/services/tree-writer"
import { loadLocale } from "../src/utils/i18n"

beforeAll(async () => {
  if (typeof globalThis.requestAnimationFrame !== "function") {
    ;(globalThis as { requestAnimationFrame?: (cb: FrameRequestCallback) => number }).requestAnimationFrame = (cb) => {
      cb(0)
      return 0
    }
  }
  await loadLocale("en-US")
})

const SESSION_ID = "ses_aborted_turn_contract"
const USER_1_ID = "msg_0001_user"
const ASST_1_ID = "msg_0002_assistant"
const USER_2_ID = "msg_0003_user"
const ASST_2_ID = "msg_0004_assistant"
const ABORT_REASON = "Operator stopped the active Mission from the composer"

function msgOrderKey(time: number, id: string): string {
  return `v1:${String(time).padStart(16, "0")}:0000000000000030:0000000000000000:message:${id}`
}

function partOrderKey(time: number, id: string): string {
  return `v1:${String(time).padStart(16, "0")}:0000000000000031:0000000000000000:part:${id}`
}

function sessionOrderKey(time: number, id: string): string {
  return `v1:${String(time).padStart(16, "0")}:0000000000000010:0000000000000000:session:${id}`
}

function userMessage(id: string, time: number, partID: string, text: string) {
  const orderKey = msgOrderKey(time, id)
  return {
    info: {
      id,
      sessionID: SESSION_ID,
      role: "user" as const,
      model: { providerID: "openai", modelID: "gpt-6.1-sol" },
      author: "user",
      agent: "mission",
      channel: "mission",
      resolvedRole: "user",
      agentID: "mission",
      sessionAgentID: "mission",
      originSource: "mission.operator",
      time: { created: time },
      orderKey,
    },
    parts: [
      {
        id: partID,
        sessionID: SESSION_ID,
        messageID: id,
        orderKey: partOrderKey(time + 1, partID),
        type: "text" as const,
        text,
      },
    ],
  }
}

function abortedAssistantInfo(completedAt?: number) {
  const timeCreated = 1_797_066_822_374
  return {
    id: ASST_1_ID,
    sessionID: SESSION_ID,
    parentID: USER_1_ID,
    acceptedInputMessageIDs: [USER_1_ID],
    role: "assistant" as const,
    cost: 0, path: { cwd: "/project", root: "/project" }, tokens: usageTokens(),
    author: "mission",
    agent: "mission",
    channel: "mission",
    resolvedRole: "mission",
    agentID: "mission",
    sessionAgentID: "mission",
    originSource: "",
    modelID: "gpt-6.1-sol",
    providerID: "openai",
    time: completedAt ? { created: timeCreated, completed: completedAt } : { created: timeCreated },
    orderKey: msgOrderKey(timeCreated, ASST_1_ID),
    ...(completedAt
      ? {
          finish: "error",
          error: {
            name: "MessageAbortedError" as const,
            data: { message: ABORT_REASON },
          },
        }
      : {}),
  }
}

function resumedAssistantMessage() {
  const timeCreated = 1_797_066_828_666
  return {
    info: {
      id: ASST_2_ID,
      sessionID: SESSION_ID,
      parentID: USER_2_ID,
      acceptedInputMessageIDs: [USER_2_ID],
      role: "assistant" as const,
      cost: 0, path: { cwd: "/project", root: "/project" }, tokens: usageTokens(),
      author: "mission",
      agent: "mission",
      channel: "mission",
      resolvedRole: "mission",
      agentID: "mission",
      sessionAgentID: "mission",
      originSource: "",
      modelID: "gpt-6.1-sol",
      providerID: "openai",
      finish: "stop",
      time: { created: timeCreated, completed: 1_797_066_832_043 },
      orderKey: msgOrderKey(timeCreated, ASST_2_ID),
    },
    parts: [
      {
        id: "prt_0004_resumed",
        sessionID: SESSION_ID,
        messageID: ASST_2_ID,
        orderKey: partOrderKey(1_797_066_831_754, "prt_0004_resumed"),
        type: "text" as const,
        text: "MISSION_RESUMED_OK",
      },
    ],
  }
}

afterEach(() => {
  resetWriter({ cause: "test-cleanup" })
})

describe("tree-writer zero-part aborted assistant turn projection", () => {
  test("live events keep turn 1 and turn 2 user bubbles separate and preserve the aborted assistant card", () => {
    resetWriter({ cause: "test-live" })

    const user1 = userMessage(USER_1_ID, 1_797_066_822_164, "prt_0001_user", "First mission prompt")
    ingestPersistedConversationMessage(user1)

    // Assistant created empty before streaming starts (initially metadataOnly).
    const initialAsst1 = abortedAssistantInfo()
    ingestPersistedConversationMessage({ info: initialAsst1, parts: [] })

    // Operator stops turn 1 before any parts stream: message.updated carries MessageAbortedError,
    // followed by idle and terminal/aborted lifecycle events.
    const abortedAsst1 = abortedAssistantInfo(1_797_066_826_698)
    applyEvent({
      type: "message.updated",
      orderKey: abortedAsst1.orderKey,
      properties: { info: abortedAsst1 },
    })
    applyEvent({
      type: "agent.execution.lifecycle",
      orderKey: sessionOrderKey(1_797_066_822_164, USER_1_ID),
      emittedAt: 1_797_066_826_715,
      properties: {
        sessionID: SESSION_ID,
        inputMessageID: USER_1_ID,
        status: { type: "idle" },
        agentID: "mission",
        sessionAgentID: "mission",
        channel: "mission",
        resolvedRole: "mission",
      },
    })
    applyEvent({
      type: "agent.execution.lifecycle",
      orderKey: sessionOrderKey(1_797_066_822_164, USER_1_ID),
      emittedAt: 1_797_066_826_808,
      properties: {
        sessionID: SESSION_ID,
        inputMessageID: USER_1_ID,
        status: { type: "terminal", reason: "aborted", error: ABORT_REASON },
        agentID: "mission",
        sessionAgentID: "mission",
        channel: "mission",
        resolvedRole: "mission",
      },
    })

    // User sends turn 2 and assistant replies normally.
    const user2 = userMessage(USER_2_ID, 1_797_066_828_573, "prt_0003_user", "Second mission prompt")
    ingestPersistedConversationMessage(user2)
    const asst2 = resumedAssistantMessage()
    ingestPersistedConversationMessage(asst2)

    const expectedOrder = [
      `user:session:${SESSION_ID}:message:${USER_1_ID}`,
      `mission:session:${SESSION_ID}:message:${ASST_1_ID}`,
      `user:session:${SESSION_ID}:message:${USER_2_ID}`,
      `mission:session:${SESSION_ID}:message:${ASST_2_ID}`,
    ]
    expect(cardTreeStore.order).toEqual(expectedOrder)

    const abortedCard = cardTreeStore.cards[expectedOrder[1]]
    expect(abortedCard).toMatchObject({
      status: "completed",
      terminalReason: "aborted",
      errorReason: ABORT_REASON,
    })
    expect(abortedCard.messageFailures).toEqual([
      expect.objectContaining({
        messageID: ASST_1_ID,
        reason: ABORT_REASON,
        cancelled: true,
      }),
    ])
  })

  test("hydrateConversationView keeps the zero-part aborted assistant card visible between both user bubbles", () => {
    resetWriter({ cause: "test-hydrate" })

    const user1 = userMessage(USER_1_ID, 1_797_066_822_164, "prt_0001_user", "First mission prompt")
    const abortedAsst1 = { info: abortedAssistantInfo(1_797_066_826_698), parts: [] }
    const user2 = userMessage(USER_2_ID, 1_797_066_828_573, "prt_0003_user", "Second mission prompt")
    const asst2 = resumedAssistantMessage()

    const view = {
      topLevelSessionIDs: [SESSION_ID],
      topLevelExecutionIDs: [USER_1_ID, USER_2_ID],
      sessions: [
        {
          sessionID: SESSION_ID,
          agentID: "mission",
          orderKey: user1.info.orderKey,
          stage: "mission",
          messageIDs: [USER_1_ID, ASST_1_ID],
          firstMessageTime: user1.info.time.created,
          lastMessageTime: user1.info.time.created,
          firstObservedAt: user1.info.time.created,
          lastObservedAt: 1_797_066_826_808,
          status: "skipped" as const,
          activity: [],
          todos: [],
          todoUpdatedAt: 0,
          placement: "top_level" as const,
          lastDisplayMessageID: ASST_1_ID,
          executionID: USER_1_ID,
          inputMessageID: USER_1_ID,
          errorReason: ABORT_REASON,
        },
        {
          sessionID: SESSION_ID,
          agentID: "mission",
          orderKey: user2.info.orderKey,
          stage: "mission",
          messageIDs: [USER_2_ID, ASST_2_ID],
          firstMessageTime: user2.info.time.created,
          lastMessageTime: user2.info.time.created,
          firstObservedAt: user2.info.time.created,
          lastObservedAt: 1_797_066_832_117,
          status: "idle" as const,
          activity: asst2.parts,
          todos: [],
          todoUpdatedAt: 0,
          placement: "top_level" as const,
          lastDisplayMessageID: ASST_2_ID,
          executionID: USER_2_ID,
          inputMessageID: USER_2_ID,
        },
      ],
      messages: [
        {
          messageID: USER_1_ID,
          inputMessageID: USER_1_ID,
          orderKey: user1.info.orderKey,
          sessionID: SESSION_ID,
          sessionAgentID: "mission",
          agentID: "mission",
          stage: "user",
          time: user1.info.time.created,
          placement: "top_level" as const,
        },
        {
          messageID: ASST_1_ID,
          inputMessageID: USER_1_ID,
          orderKey: abortedAsst1.info.orderKey,
          sessionID: SESSION_ID,
          sessionAgentID: "mission",
          agentID: "mission",
          stage: "mission",
          time: abortedAsst1.info.time.created,
          placement: "top_level" as const,
        },
        {
          messageID: USER_2_ID,
          inputMessageID: USER_2_ID,
          orderKey: user2.info.orderKey,
          sessionID: SESSION_ID,
          sessionAgentID: "mission",
          agentID: "mission",
          stage: "user",
          time: user2.info.time.created,
          placement: "top_level" as const,
        },
        {
          messageID: ASST_2_ID,
          inputMessageID: USER_2_ID,
          orderKey: asst2.info.orderKey,
          sessionID: SESSION_ID,
          sessionAgentID: "mission",
          agentID: "mission",
          stage: "mission",
          time: asst2.info.time.created,
          placement: "top_level" as const,
        },
      ],
    }

    hydrateConversationView(view, [user1, abortedAsst1, user2, asst2])

    const expectedOrder = [
      `user:session:${SESSION_ID}:message:${USER_1_ID}`,
      `mission:session:${SESSION_ID}:message:${ASST_1_ID}`,
      `user:session:${SESSION_ID}:message:${USER_2_ID}`,
      `mission:session:${SESSION_ID}:message:${ASST_2_ID}`,
    ]
    expect(cardTreeStore.order).toEqual(expectedOrder)
    expect(cardTreeStore.cards[expectedOrder[1]]).toMatchObject({
      status: "completed",
      terminalReason: "aborted",
      errorReason: ABORT_REASON,
    })
    expect(cardTreeStore.cards[expectedOrder[1]].messageFailures).toEqual([
      expect.objectContaining({
        messageID: ASST_1_ID,
        reason: ABORT_REASON,
        cancelled: true,
      }),
    ])
  })
})

test("recomputes a shared card after zero usage, message deletion and ID reuse", () => {
  resetWriter({ cause: "test-metadata" })
  const answer = resumedAssistantMessage()
  const first = { ...answer.info, tokens: usageTokens(10, 3), cost: 1 }
  const id = "msg_0005_step"
  const created = first.time.created + 5
  const step = {
    ...first, id, time: { created }, orderKey: msgOrderKey(created, id),
    tokens: usageTokens(20, 4), cost: 2, modelID: "second",
  }
  const card = () => Object.values(cardTreeStore.cards).find((item) => item.messageID === first.id)!
  deferConversationTreeProjection(() => {
    ingestPersistedConversationMessage(userMessage(USER_2_ID, first.time.created - 20, "p1", "Question"))
    ingestPersistedConversationMessage({ info: first, parts: answer.parts })
    ingestPersistedConversationMessage({ info: step, parts: [] })
  })
  expect(card().usage).toMatchObject({ totalTokens: 37, costUSD: 3 })
  const zero = { ...step, tokens: usageTokens(0, 0), cost: 0 }
  applyEvent({ type: "message.updated", orderKey: step.orderKey, properties: { info: zero } })
  expect(card()).toMatchObject({ usage: { totalTokens: 13, costUSD: 1 }, contextTokens: 10 })
  applyEvent({ type: "message.updated", orderKey: step.orderKey, properties: { info: step } })
  expect(card().usage?.totalTokens).toBe(37)
  applyEvent({ type: "message.removed", properties: { sessionID: SESSION_ID, messageID: id } })
  expect(card()).toMatchObject({ usage: { totalTokens: 13 }, model: { modelID: first.modelID } })
  ingestPersistedConversationMessage({ info: { ...zero, modelID: first.modelID }, parts: [] })
  expect(card()).toMatchObject({ usage: { totalTokens: 13 }, model: { modelID: first.modelID } })
})
