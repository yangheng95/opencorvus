import { expect, test } from "bun:test"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { artifactFilename, artifactLabelFilename, artifactExports, artifactExportFilenames, ArtifactFilenameLimitError } from "../src/services/artifact-export"
import type { InteractiveArtifactPayload } from "../src/services/interactive-artifact"

test("authored labels preserve all segments through the current portable filename policy", () => {
  expect([
    "合成活动时间线｜按场地分组 · Asia/Shanghai（UTC+08:00）",
    " North\\South/report?.csv ", "CON.png", "界/😀.csv",
  ].map(artifactLabelFilename)).toEqual([
    "合成活动时间线｜按场地分组 · Asia_Shanghai（UTC+08_00）",
    "North_South_report_.csv", "_CON.png", "界_😀.csv",
  ])
})

test.each([
  ["document@1", "报告_Asia_Shanghai_2026.md", "# Original"],
  ["diagram@1", "报告_Asia_Shanghai_2026.mmd", "flowchart LR\n  A-->B"],
] as const)("%s exports a complete authored label and original content", (renderer, filename, original) => {
  const base = { schemaVersion: "1" as const, title: "报告/Asia\\Shanghai:2026" }
  const payload: InteractiveArtifactPayload = renderer === "document@1"
    ? { ...base, renderer, markdown: original }
    : { ...base, renderer, source: original }
  expect(artifactExports(payload)).toEqual([{ filename, mime: renderer === "document@1" ? "text/markdown" : "text/plain", text: original }])
})

test("timeline filenames retain the full authored label and original interval fields", () => {
  expect(artifactExports({
    schemaVersion: "1", title: "报告/Asia\\Shanghai:2026", renderer: "timeline@1",
    groups: [{ id: "a", label: "会场A" }],
    items: [{ id: "E1", content: "开场,欢迎", group: "a", kind: "range", start: "2026-12-14T09:00:00+08:00", end: "2026-12-14T10:00:00+08:00" }],
  })).toEqual([{
    filename: "报告_Asia_Shanghai_2026.csv", mime: "text/csv;charset=utf-8",
    text: '"id","content","start","end","group"\r\n"E1","开场,欢迎","2026-12-14T09:00:00+08:00","2026-12-14T10:00:00+08:00","a"',
  }])
})

test("an explicit code path retains its real file identity alongside an authored label", () => {
  expect(artifactExports({
    schemaVersion: "1", title: "报告/Asia\\Shanghai:2026", renderer: "code@1",
    language: "python", filename: "src/worker.py", source: "print(42)", editable: true,
  })).toEqual([{ filename: "worker.py", mime: "text/plain", text: "print(42)" }])
})

test("portable download names retain valid identities and use the shared Windows component policy", () => {
  expect([
    "逐行 #1 [账本]+%20.csv", "folder/ready:report.txt", "CON.png", "nul", "COM¹.log", "COM10", " report.. ",
  ].map(artifactFilename)).toEqual([
    "逐行 #1 [账本]+%20.csv", "ready_report.txt", "_CON.png", "_nul", "_COM¹.log", "COM10", "report",
  ])
})

test("bounded allocation retains original candidates before assigning collision suffixes", () => {
  const first = "界".repeat(6) + ".csv"
  const reserved = "界".repeat(4) + " (2).csv"
  expect(artifactExportFilenames([first, first, reserved], { byteLimit: 20 })).toEqual([
    "界".repeat(5) + ".csv", "界".repeat(4) + " (3).csv", reserved,
  ])
})

test("clipping keeps complete code points, extensions and valid Windows components", () => {
  const actual = artifactExportFilenames(["confluence.txt", "😀😀.x"], { byteLimit: 7 })
  expect(actual).toEqual(["_co.txt", "😀.x"])
  expect(actual.map((name) => classifyEntryBasename(name, true))).toEqual(["valid", "valid"])
  expect(actual.map((name) => new TextEncoder().encode(name).byteLength)).toEqual([7, 6])
  expect(artifactExportFilenames(["ready.txt"], { byteLimit: Number.MAX_SAFE_INTEGER })).toEqual(["ready.txt"])
})

test("a complete attachment-sized collection has distinct bounded case-independent names", () => {
  const actual = artifactExportFilenames(Array(128).fill("报告.csv"), { byteLimit: 200 })
  expect(actual).toEqual(["报告.csv", ...Array.from({ length: 127 }, (_, index) => `报告 (${index + 2}).csv`)])
  expect(new Set(actual.map((name) => name.toLowerCase())).size).toBe(128)
})

test("an extension that cannot fit returns the explicit filename budget error", () => {
  expect(() => artifactExportFilenames(["original.xlsx"], { byteLimit: 5 }))
    .toThrow(expect.objectContaining({ name: "ArtifactFilenameLimitError", filename: "original.xlsx", byteLimit: 5 }))
  expect(() => artifactExportFilenames(["😀.txt"], { byteLimit: 5 })).toThrow(ArtifactFilenameLimitError)
})

test("an invalid byte budget maps to the declared parameter error", () => {
  expect(() => artifactExportFilenames(["report.csv"], { byteLimit: 0 })).toThrow(RangeError)
})
