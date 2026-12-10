import { expect, test } from "bun:test"
import {
  CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
  CONVERSATION_TOOL_IDENTITY_METADATA_KEY,
  conversationDeferredToolState,
  conversationToolIdentity,
} from "@opencorvus-ai/transport-protocol"
import {
  projectConversationTransportEventPayload,
  projectConversationTransportMessage,
  projectConversationTransportPart,
} from "@/conversation/transport"
import { Message } from "@/session/message"

for (const large of [false, true]) {
  for (const counts of [{ returned: 0, active: 0 }, { returned: 5, active: 0 }, { returned: 2, active: 1 }]) {
    for (const mcp of [false, true]) {
      test(`projects capability producer facts ${JSON.stringify({ large, mcp, ...counts })}`, () => {
        const part = Message.VisiblePart.parse({
          id: "prt_capability_identity", sessionID: "ses_capability_identity", messageID: "msg_capability_identity",
          type: "tool", callID: "call_capability_identity", tool: "capability_search", orderKey: "capability-identity",
          state: {
            status: "completed", input: { queries: [], limit: 5 }, title: "Capability search",
            output: JSON.stringify({ results: Array.from({ length: counts.returned }, (_, id) => ({ id })) }),
            metadata: {
              result_count: counts.returned, active_ref_count: counts.active,
              ...(large ? { originalEvidence: "原始证据🙂\n".repeat(2000) } : {}),
              ...(mcp ? { provider_tool_name: "capability_search", default_mcp_tool_ref: "default/mcp/catalog/tool/capability_search" } : {}),
            },
            time: { start: 10, end: 20 },
          },
        }) as Message.ToolPart & { state: Extract<Message.ToolPart["state"], { status: "completed" }>; orderKey: string }
        const original = structuredClone(part)
        const expected = mcp
          ? { kind: "mcp", ref: "default/mcp/catalog/tool/capability_search" }
          : { kind: "capability_search", ...counts }
        const identity = (value: Message.ToolPart) => conversationToolIdentity(
          value.tool, value.state.input, value.state.metadata, value.state.status === "completed" ? value.state.output : undefined,
        )
        expect(identity(part)).toEqual(expected)
        const projections = [
          projectConversationTransportPart(part),
          projectConversationTransportMessage({ info: { id: part.messageID } as any, parts: [part] }).parts[0],
          (projectConversationTransportEventPayload(Message.Event.PartUpdated.type, { part }) as any).part,
          (projectConversationTransportEventPayload(Message.Event.Moved.type, { parts: [part] }) as any).parts[0],
        ] as Message.ToolPart[]
        for (const projected of projections) {
          expect(identity(projected)).toEqual(expected)
          expect({ id: projected.id, callID: projected.callID, state: projected.state.status, time: projected.state.time })
            .toEqual({ id: part.id, callID: part.callID, state: "completed", time: part.state.time })
          expect(Buffer.byteLength(JSON.stringify(projected.state), "utf8")).toBeLessThanOrEqual(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
          if (large) {
            expect(projected.state.metadata[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]).toEqual(expected)
            expect(conversationDeferredToolState(projected.state.metadata)).toMatchObject({
              kind: "deferred", outputBytes: Buffer.byteLength(part.state.output, "utf8"),
            })
          } else expect(projected.state).toEqual(part.state)
        }
        expect(part).toEqual(original)
      })
    }
  }
}
