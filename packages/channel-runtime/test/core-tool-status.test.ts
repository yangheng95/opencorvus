import { describe, expect, test } from "bun:test"
import { formatToolStatus as status } from "../src/message-formatter"

describe("channel runtime tool status", () => {
  test("hides tool input details by default", () => {
    expect(status("computer_act", { actions: [{ kind: "click", x: 120, y: 80, button: "left" }] })).toBe(
      "`computer_act.click`",
    )
    expect(status("computer_session", { action: "bind_window", title: "OpenCorvus" })).toBe(
      "`computer_session.bind_window`",
    )
    expect(status("bash", { command: "echo secret" })).toBe("`$ bash`")
  })

  test("shows shell command details in debug mode while keeping native tool payloads bounded", () => {
    const debug = { OPENCORVUS_CHANNEL_DEBUG_TOOL_INPUT: "1" }

    expect(status("computer_act", { actions: [{ kind: "click", x: 120, y: 80, button: "left" }] }, debug)).toBe(
      "`computer_act.click`",
    )
    expect(status("computer_session", { action: "bind_window", title: "OpenCorvus" }, debug)).toBe(
      "`computer_session.bind_window`",
    )
    expect(status("browser_observe", { mode: "snapshot" }, debug)).toBe("`browser_observe.snapshot`")
    expect(status("bash", { command: "echo secret" }, debug)).toBe("`$ echo secret`")
  })
})
