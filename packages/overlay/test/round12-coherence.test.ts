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
import { CONFIG_SECTIONS, configSectionSearchText } from "../src/store/dialog"
import { setLocale, t } from "../src/utils/i18n"

describe("Round 12 coherence contracts (R12-01, R12-02, R12-04, R12-05)", () => {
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

  test("R12-04: validateChannelFieldValue returns localized error keys for webhookPort, webhookPath, agentId, encodingAesKey, and URLs", async () => {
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

    await setLocale("zh-CN")
    expect(t("channel.field_invalid_port")).toContain("65535")
    expect(t("channel.field_invalid_port")).toContain("整数")
    await setLocale("en-US")
    expect(t("channel.field_invalid_port")).toContain("0 to 65535")
  })

  test("R12-05: Settings search indexes Appearance display scale, compact/standard/comfortable, and dark/light options in both locales", async () => {
    const appearance = CONFIG_SECTIONS.find((section) => section.id === "appearance")!
    const channel = CONFIG_SECTIONS.find((section) => section.id === "channel")!

    await setLocale("en-US")
    const enAppearance = configSectionSearchText(appearance, t).toLowerCase()
    expect(enAppearance).toContain("display scale")
    expect(enAppearance).toContain("compact")
    expect(enAppearance).toContain("standard")
    expect(enAppearance).toContain("comfortable")
    expect(enAppearance).toContain("dark")
    expect(enAppearance).toContain("light")

    await setLocale("zh-CN")
    const zhAppearance = configSectionSearchText(appearance, t)
    expect(zhAppearance).toContain("界面缩放")
    expect(zhAppearance).toContain("紧凑")
    expect(zhAppearance).toContain("标准")
    expect(zhAppearance).toContain("舒适")
    expect(zhAppearance).toContain("深色")
    expect(zhAppearance).toContain("浅色")

    const zhChannel = configSectionSearchText(channel, t).toLowerCase()
    expect(zhChannel).toContain("dingtalk")
    expect(zhChannel).toContain("钉钉")
  })
})
