import { afterEach, describe, expect, test } from "bun:test"
import { ApiError } from "../src/services/api"
import { setLocale } from "../src/utils/i18n"
import { toolFailurePresentation } from "../src/utils/tool.failure"
import { shouldHandleConversationFindShortcut } from "../src/utils/conversation-find-scope"
import { providerDeleteErrorFeedback } from "../src/components/settings/providers/model"
import { skillImportErrorKey, skillSourceErrorNotice } from "../src/components/settings/skill-market/presentation"
import { expertSquadConfigurationFieldCopy } from "../src/utils/expert-squad-description"

describe("Round 36 Slices DE & DF overlay remediation", () => {
  afterEach(async () => {
    await setLocale("en-US")
  })

  test("DF-03: toolFailurePresentation renders localized steering-skipped copy distinct from repeated-call skip", async () => {
    const preempted = {
      kind: "tool-wave-preempted",
      name: "ToolWavePreemptedError",
      message: "Skipped before execution because a new user steering message arrived; re-evaluating.",
      originSite: "session/processor-tool-batch",
      classification: "tool-execution",
    }
    const repeated = {
      kind: "repeated-tool-call-warning",
      name: "RepeatedToolCallSoftWarningError",
      message: "Repeated identical tool call skipped.",
      originSite: "session/habit-guard",
      classification: "tool-execution",
    }

    await setLocale("en-US")
    const enPreempted = toolFailurePresentation(preempted)
    expect(enPreempted.headline).toBe("Skipped due to steering")
    expect(enPreempted.message).toContain("new steering message")
    expect(enPreempted.diagnostic).toContain("ToolWavePreemptedError")
    expect(enPreempted.cancelled).toBe(false)

    const enRepeated = toolFailurePresentation(repeated)
    expect(enRepeated.headline).toBe("Repeated call")

    await setLocale("zh-CN")
    const zhPreempted = toolFailurePresentation(preempted)
    expect(zhPreempted.headline).toBe("因中途引导已跳过")
    expect(zhPreempted.message).toContain("中途引导消息")
    expect(zhPreempted.diagnostic).toContain("ToolWavePreemptedError")
  })

  test("DF-05: shouldHandleConversationFindShortcut declines when conversation surface is hidden even if focus is on shared chrome", () => {
    const viewButton = {
      closest: () => null,
    } as unknown as Element
    const dockElement = {
      closest: (selector: string) => (selector.includes(".right-dock") ? {} : null),
    } as unknown as Element

    expect(shouldHandleConversationFindShortcut(viewButton, viewButton, { conversationVisible: true })).toBe(true)
    expect(shouldHandleConversationFindShortcut(viewButton, viewButton, { conversationVisible: false })).toBe(false)
    expect(shouldHandleConversationFindShortcut(dockElement, dockElement, { conversationVisible: true })).toBe(false)
  })

  test("DF-06: providerDeleteErrorFeedback maps ProviderInUseByAutomationError to localized reason, automation IDs, and Scheduled tasks action", () => {
    let opened = false
    const err = new ApiError(409, "Conflict", {
      name: "ProviderInUseByAutomationError",
      data: {
        providerID: "dfcheck",
        scope: "project",
        automationIDs: ["atm_orbit_daily_2"],
        message: "Provider dfcheck is in use by scheduled automation atm_orbit_daily_2.",
      },
    })

    const messages = providerDeleteErrorFeedback("dfcheck", err, () => {
      opened = true
    })
    expect(messages).toHaveLength(1)
    expect(messages[0]?.key).toBe("provider.form.error.delete_in_use_by_automation")
    expect(messages[0]?.vars).toEqual({ id: "dfcheck", automations: "atm_orbit_daily_2" })
    expect(messages[0]?.details).toContain("ProviderInUseByAutomationError")
    expect(messages[0]?.action?.labelKey).toBe("provider.form.action.open_scheduled_tasks")
    messages[0]?.action?.onClick()
    expect(opened).toBe(true)

    const generic = providerDeleteErrorFeedback("dfcheck", new Error("network down"))
    expect(generic[0]?.key).toBe("provider.form.error.delete_failed")
    expect(generic[0]?.action).toBeUndefined()
  })

  test("DF-07: skillSourceErrorNotice maps duplicate SkillImportError with existingSource to duplicate_existing without fake destination path", () => {
    const duplicateExisting = new ApiError(400, "Bad Request", {
      name: "SkillImportError",
      data: {
        reason: "duplicate_identity",
        name: "orbit-audit",
        existingSource: "C:\\kit\\orbit-audit\\SKILL.md",
        message: 'Skill name "orbit-audit" is already defined by C:\\kit\\orbit-audit\\SKILL.md.',
      },
    })

    const resolved = skillSourceErrorNotice(duplicateExisting)
    expect(resolved?.key).toBe("skill.error.duplicate_existing")
    expect(resolved?.vars?.()).toEqual({
      name: "orbit-audit",
      path: "C:\\kit\\orbit-audit\\SKILL.md",
    })

    const intraArchiveDuplicate = new ApiError(400, "Bad Request", {
      name: "SkillImportError",
      data: {
        reason: "duplicate_identity",
        message: "Skill import contains duplicate identities",
      },
    })
    expect(skillSourceErrorNotice(intraArchiveDuplicate)).toBeUndefined()
    expect(skillImportErrorKey(intraArchiveDuplicate)).toBe("skill.error.duplicate_identity")
  })

  test("DF-08: expertSquadConfigurationFieldCopy localizes builtin frontend-innovate figma_token in zh-CN and en-US while preserving custom squads", async () => {
    const builtinSquad = { id: "frontend-innovate", source: { kind: "built_in" as const } }
    const field = {
      key: "figma_token",
      label: "Figma access token",
      description: "Benchmark-scoped Figma API token used only inside the trusted materialization tool.",
    }

    await setLocale("zh-CN")
    const zhCopy = expertSquadConfigurationFieldCopy(builtinSquad, field)
    expect(zhCopy.label).toBe("Figma 访问令牌")
    expect(zhCopy.description).toBe("仅在受信任的资源物化工具内部使用的 Figma API 令牌。")

    await setLocale("en-US")
    const enCopy = expertSquadConfigurationFieldCopy(builtinSquad, field)
    expect(enCopy.label).toBe("Figma access token")
    expect(enCopy.description).toBe("Figma API token used only inside the trusted materialization tool.")

    const customSquad = { id: "frontend-innovate", source: { kind: "project" as const, namespace: "custom" } }
    await setLocale("zh-CN")
    expect(expertSquadConfigurationFieldCopy(customSquad, field)).toEqual({
      label: field.label,
      description: field.description,
    })
  })
})
