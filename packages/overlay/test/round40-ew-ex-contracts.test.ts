import { describe, expect, test } from "bun:test"
import { ApiError } from "../src/services/api"
import { parseBrowserFrame } from "../src/services/browser"
import {
  computeReadableTimelineAxis,
  timelineAxisMajorIntervalMs,
  timelineAxisMajorSampleLabel,
  timelineAxisSampleLabel,
} from "../src/services/artifact-timeline"
import {
  connectionSummary,
  customProviderDisplayStatus,
  type ProviderTestObservation,
} from "../src/components/settings/providers/model"
import { serializeQuotationTree, type QuotationTreeNode } from "../src/utils/quotation-selection"
import { t } from "../src/utils/i18n"

describe("Round 40 Wave 196 overlay pure contracts (EW-02, EW-03, EX-01, EX-05)", () => {
  test("EW-02: provider_disabled response projects neutral Disabled badge instead of red Connection failed", () => {
    const disabledBody = {
      ok: false,
      status: "error",
      code: "provider_disabled",
      providerID: "secondary-mock",
      modelID: "",
      message: "Provider secondary-mock is disabled by configuration.",
      output: "",
    }
    const observation: ProviderTestObservation = {
      kind: "error",
      error: new ApiError("POST /provider/secondary-mock/test", 400, disabledBody),
    }

    expect(connectionSummary(observation)).toBe("provider.test.provider_disabled")
    expect(customProviderDisplayStatus(undefined, observation)).toEqual({
      tone: "neutral",
      label: t("channel.status.disabled"),
    })

    const transportFailure: ProviderTestObservation = {
      kind: "result",
      result: {
        ok: false,
        status: "error",
        code: "request_failed",
        providerID: "secondary-mock",
        modelID: "m",
        message: "Connection refused",
        output: "",
      },
    }
    expect(customProviderDisplayStatus(undefined, transportFailure)).toEqual({
      tone: "bad",
      label: t("provider.test.failed"),
    })
  })

  test("quotation data retains cancellation boundaries across items and a partial table row", () => {
    const removed: QuotationTreeNode = {
      kind: "element", tag: "DEL",
      children: [{ kind: "element", tag: "STRONG", children: [{ kind: "text", text: "125" }] }],
    }
    const items: QuotationTreeNode = { kind: "fragment", children: [
      { kind: "element", tag: "LI", children: [removed] },
      { kind: "element", tag: "LI", children: [{ kind: "text", text: "19" }] },
    ] }
    const cells: QuotationTreeNode = { kind: "fragment", children: [
      { kind: "element", tag: "TD", children: [{ kind: "text", text: "Entry" }] },
      { kind: "element", tag: "TD", children: [removed, { kind: "text", text: " 8" }] },
    ] }
    expect(serializeQuotationTree(items, "125\n19")).toBe("~~125~~\n19")
    expect(serializeQuotationTree(cells, "Entry\t125 8")).toBe("Entry\t~~125~~ 8")
  })

  test("EW-03: quotation tree serializer preserves table tabs, math source, and code indentation without phantom blank lines", () => {
    const tree: QuotationTreeNode = {
      kind: "fragment",
      children: [
        { kind: "element", tag: "H3", children: [{ kind: "text", text: "Quarterly Metrics" }] },
        { kind: "text", text: "\n  " },
        {
          kind: "element",
          tag: "TABLE",
          children: [
            { kind: "text", text: "\n    " },
            {
              kind: "element",
              tag: "THEAD",
              children: [
                { kind: "text", text: "\n      " },
                {
                  kind: "element",
                  tag: "TR",
                  children: [
                    { kind: "text", text: "\n        " },
                    { kind: "element", tag: "TH", children: [{ kind: "text", text: "Metric" }] },
                    { kind: "text", text: "\n        " },
                    { kind: "element", tag: "TH", children: [{ kind: "text", text: "Q3" }] },
                    { kind: "text", text: "\n        " },
                    { kind: "element", tag: "TH", children: [{ kind: "text", text: "Q4" }] },
                    { kind: "text", text: "\n      " },
                  ],
                },
                { kind: "text", text: "\n    " },
              ],
            },
            { kind: "text", text: "\n    " },
            {
              kind: "element",
              tag: "TBODY",
              children: [
                {
                  kind: "element",
                  tag: "TR",
                  children: [
                    { kind: "element", tag: "TD", children: [{ kind: "text", text: "Revenue" }] },
                    { kind: "element", tag: "TD", children: [{ kind: "text", text: "120" }] },
                    { kind: "element", tag: "TD", children: [{ kind: "text", text: "145" }] },
                  ],
                },
              ],
            },
          ],
        },
        { kind: "text", text: "\n" },
        {
          kind: "element",
          tag: "P",
          children: [
            { kind: "text", text: "Growth: " },
            {
              kind: "element",
              tag: "SPAN",
              mathSource: "$\\Delta = 25$",
              children: [
                { kind: "element", tag: "SPAN", katexMathml: true, children: [{ kind: "text", text: "duplicated" }] },
                { kind: "text", text: "Δ = 25" },
              ],
            },
          ],
        },
        {
          kind: "element",
          tag: "PRE",
          children: [{ kind: "text", text: "  const x = 1\n    return x" }],
        },
      ],
    }

    expect(serializeQuotationTree(tree, "fallback")).toBe(
      "Quarterly Metrics\nMetric\tQ3\tQ4\nRevenue\t120\t145\nGrowth: $\\Delta = 25$\n  const x = 1\n    return x",
    )
  })

  test("EX-01: parseBrowserFrame preserves valid non-negative integer navigation and rejects invalid navigation", () => {
    const base = {
      sessionId: "br_1",
      tabId: "tab_1",
      url: "http://127.0.0.1:26125/rotation",
      title: "Rotation",
      width: 1280,
      height: 720,
      mimeType: "image/jpeg",
      dataBase64: "AAAA",
      timestamp: 1_700_000_000_000,
    }
    expect(parseBrowserFrame(JSON.stringify({ ...base, navigation: 2 }))?.navigation).toBe(2)
    expect(parseBrowserFrame(JSON.stringify(base))?.navigation).toBeUndefined()
    expect(parseBrowserFrame(JSON.stringify({ ...base, navigation: -1 }))).toBeUndefined()
    expect(parseBrowserFrame(JSON.stringify({ ...base, navigation: 1.5 }))).toBeUndefined()
  })

  test("EX-05: computeReadableTimelineAxis promotes hour scale to day when major day headings would collide", () => {
    const spanMs = 3.5 * 86_400_000
    const narrowWidth = 340 // ~97 px/day: fits minor "23:59" (50 px) at 12h, but collides major "Wed 30 Dec" (116 px)
    expect(timelineAxisMajorIntervalMs("hour")).toBe(86_400_000)
    expect(timelineAxisMajorSampleLabel("hour", "en-US")).toBe("Wed 30 Dec")
    expect(timelineAxisMajorSampleLabel("hour", "zh-CN")).toBe("12月30日 周三")
    expect(timelineAxisSampleLabel("hour", "en-US")).toBe("23:59")

    const axisNarrow = computeReadableTimelineAxis(
      spanMs,
      narrowWidth,
      () => 48,
      (scale) => (scale === "hour" || scale === "minute" ? 116 : 96),
    )
    expect(axisNarrow?.scale).toBe("day")

    const wideWidth = 980 // ~280 px/day: fits both minor hour labels and major day headings comfortably
    const axisWide = computeReadableTimelineAxis(
      spanMs,
      wideWidth,
      () => 48,
      (scale) => (scale === "hour" || scale === "minute" ? 116 : 96),
    )
    expect(axisWide?.scale).toBe("hour")
  })
})
