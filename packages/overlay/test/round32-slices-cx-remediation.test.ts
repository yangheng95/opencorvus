import { afterEach, beforeAll, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import {
  clearTerminalPaneTitles,
  clearTerminalTabState,
  setTerminalPaneTitle,
  setTerminalTabState,
  terminalPaneTitle,
} from "../src/services/pty"
import { buildSkillInstallResultNotice } from "../src/components/settings/skill-market/scope"
import { setLocale, setLocaleData, t } from "../src/utils/i18n"

beforeAll(() => {
  setLocaleData("en-US", enUS as Record<string, unknown>)
  setLocaleData("zh-CN", zhCN as Record<string, unknown>)
})

afterEach(async () => {
  clearTerminalTabState("tab-cx-1")
  clearTerminalPaneTitles("tab-cx-1")
  await setLocale("en-US")
})

test("CX-01: per-pane terminal display titles track pane 0 and pane 1 independently and clear with tab state", () => {
  setTerminalTabState("tab-cx-1", { status: "running", title: "Windows PowerShell" })
  setTerminalPaneTitle("tab-cx-1", 0, "Windows PowerShell 1")
  setTerminalPaneTitle("tab-cx-1", 1, "CX 数字验收 North South 2")

  expect(terminalPaneTitle("tab-cx-1", 0)).toBe("Windows PowerShell 1")
  expect(terminalPaneTitle("tab-cx-1", 1)).toBe("CX 数字验收 North South 2")

  // Renaming primary pane preserves the secondary pane's distinct display title.
  setTerminalTabState("tab-cx-1", { status: "running", title: "CX Light Shell" })
  setTerminalPaneTitle("tab-cx-1", 0, "CX Light Shell 1")
  setTerminalPaneTitle("tab-cx-1", 1, "Windows PowerShell 2")
  expect(terminalPaneTitle("tab-cx-1", 0)).toBe("CX Light Shell 1")
  expect(terminalPaneTitle("tab-cx-1", 1)).toBe("Windows PowerShell 2")

  clearTerminalTabState("tab-cx-1")
  expect(terminalPaneTitle("tab-cx-1", 0)).toBeUndefined()
  expect(terminalPaneTitle("tab-cx-1", 1)).toBeUndefined()
})

test("CX-05: buildSkillInstallResultNotice formats denied and allowed install notices dynamically across locale switches", async () => {
  const sourcePath = "C:\\scratch\\input\\cx-figures"

  await setLocale("en-US")
  const denied = buildSkillInstallResultNotice(sourcePath, "deny", { directory: "C:\\project" })
  expect(denied.key).toBe("skill.install_denied_policy")
  expect(denied.tone).toBe("warning")
  expect(typeof denied.details).toBe("function")
  expect(t(denied.key, denied.vars?.())).toContain(sourcePath)
  expect(t(denied.key, denied.vars?.())).toContain("Deny")
  expect((denied.details as () => string)()).toBe(`${sourcePath} · Policy: Deny`)

  // Switching to zh-CN dynamically re-localizes both heading and expanded details while keeping sourcePath verbatim.
  await setLocale("zh-CN")
  expect(t(denied.key, denied.vars?.())).toContain(sourcePath)
  expect(t(denied.key, denied.vars?.())).toContain("禁止")
  expect((denied.details as () => string)()).toBe(`${sourcePath} · 权限策略: 禁止`)

  const allowed = buildSkillInstallResultNotice("cx-figures", "allow")
  expect(allowed.key).toBe("skill.market_install_success")
  expect(allowed.tone).toBe("success")
  expect(t(allowed.key, allowed.vars?.())).toContain("cx-figures")
})
