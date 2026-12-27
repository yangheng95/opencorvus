import { describe, expect, test } from "bun:test"
import {
  clearTerminalTabActiveCommands,
  setTerminalPaneActiveCommand,
  shouldConfirmTerminalClose,
  terminalPaneActiveCommand,
  terminalTabActiveCommands,
} from "../src/services/pty"
import { canResumeInteractionSelection } from "../src/services/interaction-reply"
import { validateChannelFieldValue } from "../src/services/config"

describe("Round 12 coherence contracts (R12-01, R12-02, R12-04)", () => {
  test("R12-01: running terminal close requires confirmation only when an active foreground command is running", () => {
    const tabID = "term-r12-test"
    clearTerminalTabActiveCommands(tabID)

    expect(shouldConfirmTerminalClose({ status: "running", activeCommands: terminalTabActiveCommands(tabID) })).toBe(false)

    setTerminalPaneActiveCommand(tabID, 0, "node -e \"setTimeout(()=>{}, 90000)\"")
    expect(terminalPaneActiveCommand(tabID, 0)).toBe("node -e \"setTimeout(()=>{}, 90000)\"")
    expect(shouldConfirmTerminalClose({ status: "running", activeCommands: terminalTabActiveCommands(tabID) })).toBe(true)
    expect(shouldConfirmTerminalClose({ status: "exited", activeCommands: terminalTabActiveCommands(tabID) })).toBe(false)

    setTerminalPaneActiveCommand(tabID, 1, "Start-Sleep -Seconds 35")
    expect(terminalTabActiveCommands(tabID)).toHaveLength(2)

    setTerminalPaneActiveCommand(tabID, 0, undefined)
    expect(terminalPaneActiveCommand(tabID, 0)).toBeUndefined()
    expect(terminalTabActiveCommands(tabID)).toEqual(["Start-Sleep -Seconds 35"])
    expect(shouldConfirmTerminalClose({ status: "running", activeCommands: terminalTabActiveCommands(tabID) })).toBe(true)

    clearTerminalTabActiveCommands(tabID)
    expect(terminalTabActiveCommands(tabID)).toEqual([])
    expect(shouldConfirmTerminalClose({ status: "running", activeCommands: terminalTabActiveCommands(tabID) })).toBe(false)
  })

  test("R12-02: inline interaction follow resumption tracks unchanged selection independently of card mount state", () => {
    const source = { kind: "session", id: "ses_r12_parent" }
    expect(
      canResumeInteractionSelection({
        authorityCurrent: true,
        selectionEpoch: 7,
        currentSelectionEpoch: 7,
        source,
        currentSource: { kind: "session", id: "ses_r12_parent" },
      }),
    ).toBe(true)

    expect(
      canResumeInteractionSelection({
        authorityCurrent: false,
        selectionEpoch: 7,
        currentSelectionEpoch: 7,
        source,
        currentSource: source,
      }),
    ).toBe(false)

    expect(
      canResumeInteractionSelection({
        authorityCurrent: true,
        selectionEpoch: 7,
        currentSelectionEpoch: 8,
        source,
        currentSource: source,
      }),
    ).toBe(false)

    expect(
      canResumeInteractionSelection({
        authorityCurrent: true,
        selectionEpoch: 7,
        currentSelectionEpoch: 7,
        source,
        currentSource: { kind: "session", id: "ses_other" },
      }),
    ).toBe(false)
  })

  test("R12-04: channel field validation returns typed error keys for ports, paths, agent IDs and encoding keys", () => {
    const portField = { key: "webhookPort", type: "text" as const }
    expect(validateChannelFieldValue(portField, "99999")).toBe("channel.field_invalid_port")
    expect(validateChannelFieldValue(portField, "-1")).toBe("channel.field_invalid_port")
    expect(validateChannelFieldValue(portField, "abc")).toBe("channel.field_invalid_port")
    expect(validateChannelFieldValue(portField, "8765")).toBeUndefined()
    expect(validateChannelFieldValue(portField, "0")).toBeUndefined()
    expect(validateChannelFieldValue(portField, "")).toBeUndefined()

    const ircPortField = { key: "port", type: "text" as const }
    expect(validateChannelFieldValue(ircPortField, "0")).toBe("channel.field_invalid_network_port")
    expect(validateChannelFieldValue(ircPortField, "6697")).toBeUndefined()

    const pathField = { key: "webhookPath", type: "text" as const }
    expect(validateChannelFieldValue(pathField, "/feishu?bad=1")).toBe("channel.field_invalid_webhook_path")
    expect(validateChannelFieldValue(pathField, "/../escape")).toBe("channel.field_invalid_webhook_path")
    expect(validateChannelFieldValue(pathField, "/feishu")).toBeUndefined()

    const agentIdField = { key: "agentId", type: "text" as const }
    expect(validateChannelFieldValue(agentIdField, "0")).toBe("channel.field_invalid_positive_integer")
    expect(validateChannelFieldValue(agentIdField, "1000002")).toBeUndefined()

    const aesField = { key: "encodingAesKey", type: "secret" as const }
    expect(validateChannelFieldValue(aesField, "too-short")).toBe("channel.field_invalid_aes_key")
    expect(validateChannelFieldValue(aesField, "A".repeat(43))).toBeUndefined()
  })
})
