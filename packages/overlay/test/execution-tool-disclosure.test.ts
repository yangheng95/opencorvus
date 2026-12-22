import { expect, test } from "bun:test"
import type { ToolPart } from "@opencorvus-ai/sdk"
import { executionDisclosureKey, executionToolDisclosureKey, type CardPart } from "../src/utils/message-part"
import * as ui from "../src/store/conversation-ui"
import { testEventOrderKey, testPartOrderKey } from "./fixtures/timeline-order"

function toolPart(id: string, time: number, orderKey = testPartOrderKey(id, time)): ToolPart {
  return {
    id,
    sessionID: "ses_disclosure",
    messageID: "msg_disclosure",
    type: "tool",
    callID: `call_${id}`,
    tool: "panel_expert_squad_inspect",
    orderKey,
    state: {
      status: "completed",
      input: { squad_id: "dynamic" },
      output: "{\"ok\":true}",
      title: "Inspect expert squad",
      metadata: {},
      time: { start: time, end: time + 10 },
    },
  }
}

test("executionToolDisclosureKey derives stable per-tool keys distinct from the parent execution run key", () => {
  const draftFirst = toolPart("prt_tool_1", 1000)
  const admittedFirst = toolPart("prt_tool_1", 1050)
  const second = toolPart("prt_tool_2", 1100)

  expect(executionDisclosureKey([draftFirst, second])).toBe("execution:v2:part:prt_tool_1")
  expect(executionToolDisclosureKey(draftFirst)).toBe("execution-tool:v1:part:prt_tool_1")
  expect(executionToolDisclosureKey(admittedFirst)).toBe("execution-tool:v1:part:prt_tool_1")
  expect(executionToolDisclosureKey(second)).toBe("execution-tool:v1:part:prt_tool_2")
})

test("executionToolDisclosureKey retains full orderKey for non-part domains and rejects missing orderKey", () => {
  const eventKey = testEventOrderKey("tool", 2000, 3)
  const protocolTool = toolPart("prt_proto", 2000, eventKey)
  expect(executionToolDisclosureKey(protocolTool)).toBe(`execution-tool:${eventKey}`)

  const invalid = { ...toolPart("prt_missing", 3000), orderKey: "" } as unknown as CardPart
  expect(() => executionToolDisclosureKey(invalid)).toThrow("execution tool disclosure part prt_missing")
})

test("two-level execution disclosure keeps child tools collapsed on group expand and tracks each tool independently", () => {
  const authority = { revision: 905 }
  const first = toolPart("prt_alpha", 4000)
  const second = toolPart("prt_beta", 4100)
  const third = toolPart("prt_gamma", 4200)
  const groupKey = executionDisclosureKey([first, second, third])
  const firstKey = executionToolDisclosureKey(first)
  const secondKey = executionToolDisclosureKey(second)
  const thirdKey = executionToolDisclosureKey(third)

  ui.loadConversationUiStateForSource({ kind: "session", id: "two-level-disclosure-a" }, authority)

  // Level 0 -> Level 1: expanding the group exposes tool summaries while all tool bodies stay collapsed.
  ui.setCardExpanded(groupKey, true)
  expect({
    group: ui.cardExpanded(groupKey, false),
    first: ui.conversationDisclosureExpanded(firstKey, false),
    second: ui.conversationDisclosureExpanded(secondKey, false),
    third: ui.conversationDisclosureExpanded(thirdKey, false),
  }).toEqual({ group: true, first: false, second: false, third: false })

  // Level 1 -> Level 2: expanding one specific tool leaves sibling tools collapsed.
  ui.setConversationDisclosureExpanded(secondKey, true)
  expect({
    group: ui.cardExpanded(groupKey, false),
    first: ui.conversationDisclosureExpanded(firstKey, false),
    second: ui.conversationDisclosureExpanded(secondKey, false),
    third: ui.conversationDisclosureExpanded(thirdKey, false),
  }).toEqual({ group: true, first: false, second: true, third: false })

  // Switching conversations isolates state and restores the exact two-level selection on return.
  ui.loadConversationUiStateForSource({ kind: "session", id: "two-level-disclosure-b" }, authority)
  expect({
    group: ui.cardExpanded(groupKey, false),
    second: ui.conversationDisclosureExpanded(secondKey, false),
  }).toEqual({ group: false, second: false })

  ui.loadConversationUiStateForSource({ kind: "session", id: "two-level-disclosure-a" }, authority)
  expect({
    group: ui.cardExpanded(groupKey, false),
    first: ui.conversationDisclosureExpanded(firstKey, false),
    second: ui.conversationDisclosureExpanded(secondKey, false),
    third: ui.conversationDisclosureExpanded(thirdKey, false),
  }).toEqual({ group: true, first: false, second: true, third: false })

  // Collapsing the expanded tool returns it to summary-only while keeping the group open.
  ui.setConversationDisclosureExpanded(secondKey, false)
  expect({
    group: ui.cardExpanded(groupKey, false),
    second: ui.conversationDisclosureExpanded(secondKey, false),
  }).toEqual({ group: true, second: false })
})
