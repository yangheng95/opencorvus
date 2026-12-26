import { expect, test } from "bun:test"
import { CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES, toolExecutionStatus } from "@opencorvus-ai/transport-protocol"
import { completedToolPart, toolProjections } from "./fixture/conversation-tool-part"
import { Message } from "@/session/message"

test.each([
  [{ exit: 0 }, "completed"],
  [{ exit: 1 }, "completed"],
  [{ exit: 7 }, "completed"],
  [{ exit: null }, "completed"],
  [{ exit: 1, termination: "cancelled" }, "cancelled"],
  [{ exit: null, termination: "cancelled" }, "cancelled"],
  [{ exit: 1, termination: "timeout" }, "error"],
  [{ exit: null, termination: "timeout" }, "error"],
] as const)("retains command facts %j through bounded history and live projections", (facts, status) => {
  const output = "中文诊断输出\n".repeat(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
  const part = Message.VisiblePart.parse({
    id: "prt_command_exit",
    sessionID: "ses_command_exit",
    messageID: "msg_command_exit",
    orderKey: "command-exit-order",
    type: "tool",
    callID: "call_command_exit",
    tool: "bash",
    state: {
      status: "completed",
      input: { command: "diagnostic", description: "Command exit contract" },
      title: "Command exit contract",
      output,
      metadata: { output, ...facts, background: facts.exit === null && !("termination" in facts) },
      time: { start: 10, end: 20 },
    },
  })
  if (part.type !== "tool") throw new Error("Expected command tool")
  const projections = toolProjections(part).map(completedToolPart)
  for (const projected of projections) {
    expect(projected.state).toMatchObject({ status: "completed", metadata: facts })

    expect(toolExecutionStatus(projected.state, projected.tool)).toBe(status)
    expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
  }
  expect(part.state).toMatchObject({ status: "completed", output, metadata: { output, ...facts } })
})
