import { describe, expect, test } from "bun:test"
import { filterDeliveries, filterScreenshotItems } from "../src/utils/deliveries-filter"

describe("deliveries-filter", () => {
  const deliveries = [
    { kind: "resource" as const, title: "reports/q4-summary.md", description: "Quarterly report", snapshotLabel: "v2" },
    { kind: "resource" as const, title: "assets/chart.png", description: "Revenue chart" },
    { kind: "interactive" as const, title: "Interactive Dashboard", description: "Metrics explorer" },
  ]

  test("filters deliveries by kind and multi-token search query", () => {
    expect(filterDeliveries(deliveries, { query: "", kind: "all" })).toHaveLength(3)
    expect(filterDeliveries(deliveries, { query: "", kind: "interactive" }).map((item) => item.title)).toEqual([
      "Interactive Dashboard",
    ])
    expect(filterDeliveries(deliveries, { query: "q4 v2", kind: "resource" }).map((item) => item.title)).toEqual([
      "reports/q4-summary.md",
    ])
  })

  test("filters screenshots across title, owner, label, and source", () => {
    const screenshots = [
      { title: "checkout-mobile.png", ownerID: "ui-agent", label: "QA pass", source: "browser" },
      { title: "terminal-error.png", ownerID: "coder-1", label: "Build step", source: "desktop" },
    ]
    expect(filterScreenshotItems(screenshots, "")).toHaveLength(2)
    expect(filterScreenshotItems(screenshots, "ui-agent mobile").map((item) => item.title)).toEqual([
      "checkout-mobile.png",
    ])
    expect(filterScreenshotItems(screenshots, "desktop build").map((item) => item.title)).toEqual([
      "terminal-error.png",
    ])
  })
})
