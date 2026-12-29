import { describe, expect, test } from "bun:test"
import { parseSvgIntrinsicSize, isSvgImageSource } from "../src/utils/svg-dimensions"
import { visibleChangeStatusFilters } from "../src/utils/review-viewed"
import { routeAcceptsOptionalProjectDirectory } from "@opencorvus-ai/transport-protocol"

describe("Round 41 Wave 196 pure logic contracts (FB-02, FB-05, EZ-08)", () => {
  test("FB-02: parseSvgIntrinsicSize resolves viewBox-only and percentage-sized SVG dimensions", () => {
    const viewBoxOnly = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540"><rect width="960" height="540"/></svg>`
    expect(parseSvgIntrinsicSize(viewBoxOnly)).toEqual({ width: 960, height: 540 })

    const pctWithViewBox = `<svg width="100%" height="100%" viewBox="0, 0, 1280, 720"></svg>`
    expect(parseSvgIntrinsicSize(pctWithViewBox)).toEqual({ width: 1280, height: 720 })

    const explicitPx = `<svg width="640px" height="480px" viewBox="0 0 100 100"></svg>`
    expect(parseSvgIntrinsicSize(explicitPx)).toEqual({ width: 640, height: 480 })

    expect(isSvgImageSource({ src: "blob:http://127.0.0.1/abc", title: "diagram.svg · Harbor/diagram.svg" })).toBe(true)
    expect(isSvgImageSource({ src: "data:image/svg+xml;base64,PHN2Zz4=" })).toBe(true)
    expect(isSvgImageSource({ src: "blob:http://127.0.0.1/abc", title: "photo.png" })).toBe(false)
  })

  test("FB-05: visibleChangeStatusFilters hides zero-count statuses while retaining all, present, and active filters", () => {
    expect(visibleChangeStatusFilters({ all: 2, modified: 1, added: 1, deleted: 0, conflicted: 0, changed: 0 }, "all")).toEqual([
      "all",
      "modified",
      "added",
    ])
    expect(visibleChangeStatusFilters({ all: 2, modified: 1, added: 1, deleted: 0 }, "deleted")).toEqual([
      "all",
      "modified",
      "added",
      "deleted",
    ])
  })

  test("EZ-08: routeAcceptsOptionalProjectDirectory covers all global GET routes declaring ?directory=", () => {
    const globalOptionalDirectoryPaths = [
      "/session/global",
      "/global/tasks",
      "/global/welcome-suggestions",
      "/global/composer-expert-squads",
      "/mission",
      "/work-ledger",
      "/work-ledger/archive",
      "/space/artifacts",
      "/space/artifacts/art_123",
      "/global/rsi/overview",
      "/global/rsi/generations",
      "/global/rsi/generation/diff",
      "/global/rsi/skills",
      "/global/rsi/conversations",
      "/global/rsi/asset",
      "/gateway/rsi/overview",
      "/gateway/rsi/generations",
      "/gateway/rsi/generation/diff",
      "/gateway/rsi/skills",
      "/gateway/rsi/conversations",
      "/gateway/rsi/asset",
    ]
    for (const routePath of globalOptionalDirectoryPaths) {
      expect(routeAcceptsOptionalProjectDirectory(routePath, "GET")).toBe(true)
    }
  })
})
