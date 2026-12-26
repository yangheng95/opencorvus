import type { SessionProcessor } from "@/session/processor"
import type { SessionConnectedEvent, SessionProtocolEvent } from "@/engine/model"
import type { SessionInbox } from "@/session/inbox"
import type { LLM } from "@/session/llm"
import type { Message } from "@/session/message"
import type { SessionStatus } from "@/session/status"
import type { LocalStream } from "./prepared-stream"

type Connected = ReturnType<typeof SessionConnectedEvent.parse>
type Protocol = ReturnType<typeof SessionProtocolEvent.parse>
type MessageScope = { projectID: string; rootSessionID: string; sessionLineage: string[] }
type Payloads = {
  "session.connected": Connected["payload"]
  "session.inbox.updated": { view: SessionInbox.View }
  "session.error": { summary: string }
  "session.diff": { sessionID: string; diff: Connected["payload"]["conversationSnapshot"]["changes"] }
  "agent.execution.lifecycle": { inputMessageID: string; status: SessionStatus.Info }
  "message.updated": MessageScope & { info: Message.VisibleInfo }
  "message.part.updated": MessageScope & { part: Message.VisiblePart }
  "message.part.delta": { sessionID: string; messageID: string; partType: string; field: string; delta: string; value: string }
}
export type StreamEventName = keyof Payloads
export type StreamEvent<K extends StreamEventName> = Omit<Protocol, "type" | "payload"> & {
  type: K
  payload: Payloads[K]
}

export type EventEnvelope = Connected | Protocol

export function eventOfType<K extends StreamEventName>(event: EventEnvelope, type: K): StreamEvent<K> {
  if (event.type !== type) throw new Error(`Expected ${type}, received ${event.type}`)
  return event as StreamEvent<K>
}

export type ProcessorPort = {
  create(input: Parameters<typeof SessionProcessor.create>[0]): Pick<
    SessionProcessor.Info, "message" | "partFromToolCall" | "process"
  >
}

type Usage = { inputTokens: number; outputTokens: number; totalTokens: number }
type StepEvent =
  | { type: "start" }
  | { type: "text-start" | "text-end"; id: string }
  | { type: "text-delta"; id: string; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }
  | { type: "tool-result"; toolCallId: string; toolName: string; input: unknown; output: unknown }
  | { type: "finish-step"; finishReason: "tool-calls" | "stop"; usage: Usage }
  | { type: "finish"; finishReason: "tool-calls" | "stop"; totalUsage: Usage }

// Processor fixtures consume only the event iterator from the SDK stream result.
export function processorStream(
  run: (input: LLM.StreamInput) => Promise<{ stream: AsyncIterable<StepEvent> }>,
): LocalStream {
  return run as LocalStream
}
