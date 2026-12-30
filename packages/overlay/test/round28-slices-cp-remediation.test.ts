import { afterEach, describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { setLocale, setLocaleData } from "../src/utils/i18n"
import { toolFailurePresentation } from "../src/utils/tool.failure"
import { displayToolDetail } from "../src/utils/tool.details"
import { terminalCloseConfirmMessageKey } from "../src/services/terminal-close-confirm"
import {
  automationDraftValidationBlockers,
  selectAutomationFormSummaryBlocker,
} from "../src/components/settings/scheduled-automations/draft"

afterEach(async () => {
  await setLocale("en-US")
})

describe("Round 28 (Slice CP) overlay pure-logic remediation", () => {
  test("CP-03: FileInvalidPathError with typed reason localizes headline and body in both zh-CN and en-US while keeping diagnostic verbatim", async () => {
    const readOnlyFailure = {
      kind: "tool-execution",
      name: "FileInvalidPathError",
      message: "Cannot edit read-only file: C:\\work\\locked.txt",
      originSite: "File.assertEditableTarget",
      classification: "tool-execution",
      data: {
        canonical_error_metadata: {
          path: "C:\\work\\locked.txt",
          reason: "read_only",
        },
      },
    }
    const managedFailure = {
      kind: "tool-execution",
      name: "FileInvalidPathError",
      message: "Cannot edit read-only file: C:\\work\\.opencorvus\\att\\a.txt",
      originSite: "File.assertEditableTarget",
      classification: "tool-execution",
      data: {
        canonical_error_metadata: {
          path: "C:\\work\\.opencorvus\\att\\a.txt",
          reason: "managed_attachment",
        },
      },
    }

    setLocaleData("en-US", enUS as Record<string, string>)
    setLocaleData("zh-CN", zhCN as Record<string, string>)
    await setLocale("zh-CN")
    const zhReadOnly = toolFailurePresentation(readOnlyFailure)
    expect(zhReadOnly.headline).toBe("文件为只读")
    expect(zhReadOnly.message).toBe("无法编辑只读文件：C:\\work\\locked.txt")
    expect(zhReadOnly.diagnostic).toContain("FileInvalidPathError")
    expect(
      displayToolDetail(
        "write",
        { filePath: "C:\\work\\locked.txt" },
        { status: "error", failure: readOnlyFailure },
        "C:\\work",
      ),
    ).toBe("文件为只读 · locked.txt")

    const zhManaged = toolFailurePresentation(managedFailure)
    expect(zhManaged.headline).toBe("受管附件不可编辑")
    expect(zhManaged.message).toBe("无法编辑受管附件文件：C:\\work\\.opencorvus\\att\\a.txt")

    await setLocale("en-US")
    const enReadOnly = toolFailurePresentation(readOnlyFailure)
    expect(enReadOnly.headline).toBe("File is read-only")
    expect(enReadOnly.message).toBe("Cannot edit read-only file: C:\\work\\locked.txt")
    expect(
      displayToolDetail(
        "write",
        { filePath: "C:\\work\\locked.txt" },
        { status: "error", failure: readOnlyFailure },
        "C:\\work",
      ),
    ).toBe("File is read-only · locked.txt")
  })

  test("CP-05: terminal close confirmation resolves distinct message keys for tab, split pane, and shell replacement", () => {
    expect(terminalCloseConfirmMessageKey({ paneIndex: undefined })).toBe("terminal.close_running_message")
    expect(terminalCloseConfirmMessageKey({ paneIndex: 1 })).toBe("terminal.close_running_pane_message")
    expect(terminalCloseConfirmMessageKey({ paneIndex: 1, scope: "pane" })).toBe("terminal.close_running_pane_message")
    expect(terminalCloseConfirmMessageKey({ paneIndex: 0, scope: "session" })).toBe("terminal.replace_running_message")
    expect(terminalCloseConfirmMessageKey({ paneIndex: undefined, scope: "tab" })).toBe("terminal.close_running_message")
  })

  test("CP-07: automation form summary blocker suppresses duplicates when the active blocker is already shown inline", () => {
    const blockers = automationDraftValidationBlockers({
      name: "",
      prompt: "",
      scope: "global",
      sessionTargetID: "",
      selectedProjectCount: 0,
      preset: "daily",
      advancedRule: "",
      calendarFieldsComplete: true,
    })
    expect(blockers).toEqual(["name", "prompt"])

    // Name blurred empty -> inline field error owns "name", so top summary yields.
    expect(
      selectAutomationFormSummaryBlocker({
        blockers,
        inlineShown: new Set(["name"]),
        showBlocker: true,
      }),
    ).toBeUndefined()

    // Name filled, prompt still untouched empty -> top summary explains why Save is disabled.
    const promptOnly = automationDraftValidationBlockers({
      name: "Daily brief",
      prompt: "",
      scope: "global",
      sessionTargetID: "",
      selectedProjectCount: 0,
      preset: "daily",
      advancedRule: "",
      calendarFieldsComplete: true,
    })
    expect(
      selectAutomationFormSummaryBlocker({
        blockers: promptOnly,
        inlineShown: new Set(),
        showBlocker: true,
      }),
    ).toBe("prompt")

    // Project scope with no selected projects has no inline field error -> top summary owns it.
    const projectsOnly = automationDraftValidationBlockers({
      name: "Daily brief",
      prompt: "Summarize repo status",
      scope: "project",
      sessionTargetID: "",
      selectedProjectCount: 0,
      preset: "daily",
      advancedRule: "",
      calendarFieldsComplete: true,
    })
    expect(
      selectAutomationFormSummaryBlocker({
        blockers: projectsOnly,
        inlineShown: new Set(),
        showBlocker: true,
      }),
    ).toBe("projects")
  })
})
