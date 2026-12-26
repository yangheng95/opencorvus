import { describe, expect, test } from "bun:test"
import { toolFailurePresentation } from "../src/utils/tool.failure"
import { getLocale, loadLocale } from "../src/utils/i18n"
import {
  artifactSpreadsheetActiveSheet,
  setArtifactSpreadsheetActiveSheet,
} from "../src/store/conversation-ui"
import { captureApiAuthority } from "../src/services/api"

describe("Slices K–L Overlay pure logic contracts", () => {
  test("L-08: permission rejection preserves the operator's reason verbatim", async () => {
    await loadLocale(getLocale())
    const reason = "不要改动生产配置"
    const customDenied = toolFailurePresentation({
      kind: "tool-execution",
      name: "PermissionRejectedError",
      message: `The operator denied this Tool call: ${reason}`,
      originSite: "tool.execute",
      classification: "tool-execution",
    })
    expect(customDenied.message).toBe(reason)
  })

  test("L-05: artifactSpreadsheetActiveSheet retains active sheet ID across views scoped to authority", () => {
    const authority = captureApiAuthority()
    const otherAuthority = { ...authority, revision: authority.revision + 99 }
    setArtifactSpreadsheetActiveSheet("art_sheet_test", "sheet_supplies", authority)

    expect(artifactSpreadsheetActiveSheet("art_sheet_test", authority)).toBe("sheet_supplies")
    expect(artifactSpreadsheetActiveSheet("art_sheet_test", otherAuthority)).toBeUndefined()
  })
})
