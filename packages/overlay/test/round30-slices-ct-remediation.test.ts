import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { setLocale, setLocaleData } from "../src/utils/i18n"
import { extractSubmittedCommandAndPrompt, createCommandBlockTracker } from "../src/utils/terminal-shell-integration"
import { terminalCloseConfirmMessageKey } from "../src/services/terminal-close-confirm"
import {
  describeSecurityOverridesToReset,
  formatSecurityResetConfirmationMessage,
} from "../src/utils/security-reset"
import { formatTaskStopReason } from "../src/utils/task-stop-reason"
import {
  disambiguateArtifactTabTitles,
  interactiveArtifactIconName,
} from "../src/utils/artifact-tab-presentation"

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

  test("CT-04: describeSecurityOverridesToReset lists active scoped overrides and formats confirmation copy in EN & ZH", async () => {
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)
    const snapshot = {
      scope: "project" as const,
      permissionMode: "ask" as const,
      sandboxMode: "read-only" as const,
      allowNetwork: false,
      origin: {
        permission_mode: "global",
        sandbox: { mode: "project", allow_network: "project" },
      },
    }

    await setLocale("en-US")
    const enItems = describeSecurityOverridesToReset(snapshot)
    expect(enItems.map((i) => i.field)).toEqual(["sandbox_mode", "allow_network"])
    const enMsg = formatSecurityResetConfirmationMessage(snapshot)
    expect(enMsg).toContain("This project")
    expect(enMsg).toContain("Sandbox mode: Read-only")
    expect(enMsg).toContain("Network access: Restricted")

    const unscopedProjectMsg = formatSecurityResetConfirmationMessage({
      scope: "project",
      permissionMode: "full_access",
      sandboxMode: "read-only",
      allowNetwork: false,
    })
    expect(unscopedProjectMsg).toContain("Authorization mode: Full access")
    expect(unscopedProjectMsg).toContain("Sandbox mode: Read-only")
    expect(unscopedProjectMsg).toContain("Network access: Restricted")

    await setLocale("zh-CN")
    const zhMsg = formatSecurityResetConfirmationMessage(snapshot)
    expect(zhMsg).toContain("当前项目")
    expect(zhMsg).toContain("只读")
    expect(zhMsg).toContain("受限")
    const zhUnscopedMsg = formatSecurityResetConfirmationMessage({
      scope: "project",
      permissionMode: "full_access",
      sandboxMode: "read-only",
      allowNetwork: false,
    })
    expect(zhUnscopedMsg).toContain("授权模式")
  })

  test("CT-05: formatTaskStopReason localizes all canonical operator stop/archive reasons while keeping custom reasons verbatim", async () => {
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)

    await setLocale("zh-CN")
    const composerTask = formatTaskStopReason("Operator stopped the active task from the composer")
    expect(composerTask?.localized).toBe(true)
    expect(composerTask?.summary).toBe("已在输入框中停止当前任务")
    expect(composerTask?.raw).toBe("Operator stopped the active task from the composer")

    const archivedMission = formatTaskStopReason("Operator archived the Mission from Work Ledger")
    expect(archivedMission?.summary).toBe("已在侧栏归档该多步任务")

    const custom = formatTaskStopReason("Upstream timeout while running build")
    expect(custom?.localized).toBe(false)
    expect(custom?.summary).toBe("Upstream timeout while running build")

    await setLocale("en-US")
    expect(formatTaskStopReason("Operator stopped the active task from the composer")?.summary).toBe(
      "Stopped from the composer",
    )
  })

  test("CT-07: interactiveArtifactIconName maps distinct renderer icons and disambiguateArtifactTabTitles strips shared prefix", () => {
    expect(interactiveArtifactIconName("chart@1", "CT chart · Regional")).toBe("usage-metrics")
    expect(interactiveArtifactIconName("table@1", "CT table · Regional")).toBe("file-spreadsheet")
    expect(interactiveArtifactIconName("tree@1", "CT tree · Regional")).toBe("config-expert-squad-details")
    expect(interactiveArtifactIconName("timeline@1", "CT timeline · Regional")).toBe("calendar")
    expect(interactiveArtifactIconName("notebook@1", "CT notebook · Regional")).toBe("file-code")
    expect(interactiveArtifactIconName("dashboard@1", "CT dashboard · Regional")).toBe("gauge")
    expect(interactiveArtifactIconName("network@1", "CT network · Regional")).toBe("config-network")

    const titles = disambiguateArtifactTabTitles([
      { tabID: "a", title: "CT chart · Regional performance" },
      { tabID: "b", title: "CT tree · Regional hierarchy" },
      { tabID: "c", title: "CT table · Regional rows" },
      { tabID: "d", title: "CT timeline · Regional schedule" },
    ])
    expect(titles.get("a")).toBe("chart · Regional performance")
    expect(titles.get("b")).toBe("tree · Regional hierarchy")
    expect(titles.get("c")).toBe("table · Regional rows")
    expect(titles.get("d")).toBe("timeline · Regional schedule")
  })
})
