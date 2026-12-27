import { describe, expect, test } from "bun:test"
import { ApiError } from "../src/services/api"
import { continuousGoalReasonLabel } from "../src/utils/continuous-goal-presentation"
import {
  mcpPropertiesValid,
  validateMcpPropertyKeys,
  type McpForm,
} from "../src/components/settings/skill-market/mcp-add-draft"
import { skillSourceErrorNotice } from "../src/components/settings/skill-market/presentation"
import { usageModelCSV, type UsageModelCSVLabels } from "../src/services/usage-export"
import { setLocale } from "../src/utils/i18n"

const baseRemoteForm: McpForm = {
  name: "docs",
  type: "remote",
  transport: "streamable-http",
  url: "https://example.com/mcp",
  credentialType: "none",
  credentialName: "",
  credentialSecret: "",
  command: "",
  args: "",
  properties: [],
}

describe("Round 11 Wave 129 pure UI logic contracts", () => {
  test("AM-06: continuousGoalReasonLabel localizes provider_request_rejected prefix and retains detail", async () => {
    await setLocale("zh-CN")
    expect(continuousGoalReasonLabel("blocked", "provider_request_rejected: HTTP 400 bad request")).toBe(
      "连接失败: HTTP 400 bad request",
    )
    await setLocale("en-US")
    expect(continuousGoalReasonLabel("blocked", "provider_request_rejected: HTTP 400 bad request")).toBe(
      "Connection failed: HTTP 400 bad request",
    )
    expect(continuousGoalReasonLabel("complete", "provider_request_rejected: literal authored note")).toBe(
      "provider_request_rejected: literal authored note",
    )
  })

  test("AN-09 & AN-10: validateMcpPropertyKeys flags case-insensitive duplicates and invalid HTTP header tokens", () => {
    const duplicate = validateMcpPropertyKeys({
      ...baseRemoteForm,
      properties: [
        { key: "X-Custom-Token", value: "one" },
        { key: "x-custom-token", value: "two" },
      ],
    })
    expect(duplicate.get(1)).toBe("duplicate-key")
    expect(mcpPropertiesValid({ ...baseRemoteForm, properties: [{ key: "X-A", value: "1" }, { key: "x-a", value: "2" }] })).toBe(false)

    const invalidToken = validateMcpPropertyKeys({
      ...baseRemoteForm,
      properties: [
        { key: "Bad Header", value: "1" },
        { key: "X-Colon:Name", value: "2" },
        { key: "X-Valid_Header-1", value: "3" },
      ],
    })
    expect(invalidToken.get(0)).toBe("invalid-header-name")
    expect(invalidToken.get(1)).toBe("invalid-header-name")
    expect(invalidToken.size).toBe(2)

    expect(
      mcpPropertiesValid({
        ...baseRemoteForm,
        properties: [
          { key: "X-Valid-Header", value: "alpha" },
          { key: "X-Trace.ID", value: "beta" },
        ],
      }),
    ).toBe(true)
  })

  test("AN-11: skillSourceErrorNotice maps SkillInvalidError detail into concise primary notice", () => {
    const err = new ApiError(400, "Bad Request", {
      name: "SkillInvalidError",
      data: {
        message:
          'Remote Skill index https://example.com/index.json is unavailable or invalid. ([\n  {\n    "code": "invalid_type"\n  }\n])',
      },
    })
    const resolved = skillSourceErrorNotice(err)
    expect(resolved?.key).toBe("skill.issue_incomplete")
    expect(resolved?.vars?.()).toEqual({
      path: "Remote Skill index https://example.com/index.json is unavailable or invalid.",
    })
  })

  test("AN-12: usageModelCSV emits blank costUSD for fully unpriced rows and numeric 0 for priced zero-rate rows", () => {
    const labels: UsageModelCSVLabels = {
      period: "period",
      timeZone: "timeZone",
      start: "start",
      end: "end",
      provider: "provider",
      model: "model",
      calls: "calls",
      input: "input",
      output: "output",
      reasoning: "reasoning",
      cacheRead: "cacheRead",
      cacheWrite: "cacheWrite",
      total: "total",
      costUSD: "calculated_cost_usd",
      priced: "priced_tokens",
      unpriced: "unpriced_tokens",
      unknown: "unknown_tokens",
    }
    const csv = usageModelCSV(
      {
        period: "7d",
        timeZone: "UTC",
        current: { start: Date.UTC(2026, 11, 20), end: Date.UTC(2026, 11, 27) },
        models: [
          {
            providerID: "local",
            modelID: "unpriced-mock",
            summary: {
              calls: 2,
              costUSD: 0,
              tokens: { input: 100, output: 50, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 150 },
              billing: { pricedTokens: 0, unpricedTokens: 150, unknownTokens: 0 },
            },
          },
          {
            providerID: "local",
            modelID: "free-priced-tier",
            summary: {
              calls: 1,
              costUSD: 0,
              tokens: { input: 40, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 50 },
              billing: { pricedTokens: 50, unpricedTokens: 0, unknownTokens: 0 },
            },
          },
        ],
      },
      labels,
    )
    const unquote = (cell: string) => cell.replace(/^"(.*)"$/, "$1")
    const lines = csv.text.replace(/^\uFEFF/, "").trim().split("\r\n")
    expect(lines.length).toBe(3)
    const unpricedCols = lines[1]!.split(",").map(unquote)
    const freePricedCols = lines[2]!.split(",").map(unquote)
    // Column 13 is calculated_cost_usd
    expect(unpricedCols[13]).toBe("")
    expect(unpricedCols[14]).toBe("0")
    expect(unpricedCols[15]).toBe("150")
    expect(freePricedCols[13]).toBe("0")
    expect(freePricedCols[14]).toBe("50")
  })
})
