import { expect, test } from "bun:test"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { artifactFilename, artifactExportFilenames, ArtifactFilenameLimitError } from "../src/services/artifact-export"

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
