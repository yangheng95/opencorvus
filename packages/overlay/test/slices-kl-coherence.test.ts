import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { setLocale, setLocaleData } from "../src/utils/i18n"
import { toolFailurePresentation } from "../src/utils/tool.failure"
import { continuousGoalReasonLabel } from "../src/utils/continuous-goal-presentation"
import {
  artifactSpreadsheetActiveSheet,
  setArtifactSpreadsheetActiveSheet,
} from "../src/store/conversation-ui"
import { captureApiAuthority } from "../src/services/api"

describe("Slices K–L Overlay pure logic contracts", () => {
  beforeAll(async () => {
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)
    await setLocale("zh-CN")
  })

  afterEach(async () => {
    await setLocale("en-US")
  })

  test("L-08: PermissionRejectedError localizes system headline/hint in zh-CN and preserves custom operator reason verbatim", async () => {
    await setLocale("zh-CN")
    const systemDenied = toolFailurePresentation({
      kind: "tool-execution",
      name: "PermissionRejectedError",
      message: "The operator denied this Tool call.",
      originSite: "tool.execute",
      classification: "tool-execution",
    })
    expect(systemDenied.headline).toBe(zhCN["tool.permission_denied"])
    expect(systemDenied.message).toBe(zhCN["tool.failure_details_hint"])

    const customDenied = toolFailurePresentation({
      kind: "tool-execution",
      name: "PermissionRejectedError",
      message: "The operator denied this Tool call: 不要改动生产配置",
      originSite: "tool.execute",
      classification: "tool-execution",
    })
    expect(customDenied.headline).toBe(zhCN["tool.permission_denied"])
    expect(customDenied.message).toBe("不要改动生产配置")
  })

  test("L-05: artifactSpreadsheetActiveSheet retains active sheet ID across views scoped to authority", () => {
    const authority = captureApiAuthority()
    const otherAuthority = { ...authority, revision: authority.revision + 99 }
    setArtifactSpreadsheetActiveSheet("art_sheet_test", "sheet_supplies", authority)

    expect(artifactSpreadsheetActiveSheet("art_sheet_test", authority)).toBe("sheet_supplies")
    expect(artifactSpreadsheetActiveSheet("art_sheet_test", otherAuthority)).toBeUndefined()
  })

  test("L-02: owner_cancelled reason explains immediate resume availability in zh-CN and en-US", async () => {
    await setLocale("zh-CN")
    expect(continuousGoalReasonLabel("paused", "owner_cancelled")).toBe(zhCN["continuous_goal.reason.owner_cancelled"])
    expect(continuousGoalReasonLabel("paused", "owner_cancelled")).toContain("恢复")

    await setLocale("en-US")
    expect(continuousGoalReasonLabel("paused", "owner_cancelled")).toBe(enUS["continuous_goal.reason.owner_cancelled"])
    expect(continuousGoalReasonLabel("paused", "owner_cancelled")).toContain("Resume")
  })
})
