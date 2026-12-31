import { expect, test } from "bun:test"
import { artifactTimelineData } from "../src/services/artifact-timeline"
import { artifactExports } from "../src/services/artifact-export"
import type { InteractiveArtifactPayload } from "../src/services/interactive-artifact"

function timelineRecords(...args: Parameters<typeof artifactTimelineData>) {
  const { items, groups } = artifactTimelineData(...args)
  return {
    items: items.map(({ id, type, content, start, end, group }) => ({ id, type, content, start, end, group })),
    groups,
  }
}

test("timeline data projects canonical point, range and background shapes", () => {
  const start = "2026-11-27T10:23:37.272Z"
  const end = "2026-11-27T10:23:43.892Z"
  expect(timelineRecords({ groups: [{ id: "tools", label: "Tools" }], items: [
    { id: "read", kind: "point", content: "Source read", start },
    { id: "run", kind: "range", content: "Actual run", start, end, group: "tools", color: "#123456" },
    { id: "span", kind: "background", content: "Recorded span", start, end },
  ] }, "Ungrouped")).toStrictEqual({ items: [
    { id: "read", type: "point", content: "Source read", start, end: undefined, group: "ungrouped" },
    { id: "run", type: "range", content: "Actual run", start, end, group: "group:tools" },
    { id: "span", type: "background", content: "Recorded span", start, end, group: undefined },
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
  expect(timelineRecords({ groups: [], items: [
    { id: "first", kind: "point", content: "First", start },
    { id: "range", kind: "range", content: "Range", start, end },
    { id: "span", kind: "background", content: "Window", start, end },
  ] }, "未分组")).toEqual({ groups: [], items: [
    { id: "first", type: "point", content: "First", start, end: undefined, group: undefined },
    { id: "range", type: "range", content: "Range", start, end, group: undefined },
    { id: "span", type: "background", content: "Window", start, end, group: undefined },
  ] })
})

test("declared groups project scoped backgrounds and preserve authored labels", () => {
  const start = "2026-12-07T08:30:00+08:00", end = "2026-12-07T09:30:00+08:00"
  expect(timelineRecords({ groups: [{ id: "qa", label: "检验组" }], items: [
    { id: "point", kind: "point", content: "样品检查", start, group: "qa" },
    { id: "span", kind: "background", content: "检验窗口", start, end, group: "qa" },
  ] }, "未分组")).toEqual({ groups: [{ id: "group:qa", content: "检验组" }], items: [
    { id: "point", type: "point", content: "样品检查", start, end: undefined, group: "group:qa" },
    { id: "span", type: "background", content: "检验窗口", start, end, group: "group:qa" },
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
      {
        id: "qa-2", content: "跨年复核", kind: "range", group: "qa", color: "#157F81",
        start: "2026-12-31T23:51:00+08:00", end: "2027-01-01T00:07:00+08:00",
      },
    ],
  }
  const data = artifactTimelineData(payload, "未分组")
  data.items[0]!.group = "native-changed"
  data.groups[0]!.content = "Changed native label"
  expect({ group: data.items[0]!.group, label: data.groups[0]!.content }).toEqual({ group: "native-changed", label: "Changed native label" })
  const file = artifactExports(payload)[0]!
  if (!("text" in file)) throw new Error("Timeline export must provide CSV text")
  expect(file.mime).toBe("text/csv;charset=utf-8")
  expect(file.text).toBe([
    '"id","content","start","end","group","groupLabel","kind","color"',
    `"qa-1","样品检查","${start}","","qa","检验组","point",""`,
    `"all-1","独立事件","${start}","","","","point",""`,
    '"qa-2","跨年复核","2026-12-31T23:51:00+08:00","2027-01-01T00:07:00+08:00","qa","检验组","range","#157F81"',
  ].join("\r\n"))
})
