import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { artifactTimelineData, computeFittedTimelineWindow } from "../src/services/artifact-timeline"
import { artifactExports } from "../src/services/artifact-export"
import type { InteractiveArtifactPayload } from "../src/services/interactive-artifact"

test("timeline data projects canonical point, range and background shapes", () => {
  const start = "2026-11-27T10:23:37.272Z"
  const end = "2026-11-27T10:23:43.892Z"
  expect(artifactTimelineData({ groups: [{ id: "tools", label: "Tools" }], items: [
    { id: "read", kind: "point", content: "Source read", start },
    { id: "run", kind: "range", content: "Actual run", start, end, group: "tools", color: "#123456" },
    { id: "span", kind: "background", content: "Recorded span", start, end },
  ] }, "Ungrouped")).toStrictEqual({ items: [
    { id: "read", type: "point", content: "Source read", start, group: "ungrouped", style: undefined },
    { id: "run", type: "range", content: "Actual run", start, end, group: "group:tools", style: "background-color:#123456;border-color:#123456" },
    { id: "span", type: "background", content: "Recorded span", start, end, group: undefined, style: undefined },
  ], groups: [{ id: "group:tools", content: "Tools" }, { id: "ungrouped", content: "Ungrouped" }] })
})

test.each(["未分组", "Ungrouped"])("mixed events share their explicit native row named %s", (label) => {
  const start = "2026-12-07T08:30:00+08:00", end = "2026-12-07T09:30:00+08:00"
  const data = artifactTimelineData({ groups: [{ id: "dispatch", label: "出库组" }], items: [
    { id: "department", kind: "point", content: "出库交接", group: "dispatch", start },
    { id: "milestone", kind: "point", content: "全体启动 · CAFÉ-Ω", start },
    { id: "review", kind: "range", content: "跨部门联审", start, end },
    { id: "background", kind: "background", content: "协作窗口", start, end },
  ] }, label)
  expect(data.groups).toEqual([{ id: "group:dispatch", content: "出库组" }, { id: "ungrouped", content: label }])
  expect(data.items.map(({ id, group, type }) => ({ id, group, type }))).toEqual([
    { id: "department", group: "group:dispatch", type: "point" },
    { id: "milestone", group: "ungrouped", type: "point" },
    { id: "review", group: "ungrouped", type: "range" },
    { id: "background", group: undefined, type: "background" },
  ])
})

test("fully ungrouped points and ranges retain the native default row and global background", () => {
  const start = "2026-12-07T08:30:00+08:00", end = "2026-12-07T09:30:00+08:00"
  expect(artifactTimelineData({ groups: [], items: [
    { id: "first", kind: "point", content: "First", start },
    { id: "range", kind: "range", content: "Range", start, end },
    { id: "span", kind: "background", content: "Window", start, end },
  ] }, "未分组")).toEqual({ groups: [], items: [
    { id: "first", type: "point", content: "First", start, group: undefined, style: undefined },
    { id: "range", type: "range", content: "Range", start, end, group: undefined, style: undefined },
    { id: "span", type: "background", content: "Window", start, end, group: undefined, style: undefined },
  ] })
})

test("declared groups project scoped backgrounds and preserve authored labels", () => {
  const start = "2026-12-07T08:30:00+08:00", end = "2026-12-07T09:30:00+08:00"
  expect(artifactTimelineData({ groups: [{ id: "qa", label: "检验组" }], items: [
    { id: "point", kind: "point", content: "样品检查", start, group: "qa" },
    { id: "span", kind: "background", content: "检验窗口", start, end, group: "qa" },
  ] }, "未分组")).toEqual({ groups: [{ id: "group:qa", content: "检验组" }], items: [
    { id: "point", type: "point", content: "样品检查", start, group: "group:qa", style: undefined },
    { id: "span", type: "background", content: "检验窗口", start, end, group: "group:qa", style: undefined },
  ] })
})

