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
  | { type: "result"; messageID: string; result: unknown }

export function writeEvent(sessionID: string, event: RunEvent) {
  process.stdout.write(JSON.stringify({ timestamp: Date.now(), sessionID, ...event }) + "\n")
}
