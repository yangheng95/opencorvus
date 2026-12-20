import { describe, expect, test } from "bun:test"
import { formatToolStatus as status } from "../src/message-formatter"

describe("channel runtime tool status", () => {
  test("hides tool input details by default", () => {
    expect(status("input", { action: "click", x: 120, y: 80, button: "left" })).toBe("`input.click`")
    expect(status("screen", { action: "bind_window", title: "OpenCorvus" })).toBe("`screen.bind_window`")
    expect(status("bash", { command: "echo secret" })).toBe("`$ bash`")
  })

  test("shows tool input details in debug mode", () => {
    const debug = { OPENCORVUS_CHANNEL_DEBUG_TOOL_INPUT: "1" }

    expect(status("input", { action: "click", x: 120, y: 80, button: "left" }, debug)).toBe(
      "`input.click: (120, 80) left`",
    )
    expect(status("screen", { action: "bind_window", title: "OpenCorvus" }, debug)).toBe(
      "`screen.bind_window: OpenCorvus`",
    )
    expect(status("screen", { action: "bind_window", window_id: 23 }, debug)).toBe("`screen.bind_window: #23`")
    expect(status("bash", { command: "echo secret" }, debug)).toBe("`$ echo secret`")
  })
})
