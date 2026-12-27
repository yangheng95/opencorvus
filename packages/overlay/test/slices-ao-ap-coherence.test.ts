import { describe, expect, test } from "bun:test"
import { setLocale, t } from "../src/utils/i18n"
import { formatSessionRewindPreviewMessage } from "../src/services/rewind"
import {
  canSaveSquadConfiguration,
  collectSquadConfigurationUpdates,
} from "../src/components/settings/expert-squad/configuration-draft"
import { ComposerCommandError, formatComposerCommandError } from "../src/services/composer-command"
import { formatGenerationNotes } from "../src/components/settings/rsi-genome/presentation"

describe("Slices AO-AP overlay pure-logic coherence contracts", () => {
  test("AO-02: formatSessionRewindPreviewMessage appends localized partial-coverage warnings", async () => {
    await setLocale("en-US")
    const enPartial = formatSessionRewindPreviewMessage({
      messagesAfterTarget: 3,
      patchCount: 0,
      checkpointCount: 1,
      affectedFiles: ["catalog.txt"],
      completeness: "partial",
      evictedCount: 0,
    })
    expect(enPartial).toContain("catalog.txt")
    expect(enPartial).toContain("10 MiB")

    const enEvicted = formatSessionRewindPreviewMessage({
      messagesAfterTarget: 3,
      patchCount: 0,
      checkpointCount: 1,
      affectedFiles: ["catalog.txt"],
      completeness: "partial",
      evictedCount: 4,
    })
    expect(enEvicted).toContain("4")

    await setLocale("zh-CN")
    const zhPartial = formatSessionRewindPreviewMessage({
      messagesAfterTarget: 3,
      patchCount: 0,
      checkpointCount: 1,
      affectedFiles: ["catalog.txt"],
      completeness: "partial",
      evictedCount: 0,
    })
    expect(zhPartial).toContain("检查点覆盖不完整")
    expect(zhPartial).toContain("10 MiB")
  })

  test("AP-01: Clear -> Keep preserves the original optional text value without emitting null deletion", () => {
    const fields = [
      {
        key: "team",
        label: "Audit team",
        type: "string" as const,
        required: false,
        configured: true,
        value: "North",
      },
    ]
    const values = { team: "North" }

    // Toggling Clear ON sets clears.team = true without wiping values.team
    const clearedUpdates = collectSquadConfigurationUpdates(fields, values, { team: true })
    expect(clearedUpdates).toEqual({ team: null })
    expect(canSaveSquadConfiguration({ fields }, values, { team: true }, false)).toBe(true)

    // Toggling Keep (clears.team = false) restores original value with zero pending updates
    const keptUpdates = collectSquadConfigurationUpdates(fields, values, { team: false })
    expect(keptUpdates).toEqual({})
    expect(canSaveSquadConfiguration({ fields }, values, { team: false }, false)).toBe(false)
  })

  test("AP-02 & AP-03: typed ComposerCommandError codes re-translate live across locale switches", async () => {
    const sideErr = new ComposerCommandError({
      code: "source_required",
      command: "side",
      message: "side_chat.source_required",
    })
    const forkErr = new ComposerCommandError({
      code: "chat_required",
      command: "fork",
      message: "fork.error.chat_required",
    })
    const compactErr = new ComposerCommandError({
      code: "compact_unavailable",
      command: "compact",
      message: "chat.compact.unavailable",
    })

    await setLocale("en-US")
    expect(formatComposerCommandError(sideErr)).toBe(t("side_chat.source_required"))
    expect(formatComposerCommandError(forkErr)).toBe(t("fork.error.chat_required"))
    expect(formatComposerCommandError(compactErr)).toBe(t("chat.compact.unavailable"))

    await setLocale("zh-CN")
    expect(formatComposerCommandError(sideErr)).toBe("请先选择一个对话，再打开侧聊。")
    expect(formatComposerCommandError(forkErr)).toBe("仅独立对话会话支持创建分支")
    expect(formatComposerCommandError(compactErr)).toBe("请在已打开的活跃对话中使用 /compact 压缩上下文。")
  })

  test("AP-07: formatGenerationNotes localizes generated module/action notes while preserving authored notes and paths", async () => {
    const generated = {
      title: "修订 prompts/modes/coding.txt",
      hypothesis: "修订 prompts/modes/coding.txt",
      versionNotes: "修订 prompts/modes/coding.txt\n[prompt] added prompts/modes/coding.txt",
      changedAssets: [
        {
          kind: "prompt" as const,
          key: "prompts/modes/coding.txt",
          action: "added" as const,
          bytesDelta: 42,
        },
      ],
    }

    await setLocale("zh-CN")
    expect(formatGenerationNotes(generated)).toBe(
      "修订 prompts/modes/coding.txt\n[提示词] 新增 prompts/modes/coding.txt",
    )

    await setLocale("en-US")
    expect(formatGenerationNotes(generated)).toBe(
      "修订 prompts/modes/coding.txt\n[Prompts] added prompts/modes/coding.txt",
    )

    // Explicit authored release notes stay untouched
    const authored = {
      ...generated,
      versionNotes: "Tightened coding review rubric for edge cases.",
    }
    await setLocale("zh-CN")
    expect(formatGenerationNotes(authored)).toBe("Tightened coding review rubric for edge cases.")
  })
})
