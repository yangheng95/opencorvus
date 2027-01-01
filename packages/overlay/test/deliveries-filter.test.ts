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
      { title: "checkout-mobile.png", ownerID: "ui-agent", ownerRole: "assistant", ownerLabel: "QA pass", source: "browser" },
      { title: "terminal-error.png", ownerID: "coder-1", ownerRole: "assistant", ownerLabel: "Build step", source: "desktop" },
      { title: "checkout-mobile.png", ownerID: "user", ownerRole: "user", ownerLabel: "North", source: "file" },
    ]
    expect(filterScreenshotItems(screenshots, "", "用户")).toHaveLength(3)
    expect(filterScreenshotItems(screenshots, "用户 north mobile", "用户")).toEqual([screenshots[2]])
    expect(filterScreenshotItems(screenshots, "ui-agent mobile", "用户").map((item) => item.title)).toEqual([
      "checkout-mobile.png",
    ])
    expect(filterScreenshotItems(screenshots, "desktop build", "用户").map((item) => item.title)).toEqual([
      "terminal-error.png",
    ])
  })
})
