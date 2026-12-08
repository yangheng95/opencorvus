import { expect, test } from "bun:test"
import {
  CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
  CONVERSATION_TOOL_IDENTITY_METADATA_KEY,
  conversationDeferredToolState,
  conversationToolIdentity,
  type ConversationToolIdentity,
} from "@opencorvus-ai/transport-protocol"
import {
  projectConversationTransportEventPayload,
  projectConversationTransportMessage,
  projectConversationTransportPart,
} from "@/conversation/transport"
import { Message } from "@/session/message"

function completed(input: Record<string, unknown>, output: unknown, large: boolean, metadata = {}): Message.ToolPart {
  return Message.ToolPart.parse({
    id: "prt_schedule_identity",
    sessionID: "ses_schedule_identity",
    messageID: "msg_schedule_identity",
    type: "tool",
    callID: "call_schedule_identity",
    tool: "schedule",
    state: {
      status: "completed",
      input,
      output: JSON.stringify(output),
      title: "Original producer title · 原始标题",
      metadata: { ...metadata, ...(large ? { originalEvidence: "完整记录🙂\\\"\n".repeat(2000) } : {}) },
      time: { start: 10, end: 20 },
    },
  })
}

function projections(part: Message.ToolPart): Message.ToolPart[] {
  const visible = Message.VisiblePart.parse({ ...part, orderKey: "schedule-identity" })
  return [
    projectConversationTransportPart(visible),
    projectConversationTransportMessage({ info: { id: part.messageID } as any, parts: [visible] }).parts[0],
    (projectConversationTransportEventPayload(Message.Event.PartUpdated.type, { part: visible }) as any).part,
    (projectConversationTransportEventPayload(Message.Event.Moved.type, { parts: [visible] }) as any).parts[0],
  ] as Message.ToolPart[]
}

function verify(part: Message.ToolPart, expected: ConversationToolIdentity, large: boolean): void {
  const original = structuredClone(part)
  expect(conversationToolIdentity(part.tool, part.state.input, part.state.metadata, part.state.output)).toEqual(expected)
  for (const projected of projections(part)) {
    expect(conversationToolIdentity(projected.tool, projected.state.input, projected.state.metadata, projected.state.output))
      .toEqual(expected)
    expect({ id: projected.id, callID: projected.callID, time: projected.state.time, status: projected.state.status })
      .toEqual({ id: part.id, callID: part.callID, time: part.state.time, status: "completed" })
    expect(Buffer.byteLength(JSON.stringify(projected.state), "utf8"))
      .toBeLessThanOrEqual(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
    if (large) {
      expect(projected.state.metadata[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]).toEqual(expected)
      expect(conversationDeferredToolState(projected.state.metadata)).toMatchObject({
        kind: "deferred", outputBytes: Buffer.byteLength(part.state.output, "utf8"),
      })
    } else expect(projected.state.output).toBe(part.state.output)
  }
  expect(part).toEqual(original)
}

for (const large of [false, true]) {
  for (const count of [0, 1, 12]) {
    for (const source of [
      { action: "list", collection: "automations" },
      { action: "history", collection: "fires", id: "atm_original" },
      { action: "list_event", collection: "jobs" },
    ] as const) {
      test(`projects ${source.action} count ${count} through full and bounded history/events (large: ${large})`, () => {
        const id = "id" in source ? source.id : undefined
        const part = completed(
          { action: source.action, ...(id ? { automationId: id } : {}) },
          { [source.collection]: Array.from({ length: count }, (_, index) => ({ id: `original_${index}` })) },
          large,
        )
        verify(part, { kind: "schedule", action: source.action, count, ...(id ? { id } : {}) }, large)
      })
    }
  }

  const name = "北区 Café Ω / CAFÉ Ω #26"
  const named = [
    { action: "create", input: { name: "requested name" }, output: { automationId: "atm_original", name }, id: "atm_original" },
    { action: "update", input: { automationId: "atm_original", name: "draft name" }, output: { id: "atm_original", name }, id: "atm_original" },
    { action: "pause", input: { automationId: "atm_original" }, output: { id: "atm_original", name }, id: "atm_original" },
    { action: "resume", input: { automationId: "atm_original" }, output: { id: "atm_original", name }, id: "atm_original" },
    { action: "delete", input: { automationId: "atm_original" }, output: { automationId: "atm_original", deleted: true, name }, id: "atm_original" },
    { action: "create_event", input: { name: "requested event" }, output: { jobId: "evt_original", name }, id: "evt_original" },
    { action: "cancel_event", input: { jobId: "evt_original" }, output: { jobId: "evt_original", cancelled: true, name }, id: "evt_original" },
  ] as const
  for (const source of named) {
    test(`projects ${source.action} with the accepted authored name and original ID (large: ${large})`, () => {
      verify(completed({ action: source.action, ...source.input }, source.output, large), {
        kind: "schedule", action: source.action, name, id: source.id,
      }, large)
    })
  }
  test(`projects the actual run request identity without inferring its business outcome (large: ${large})`, () => {
    verify(completed({ action: "run", automationId: "atm_original" }, { fireId: "fire_original", state: "failed" }, large), {
      kind: "schedule", action: "run", id: "atm_original",
    }, large)
  })
  test(`keeps the canonical MCP source for a same-named tool (large: ${large})`, () => {
    verify(completed({ action: "history", automationId: "atm_original" }, { fires: [] }, large, {
      provider_tool_name: "schedule", default_mcp_tool_ref: "default/mcp/calendar/tool/schedule",
    }), { kind: "mcp", ref: "default/mcp/calendar/tool/schedule" }, large)
  })
}

test("projects the requested creation identity while the producer result is pending", () => {
  expect(conversationToolIdentity("schedule", { action: "create", name: "北区待确认草稿 #26" }, {}))
    .toEqual({ kind: "schedule", action: "create", name: "北区待确认草稿 #26" })
})
