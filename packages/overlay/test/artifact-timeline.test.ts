import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { artifactTimelineItems } from "../src/services/artifact-timeline"

test("timeline data projects canonical point, range and background shapes", () => {
  const start = "2026-11-27T10:23:37.272Z"
  const end = "2026-11-27T10:23:43.892Z"
  expect(artifactTimelineItems([
    { id: "read", kind: "point", content: "Source read", start },
    { id: "run", kind: "range", content: "Actual run", start, end, group: "tools", color: "#123456" },
    { id: "span", kind: "background", content: "Recorded span", start, end },
  ])).toStrictEqual([
    { id: "read", type: "point", content: "Source read", start, group: undefined, style: undefined },
    { id: "run", type: "range", content: "Actual run", start, end, group: "tools", style: "background-color:#123456;border-color:#123456" },
    { id: "span", type: "background", content: "Recorded span", start, end, group: undefined, style: undefined },
  ])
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
