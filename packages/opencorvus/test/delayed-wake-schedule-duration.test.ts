import { expect, test } from "bun:test"
import { createDelayedSessionWake } from "../src/scheduler/delayed-wake-schedule"

test("createDelayedSessionWake rejects non-safe and overflowing delay durations before touching storage", async () => {
  const baseInput = {
    name: "wait",
    prompt: "resume",
    projectId: "prj_test",
    sessionId: "ses_test",
    occurrence: {
      sessionID: "ses_test",
      messageID: "msg_test",
      toolPartID: "prt_test",
      toolCallID: "call_test",
    },
  }

  await expect(createDelayedSessionWake({ ...baseInput, durationMs: 0 })).rejects.toThrow("Invalid delay duration: 0")
  await expect(createDelayedSessionWake({ ...baseInput, durationMs: -50 })).rejects.toThrow(
    "Invalid delay duration: -50",
  )
  await expect(createDelayedSessionWake({ ...baseInput, durationMs: Number.MAX_SAFE_INTEGER })).rejects.toThrow(
    "Invalid delay duration",
  )
  await expect(createDelayedSessionWake({ ...baseInput, durationMs: Number.MAX_SAFE_INTEGER + 2 })).rejects.toThrow(
    "Invalid delay duration",
  )
})