test("authored native-reserved group names and independent events receive distinct native identities", () => {
  const start = "2026-12-07T08:30:00+08:00"
  const ids = ["__ungrouped__", "__background__", "ungrouped", "group:qa"]
  const data = artifactTimelineData({
    groups: ids.map((id) => ({ id, label: id })),
    items: [...ids.map((group, index) => ({ id: `item-${index}`, content: `原组 ${index}`, kind: "point" as const, start, group })),
      { id: "independent", content: "独立事件", kind: "point", start }],
  }, "未分组")
  expect(data.groups).toEqual([
    { id: "group:__ungrouped__", content: "__ungrouped__" },
    { id: "group:__background__", content: "__background__" },
    { id: "group:ungrouped", content: "ungrouped" },
    { id: "group:group:qa", content: "group:qa" },
    { id: "ungrouped", content: "未分组" },
  ])
  expect(data.items.map(({ id, group }) => ({ id, group }))).toEqual([
    { id: "item-0", group: "group:__ungrouped__" },
    { id: "item-1", group: "group:__background__" },
    { id: "item-2", group: "group:ungrouped" },
    { id: "item-3", group: "group:group:qa" },
    { id: "independent", group: "ungrouped" },
  ])
})

test("published CSV retains original group fields while native projection data changes", () => {
  const start = "2026-12-07T08:30:00+08:00"
  const payload: Extract<InteractiveArtifactPayload, { renderer: "timeline@1" }> = {
    schemaVersion: "1", renderer: "timeline@1", title: "Original groups", groups: [{ id: "qa", label: "检验组" }],
    items: [
      { id: "qa-1", content: "样品检查", kind: "point", start, group: "qa" },
      { id: "all-1", content: "独立事件", kind: "point", start },
    ],
  }
  const data = artifactTimelineData(payload, "未分组")
  data.items[0]!.group = "native-changed"
  data.groups[0]!.content = "Changed native label"
  expect({ group: data.items[0]!.group, label: data.groups[0]!.content }).toEqual({ group: "native-changed", label: "Changed native label" })
  const file = artifactExports(payload)[0]!
  if (!("text" in file)) throw new Error("Timeline export must provide CSV text")
  expect(file.mime).toBe("text/csv;charset=utf-8")
  expect(file.text).toBe(`"id","content","start","end","group"\r\n"qa-1","样品检查","${start}","","qa"\r\n"all-1","独立事件","${start}","",""`)
})

test.each([
  {
    zone: "UTC",
    en: ["Jan 15, 2026, 1:02:03 AM UTC", "Jul 15, 2026, 1:02:03 AM UTC"],
    zh: ["2026年1月15日 UTC 01:02:03", "2026年7月15日 UTC 01:02:03"],
  },
  {
    zone: "Asia/Shanghai",
    en: ["Jan 15, 2026, 9:02:03 AM GMT+8", "Jul 15, 2026, 9:02:03 AM GMT+8"],
    zh: ["2026年1月15日 GMT+8 09:02:03", "2026年7月15日 GMT+8 09:02:03"],
  },
  {
    zone: "America/New_York",
    en: ["Jan 14, 2026, 8:02:03 PM EST", "Jul 14, 2026, 9:02:03 PM EDT"],
    zh: ["2026年1月14日 GMT-5 20:02:03", "2026年7月14日 GMT-4 21:02:03"],
  },
])("timeline local dates identify their display zone and seasonal offsets in $zone", ({ zone, en, zh }) => {
  const moduleURL = new URL("../src/services/artifact-timeline.ts", import.meta.url).href
  const result = execFileSync(process.execPath, ["-e", `
    const { createArtifactTimelinePresentation } = await import(${JSON.stringify(moduleURL)})
    const instants = ["2026-01-15T01:02:03Z", "2026-07-15T01:02:03Z"]
    console.log(JSON.stringify(["en-US", "zh-CN"].map((locale) => {
      const presentation = createArtifactTimelinePresentation(locale)
      return { locale, zone: presentation.timeZone, dates: instants.map(presentation.formatDateTime) }
    })))
  `], { env: { ...process.env, TZ: zone }, encoding: "utf8", timeout: 10_000 })
  expect(JSON.parse(result)).toEqual([
    { locale: "en-US", zone, dates: en },
    { locale: "zh-CN", zone, dates: zh },
  ])
})

