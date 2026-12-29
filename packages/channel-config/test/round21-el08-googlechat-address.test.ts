import { describe, expect, test } from "bun:test"
import {
  ChannelAddressError,
  classifyGoogleChatReplyTarget,
  validateChannelDestination,
} from "../src"

describe("Round 21 Slice EL-08 Google Chat message resource validation", () => {
  test("EL-08: accepts well-formed Google Chat thread and message resources", () => {
    expect(classifyGoogleChatReplyTarget("spaces/alpha", "")).toBe("none")
    expect(classifyGoogleChatReplyTarget("spaces/alpha", "spaces/alpha/threads/t-123")).toBe("thread")
    expect(classifyGoogleChatReplyTarget("spaces/alpha", "spaces/alpha/messages/m-123")).toBe("message")
    expect(
      validateChannelDestination({
        platform: "googlechat",
        channel: "spaces/alpha",
        thread: "spaces/alpha/messages/123",
      }),
    ).toBeUndefined()
  })

  test("EL-08: rejects empty message resource IDs, extra path segments, whitespace segments, and cross-space names", () => {
    const invalidTargets = [
      "spaces/alpha/messages/",
      "spaces/alpha/messages/123/more",
      "spaces/alpha/messages/   ",
      "spaces/alpha/threads/",
      "spaces/alpha/threads/123/extra",
      "spaces/beta/messages/123",
    ]
    for (const target of invalidTargets) {
      expect(() => classifyGoogleChatReplyTarget("spaces/alpha", target, "thread")).toThrow(ChannelAddressError)
      const issue = validateChannelDestination({
        platform: "googlechat",
        channel: "spaces/alpha",
        thread: target,
      })
      expect(issue).toEqual({
        field: "thread",
        message: `Invalid Google Chat thread name: ${target}`,
      })
    }
  })
})
