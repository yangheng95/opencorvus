import {
  projectConversationTransportEventPayload,
  projectConversationTransportMessage,
  projectConversationTransportPart,
} from "@/conversation/transport"
import { Message } from "@/session/message"

// Validate without replacing the wire value. Byte-budget assertions must
// measure every field the projector emitted, including unrecognized keys.
function assertToolPart(value: unknown): asserts value is Message.ToolPart {
  Message.ToolPart.parse(value)
}

function assertVisiblePart(value: unknown): asserts value is Message.VisiblePart {
  Message.VisiblePart.parse(value)
}

export function completedToolPart(part: unknown) {
  assertToolPart(part)
  if (part.state.status !== "completed") throw new Error(`Expected completed tool, received ${part.state.status}`)
  return { ...part, state: part.state }
}

export function failedToolPart(part: unknown) {
  assertToolPart(part)
  if (part.state.status !== "error" || !part.state.metadata) throw new Error("Expected failed tool with metadata")
  return { ...part, state: { ...part.state, metadata: part.state.metadata } }
}

export function toolProjections(part: Message.VisiblePart) {
  const updated = projectConversationTransportEventPayload(Message.Event.PartUpdated.type, { part })
  const moved = projectConversationTransportEventPayload(Message.Event.Moved.type, { parts: [part] })
  assertVisiblePart(updated.part)
  if (!Array.isArray(moved.parts)) throw new Error("Expected moved parts")
  const first: unknown = moved.parts[0]
  assertVisiblePart(first)
  return [projectConversationTransportPart(part), updated.part, first]
}

export function messageToolProjection(part: Message.VisiblePart) {
  return projectConversationTransportMessage({
    info: {
      id: part.messageID,
      sessionID: part.sessionID,
      role: "user",
      author: "tester",
      time: { created: 1 },
      agent: "tester",
      model: { providerID: "test-provider", modelID: "test-model" },
      orderKey: `message:${part.messageID}`,
    },
    parts: [part],
  }).parts[0]
}
