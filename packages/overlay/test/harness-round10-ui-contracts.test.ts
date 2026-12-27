import { describe, expect, test } from "bun:test"
import { ApiError } from "../src/services/api"
import { artifactSpaceOwnerKindLabelKey } from "../src/services/artifact-space"
import { auditEntryHeading, auditEntrySummary } from "../src/components/settings/rsi-genome/presentation"
import { skillSourceErrorNotice } from "../src/components/settings/skill-market/presentation"
import { compactWorktreeBranchLabel } from "../src/services/session-fork"
import { setLocale } from "../src/utils/i18n"

describe("Round 10 Astra Overlay pure logic contracts (AI-05, AI-06, AI-08, AJ-07)", () => {
  test("AI-06: Artifact Space mission owner maps to localized work_ledger.kind.mission", () => {
    expect(artifactSpaceOwnerKindLabelKey("mission")).toBe("work_ledger.kind.mission")
    expect(artifactSpaceOwnerKindLabelKey("chat")).toBe("space.owner.chat")
    expect(artifactSpaceOwnerKindLabelKey("work")).toBe("space.owner.work")
    expect(artifactSpaceOwnerKindLabelKey("task")).toBe("space.owner.task")
  })

  test("AI-05: RSI daemon maintenance audit heading and summary localize in zh-CN and en-US", async () => {
    const entry = {
      action: "daemon_maintenance" as const,
      status: "noop" as const,
      title: "Gateway window curation: no evolution needed",
      summary:
        "Curated 2 runtime occurrences across 1 active day(s) (0h window); no qualified development evidence or prune-candidate skills require evolution.",
      details: {},
    }
    await setLocale("zh-CN")
    expect(auditEntryHeading(entry)).toBe("中枢记录梳理")
    expect(auditEntrySummary(entry)).toBe("暂时没有足够的例子来验证改动，也没有需要清理的技能。")

    await setLocale("en-US")
    expect(auditEntryHeading(entry)).toBe("Gateway Curation")
    expect(auditEntrySummary(entry)).toBe(
      "There are too few examples to test an update and no skills need cleanup.",
    )
  })

  test("AI-08: SkillLocalSourceError reasons resolve to specific localized notice keys", () => {
    const missing = new ApiError(
      400,
      "Bad Request",
      {
        name: "SkillLocalSourceError",
        data: { path: "C:\\tmp\\missing", reason: "missing_directory", message: "Skill directory not found" },
      },
      "Skill directory not found",
    )
    expect(skillSourceErrorNotice(missing)).toEqual({ key: "cwd.path_missing" })

    const notDir = new ApiError(
      400,
      "Bad Request",
      {
        name: "SkillLocalSourceError",
        data: { path: "C:\\tmp\\file.txt", reason: "not_directory", message: "Not a directory" },
      },
      "Not a directory",
    )
    const resolvedNotDir = skillSourceErrorNotice(notDir)
    expect(resolvedNotDir?.key).toBe("skill.issue_message.explicit_skill_not_directory")
    expect(resolvedNotDir?.vars?.()).toEqual({ path: "C:\\tmp\\file.txt" })

    const emptyDir = new ApiError(
      400,
      "Bad Request",
      {
        name: "SkillLocalSourceError",
        data: { path: "C:\\tmp\\empty", reason: "empty_directory", message: "No SKILL.md" },
      },
      "No SKILL.md",
    )
    expect(skillSourceErrorNotice(emptyDir)).toEqual({ key: "skill.error.missing_skill_md" })
  })

  test("AJ-07: compactWorktreeBranchLabel preserves distinguishing tail for fork and namespaced branches", () => {
    expect(compactWorktreeBranchLabel("opencorvus/fork-tidy-knight")).toBe("tidy-knight")
    expect(compactWorktreeBranchLabel("feature/payments-v2")).toBe("payments-v2")
    expect(compactWorktreeBranchLabel("team/sub/release-10")).toBe("release-10")
    expect(compactWorktreeBranchLabel("main")).toBe("main")
  })
})