test("fitted timeline window expands right margin so milestone point labels fit inside wide and narrow panes", () => {
  const jan = Date.parse("2026-01-10T00:00:00Z")
  const feb = Date.parse("2026-02-14T00:00:00Z")
  const mar = Date.parse("2026-03-28T00:00:00Z")
  const items = [
    { start: jan, kind: "point" as const, pixelWidth: 160 },
    { start: feb, kind: "point" as const, pixelWidth: 180 },
    { start: mar, kind: "point" as const, pixelWidth: 200 },
  ]
  for (const canvasWidth of [700, 340]) {
    const win = computeFittedTimelineWindow({ items, canvasWidth, paddingPx: 16 })
    expect(win).toBeDefined()
    const span = win!.end - win!.start
    for (const item of items) {
      const leftPx = ((item.start - win!.start) / span) * canvasWidth
      const rightPx = leftPx + item.pixelWidth
      expect(leftPx).toBeGreaterThanOrEqual(15.5)
      expect(rightPx).toBeLessThanOrEqual(canvasWidth - 15.5)
    }
  }
})

test("fitted timeline window balances range and box items and handles single-instant timelines", () => {
  const day = 24 * 60 * 60 * 1000
  const start = Date.parse("2026-01-01T00:00:00Z")
  const rangeWin = computeFittedTimelineWindow({
    canvasWidth: 600,
    paddingPx: 16,
    items: [
      { start, kind: "box", pixelWidth: 120 },
      { start: start + 10 * day, end: start + 20 * day, kind: "range", pixelWidth: 100 },
    ],
  })
  expect(rangeWin).toBeDefined()
  const rangeSpan = rangeWin!.end - rangeWin!.start
  const boxCenterPx = ((start - rangeWin!.start) / rangeSpan) * 600
  const rangeEndPx = ((start + 20 * day - rangeWin!.start) / rangeSpan) * 600
  expect(boxCenterPx - 60).toBeGreaterThanOrEqual(15.5)
  expect(rangeEndPx).toBeLessThanOrEqual(600 - 15.5)

  const singleWin = computeFittedTimelineWindow({
    canvasWidth: 400,
    paddingPx: 16,
    items: [{ start, kind: "point", pixelWidth: 160 }],
  })
  expect(singleWin).toBeDefined()
  expect(singleWin!.end - singleWin!.start).toBe(day)
  const singleLeftPx = ((start - singleWin!.start) / day) * 400
  expect(singleLeftPx).toBeGreaterThanOrEqual(16)
  expect(singleLeftPx + 160).toBeLessThanOrEqual(400 - 16)
})

test("fitted timeline window honors authored viewport while keeping contained point labels unclipped", () => {
  const viewport = {
    start: Date.parse("2026-01-01T00:00:00Z"),
    end: Date.parse("2026-04-01T00:00:00Z"),
  }
  const items = [
    { start: Date.parse("2026-01-15T09:00:00Z"), kind: "point" as const, pixelWidth: 160 },
    { start: Date.parse("2026-03-26T09:00:00Z"), kind: "point" as const, pixelWidth: 180 },
    // Outside the authored viewport: should not pull the initial window to next year
    { start: Date.parse("2027-06-01T00:00:00Z"), kind: "point" as const, pixelWidth: 140 },
  ]
  const win = computeFittedTimelineWindow({ items, canvasWidth: 308, paddingPx: 16, viewport })
  expect(win).toBeDefined()
  expect(win!.start).toBeLessThanOrEqual(viewport.start)
  expect(win!.end).toBeGreaterThan(viewport.end)
  expect(win!.end).toBeLessThan(Date.parse("2027-01-01T00:00:00Z"))
  const span = win!.end - win!.start
  const marLeftPx = ((items[1]!.start - win!.start) / span) * 308
  expect(marLeftPx + items[1]!.pixelWidth).toBeLessThanOrEqual(308 - 15.5)
})
