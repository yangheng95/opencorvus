import type { EventMessagePartDelta, Part, PermissionRequest, QuestionRequest } from "@opencorvus-ai/sdk"

export type RunEvent =
  | ({ type: "text_delta" | "reasoning_delta" } & EventMessagePartDelta["properties"])
  | {
      type: "step_start" | "step_finish" | "file" | "text" | "reasoning" | "tool_start" | "tool_update" | "tool_use"
      part: Part
    }
  | {
      type: "permission_requested"
      permission: { requestID: string } & Pick<PermissionRequest, "toolName" | "summary">
    }
  | { type: "question_requested"; question: { requestID: string } & Pick<QuestionRequest, "questions"> }
  | {
      type: "result"
      schemaVersion: 2
      inputMessageID: string
      messageID: string
      model: string
      usage: { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number }
      costUSD: number
      billingCoveragePct: number | null
      durationMs: number
      stepCount: number
      finishReason: string | null
      result: unknown
    }

export function wireEvent(event: RunEvent, sequence: number) {
  if (event.type === "text_delta" || event.type === "reasoning_delta") {
    const { type, messageID, partID, partType, field, delta } = event
    return { type, messageID, partID, partType, field, sequence, delta }
  }
  return event
}

export function writeEvent(sessionID: string, event: RunEvent, sequence: number) {
  process.stdout.write(JSON.stringify({ timestamp: Date.now(), sessionID, ...wireEvent(event, sequence) }) + "\n")
}
