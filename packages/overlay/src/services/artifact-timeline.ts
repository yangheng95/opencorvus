import moment from "moment/dist/moment.js"
import type { DataGroup, DataItem, MomentConstructor1 } from "vis-timeline"
import type { InteractiveArtifactPayload } from "./interactive-artifact"

type TimelinePayload = Extract<InteractiveArtifactPayload, { renderer: "timeline@1" }>

export function artifactTimelineData(
  payload: Pick<TimelinePayload, "items" | "groups">,
  ungroupedLabel: string,
): { items: DataItem[]; groups: DataGroup[] } {
  const groupID = (id: string) => `group:${id}`
  const ungroupedID = "ungrouped"
  const hasUngrouped = payload.groups.length > 0 && payload.items.some((item) =>
    item.group === undefined && item.kind !== "background",
  )
  const groups: DataGroup[] = payload.groups.map((group) => ({ id: groupID(group.id), content: group.label }))
  if (hasUngrouped) groups.push({ id: ungroupedID, content: ungroupedLabel })
  const items: DataItem[] = payload.items.map((item) => ({
    id: item.id,
    content: item.content,
    group: item.group !== undefined ? groupID(item.group) : hasUngrouped && item.kind !== "background" ? ungroupedID : undefined,
    start: item.start,
    ...("end" in item ? { end: item.end } : {}),
    type: item.kind,
    style: item.color ? `background-color:${item.color};border-color:${item.color}` : undefined,
  }))
  return { items, groups }
}

// Moment locale modules register globally; keep the existing default while
// supplying each timeline with its own explicitly localized date instances.
const defaultLocale = moment.locale()
await import("moment/dist/locale/zh-cn.js")
moment.locale(defaultLocale)

export function createArtifactTimelinePresentation(locale: string) {
  const dateLocale = locale === "zh-CN" ? "zh-cn" : "en"
  const createMoment: MomentConstructor1 = (input, format, strict) => moment(input, format, strict).locale(dateLocale)
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "long" })
  return {
    moment: createMoment,
    timeZone: dates.resolvedOptions().timeZone,
    formatDateTime: (value: string) => dates.format(Date.parse(value)),
  }
}
