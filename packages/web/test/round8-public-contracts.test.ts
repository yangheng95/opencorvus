import { describe, expect, test } from "bun:test"
import { detailCopy } from "../src/components/squad-detail/model"
import type { PublicSquadRecord } from "../src/content/public-market"
import { publicTheme } from "../src/lib/public-theme"

test("the shared public and documentation theme contract binds both choices to one preference", () => {
  expect(publicTheme.storageKey).toBe("opencorvus.public-theme")
  expect(publicTheme[publicTheme.light.opposite].color).toBe("#0a0a0a")
  expect(publicTheme[publicTheme.dark.opposite].color).toBe("#f9f8f8")
})

function squad(roles: number, workflows: number): PublicSquadRecord {
  const label = { root: "Review", "zh-cn": "复核" }
  return {
    identity: { namespace: "example", id: "review", version: "1.0.0", digest: "a".repeat(64) },
    name: "review",
    label: label.root,
    displayLabel: label,
    canonicalDescription: label.root,
    canonicalSelectorSummary: label.root,
    description: label,
    selectorSummary: label,
    pillars: ["code"],
    agents: Array.from({ length: roles }, (_, index) => ({
      id: `reviewer-${index}`,
      label: label.root,
      baseRole: "reviewer",
      displayLabel: label,
      localizedDescription: label,
    })),
    workflows: Array.from({ length: workflows }, (_, index) => ({
      id: `review-${index}`,
      label: label.root,
      description: label.root,
      displayLabel: label,
      localizedDescription: label,
      nodes: [],
    })),
    projectedCapabilities: { skills: 1, tools: 1, mcp: 1 },
    packageOwnedCapabilities: { skills: 1, tools: 0, mcp: 1 },
    configuration: { fields: 1, required: 1 },
  }
}

describe("Squad detail copy", () => {
  test("Chinese revisions, installation scopes and digests describe the same package", () => {
    const copy = detailCopy("zh-cn", squad(1, 1))
    expect(copy).toMatchObject({
      revision: "精确修订版",
      download: "下载这一精确修订版",
      downloadPreparing: "正在校验并接收这一精确修订版…",
      downloadFailed: "未能下载这一精确修订版。请检查网络后重试。",
      demoPinned: "演示固定修订版",
      scopeLabel: "安装范围说明",
      scopePrompt: "请在客户端明确选择安装范围",
      projectScope: "项目安装范围",
      globalScope: "用户全局安装范围",
      digest: "能力包 SHA-256 摘要",
      copyDigest: "复制摘要",
    })
    expect(copy.installHint).toContain("校验这一精确修订版，再由你选择安装范围")
    expect(copy.installOpening).toContain("选择安装范围")
    expect(copy.installBody).toContain("校验字节、摘要与结构，并要求你明确选择安装范围")
    expect(copy.installSteps[1][1]).toContain("重新计算摘要")
    expect(copy.proposedBody).toContain("内容摘要")
    expect(copy.capabilitiesBody).toContain("内置、默认与能力包自带引用")
    expect(copy.capabilityFacts).toEqual([
      ["完整 Skill 投影", "1 个唯一引用，其中 1 个属于能力包自带子集"],
      ["完整工具投影", "1 个唯一引用，其中 0 个属于能力包自带子集"],
      ["完整 MCP 投影", "1 个服务/工具/提示/资源引用，其中 1 个属于能力包自带子集"],
      ["配置要求", "1 个字段 · 1 个必填"],
    ])
  })

  test("English singular nouns and subset verbs agree with their own counts", () => {
    const copy = detailCopy("root", squad(1, 1))
    expect(copy.facts.slice(1)).toEqual([
      ["Agent roster", "1 declared role"],
      ["Declared workflows", "1 complete responsibility and dependency graph"],
      ["Full capability projection", "1 Skill · 1 tool · 1 MCP ref"],
    ])
    expect(copy.capabilityFacts).toEqual([
      ["Full Skill projection", "1 unique reference; 1 is the package-owned subset"],
      ["Full tool projection", "1 unique reference; 0 are the package-owned subset"],
      ["Full MCP projection", "1 server/tool/prompt/resource reference; 1 is the package-owned subset"],
      ["Configuration", "1 field · 1 required"],
    ])
  })

  test("English zero and plural counts cover each capability and the full roster", () => {
    const copy = detailCopy("root", {
      ...squad(8, 2),
      projectedCapabilities: { skills: 0, tools: 40, mcp: 3 },
      packageOwnedCapabilities: { skills: 0, tools: 2, mcp: 1 },
      configuration: { fields: 2, required: 0 },
    })
    expect(copy.facts.slice(1)).toEqual([
      ["Agent roster", "8 declared roles"],
      ["Declared workflows", "2 complete responsibility and dependency graphs"],
      ["Full capability projection", "0 Skills · 40 tools · 3 MCP refs"],
    ])
    expect(copy.capabilityFacts).toEqual([
      ["Full Skill projection", "0 unique references; 0 are the package-owned subset"],
      ["Full tool projection", "40 unique references; 2 are the package-owned subset"],
      ["Full MCP projection", "3 server/tool/prompt/resource references; 1 is the package-owned subset"],
      ["Configuration", "2 fields · 0 required"],
    ])
  })
})
