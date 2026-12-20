import type { EventMessagePartDelta, Part, PermissionRequest, QuestionRequest } from "@opencorvus-ai/sdk"

type InteractionIdentity = { sessionID: string; requestID: string; messageID?: string; toolCallID?: string }

export type RunEvent =
  | ({ type: "text_delta" | "reasoning_delta" } & EventMessagePartDelta["properties"])
  | {
      type: "step_start" | "step_finish" | "file" | "text" | "reasoning" | "tool_start" | "tool_update" | "tool_use"
      part: Part
    }
  | {
      type: "permission_requested"
      permission: InteractionIdentity & Pick<PermissionRequest, "toolName" | "summary">
    }
  | { type: "question_requested"; question: InteractionIdentity & Pick<QuestionRequest, "questions"> }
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
  const owner =
    event.type === "permission_requested"
      ? event.permission.sessionID
      : event.type === "question_requested"
        ? event.question.sessionID
        : sessionID
  process.stdout.write(
    JSON.stringify({ timestamp: Date.now(), sessionID: owner, ...wireEvent(event, sequence) }) + "\n",
  )
}
