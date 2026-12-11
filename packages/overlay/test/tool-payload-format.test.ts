import { describe, expect, test } from "bun:test"
import {
  formatScalarToken,
  isInlineEmptyCollection,
  isInlineScalarArray,
  payloadInitialLimit,
  shouldAutoExpandPayloadNode,
  shouldCollapseCompletedToolOutput,
  summarizePayloadNode,
  unwrapSkillToolOutput,
} from "../src/utils/tool-payload-format"

describe("tool-payload-format", () => {
  test("detects empty arrays and objects for inline rendering", () => {
    expect(isInlineEmptyCollection([])).toBe("[]")
    expect(isInlineEmptyCollection({})).toBe("{}")
    expect(isInlineEmptyCollection([1])).toBeNull()
    expect(isInlineEmptyCollection({ a: 1 })).toBeNull()
    expect(isInlineEmptyCollection("")).toBeNull()
    expect(isInlineEmptyCollection(null)).toBeNull()
  })

  test("identifies compact scalar arrays for inline chip display", () => {
    expect(isInlineScalarArray(["work/report", "work/chart"])).toBe(true)
    expect(isInlineScalarArray([0, 1, 2, false, null])).toBe(true)
    expect(isInlineScalarArray([])).toBe(false)
    expect(isInlineScalarArray(["line1\nline2"])).toBe(false)
    expect(isInlineScalarArray([{ id: 1 }])).toBe(false)
    expect(isInlineScalarArray(["a", "b", "c", "d", "e", "f", "g", "h", "i"])).toBe(false)
  })

  test("formats distinct readable scalar tokens including zero, false, null, and empty string", () => {
    expect(formatScalarToken(0)).toBe("0")
    expect(formatScalarToken(false)).toBe("false")
    expect(formatScalarToken(null)).toBe("null")
    expect(formatScalarToken("")).toBe('""')
    expect(formatScalarToken("ok")).toBe("ok")
  })

  test("auto-expands artifact_search results and first four compact items while bounding deeper nodes", () => {
    const item = {
      artifact_locator_ref: "loc_1",
      artifact_type: "work/report",
      title: "Q4 Financial Analysis",
      path: "reports/q4.md",
      status: "published",
    }
    const results = [item, item, item, item, item]
    const payload = { results, complete: true, next_queries: [], pending_queries: [] }

    expect(shouldAutoExpandPayloadNode({ value: payload, depth: 0 })).toBe(true)
    expect(shouldAutoExpandPayloadNode({ value: results, depth: 1 })).toBe(true)
    expect(shouldAutoExpandPayloadNode({ value: item, depth: 2, inArray: true, indexInParent: 0 })).toBe(true)
    expect(shouldAutoExpandPayloadNode({ value: item, depth: 2, inArray: true, indexInParent: 3 })).toBe(true)
    expect(shouldAutoExpandPayloadNode({ value: item, depth: 2, inArray: true, indexInParent: 4 })).toBe(false)
    expect(shouldAutoExpandPayloadNode({ value: item, depth: 3, inArray: true, indexInParent: 0 })).toBe(false)
    expect(shouldAutoExpandPayloadNode({ value: [], depth: 1 })).toBe(false)
  })

  test("auto-expands compact nested leaf objects at depth 2 and uses bounded nested array pagination", () => {
    expect(shouldAutoExpandPayloadNode({ value: { status: "ok", count: 3, tags: ["a", "b"] }, depth: 2 })).toBe(true)
    expect(shouldAutoExpandPayloadNode({ value: { nested: { a: 1 } }, depth: 2 })).toBe(false)
    expect(payloadInitialLimit(0, true)).toBe(30)
    expect(payloadInitialLimit(1, true)).toBe(10)
    expect(payloadInitialLimit(1, false)).toBe(30)
  })

  test("produces lossless inline scalar previews for collapsed objects and arrays", () => {
    const objectPreview = summarizePayloadNode({
      artifact_locator_ref: "loc_01",
      artifact_type: "work/report",
      title: "Q4 Financial Analysis",
      status: "published",
      extra: { deep: true },
    })
    expect(objectPreview).toBe("title: Q4 Financial Analysis · artifact_type: work/report · status: published")

    const arrayPreview = summarizePayloadNode([
      { title: "Q4 Report", status: "published" },
      { title: "Revenue Chart", status: "published" },
      { name: "Summary Table" },
    ])
    expect(arrayPreview).toBe("Q4 Report · Revenue Chart · Summary Table")

    expect(summarizePayloadNode({ a: 0, b: false })).toBe("a: 0 · b: false")
    expect(summarizePayloadNode([])).toBe("")
  })

  test("auto-collapses completed native skill, mission_skill, and capability_search outputs without misclassifying MCP", () => {
    expect(shouldCollapseCompletedToolOutput({ toolKey: "skill", status: "completed" })).toBe(true)
    expect(shouldCollapseCompletedToolOutput({ toolKey: "missionskill", status: "completed" })).toBe(true)
    expect(
      shouldCollapseCompletedToolOutput({
        toolKey: "capabilitysearch",
        status: "completed",
        identityKind: "capability_search",
      }),
    ).toBe(true)
    expect(shouldCollapseCompletedToolOutput({ toolKey: "skill", status: "running" })).toBe(false)
    expect(shouldCollapseCompletedToolOutput({ toolKey: "skill", status: "error" })).toBe(false)
    expect(shouldCollapseCompletedToolOutput({ toolKey: "skill", status: "completed", identityKind: "mcp" })).toBe(false)
    expect(shouldCollapseCompletedToolOutput({ toolKey: "artifactsearch", status: "completed" })).toBe(false)
  })

  test("unwraps skill_content and skill_file XML envelopes for readable view while keeping non-wrapped text untouched", () => {
    expect(
      unwrapSkillToolOutput('<skill_content name="work-artifacts">\n# Skill: work-artifacts\nBody line\n</skill_content>'),
    ).toBe("# Skill: work-artifacts\nBody line")
    expect(
      unwrapSkillToolOutput('<skill_file name="work-artifacts" path="references/docx.md">\n1: Heading\n</skill_file>'),
    ).toBe("1: Heading")
    expect(unwrapSkillToolOutput("Plain output text")).toBeUndefined()
  })
})
