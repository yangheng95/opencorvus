import { beforeEach, describe, expect, test } from "bun:test"
import { formatToolStatus as status } from "../src/message-formatter"

beforeEach(() => {
  delete process.env.OPENCORVUS_CHANNEL_DEBUG_TOOL_INPUT
})

describe("channel runtime tool status", () => {
  test("hides tool input details by default", () => {
    expect(status("input", { action: "click", x: 120, y: 80, button: "left" })).toBe("`input.click`")
    expect(status("screen", { action: "bind_window", title: "OpenCorvus" })).toBe("`screen.bind_window`")
    expect(status("bash", { command: "echo secret" })).toBe("`$ bash`")
  })

  test("shows tool input details in debug mode", () => {
    process.env.OPENCORVUS_CHANNEL_DEBUG_TOOL_INPUT = "1"

    expect(status("input", { action: "click", x: 120, y: 80, button: "left" })).toBe("`input.click: (120, 80) left`")
    expect(status("screen", { action: "bind_window", title: "OpenCorvus" })).toBe("`screen.bind_window: OpenCorvus`")
    expect(status("screen", { action: "bind_window", window_id: 23 })).toBe("`screen.bind_window: #23`")
    expect(status("bash", { command: "echo secret" })).toBe("`$ echo secret`")
  })
})
