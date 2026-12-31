import { describe, expect, test } from "bun:test"
import { extractSubmittedCommandAndPrompt, createCommandBlockTracker } from "../src/utils/terminal-shell-integration"
import { terminalCloseConfirmMessageKey } from "../src/services/terminal-close-confirm"

describe("Round 30 Slice CT overlay pure-logic contracts", () => {
  test("CT-03: ConPTY reflowed prompt without delimiter marks command unidentified and selects generic confirmation copy", () => {
    const clean = extractSubmittedCommandAndPrompt(
      "PS C:\\repo\\project> Start-Sleep -Seconds 110",
      "PS C:\\repo\\project> ",
    )
    expect(clean.command).toBe("Start-Sleep -Seconds 110")
    expect(clean.identified).toBe(true)

    const corrupted = extractSubmittedCommandAndPrompt(
      "PS C:\\Users\\hengu\\.gemini\\antigravity\\brain\\224c65e9\\scratch\\slicStart-Sleep -Seconds 110",
      "PS C:\\Users\\hengu\\.gemini\\antigravity\\brain\\224c65e9\\scratch\\slice-ct\\project-ct-a> ",
    )
    expect(corrupted.identified).toBe(false)

    const tracker = createCommandBlockTracker()
    tracker.recordSubmittedCommand(corrupted.command, 1000, corrupted.prompt, corrupted.identified)
    expect(tracker.latestBlock()?.status).toBe("running")
    expect(tracker.latestBlock()?.commandIdentified).toBe(false)

    expect(terminalCloseConfirmMessageKey({ paneIndex: 1 }, true)).toBe("terminal.close_running_pane_message")
    expect(terminalCloseConfirmMessageKey({ paneIndex: 1 }, false)).toBe("terminal.close_running_pane_generic_message")
    expect(terminalCloseConfirmMessageKey({ scope: "tab" }, false)).toBe("terminal.close_running_generic_message")
    expect(terminalCloseConfirmMessageKey({ scope: "session" }, false)).toBe("terminal.replace_running_generic_message")
  })
})
