import { expect, test } from "bun:test"
import { isDecodableText } from "../src/text-mime"

test.each([
  ["text/plain", "notes.txt"],
  ["application/octet-stream", "明细 #27 [原件]+%20.TSV"],
  ["Application/Octet-Stream; source=original", "records.tsv"],
  ["text/tab-separated-values; charset=utf-8", "records.tsv"],
  [" TEXT/CSV; charset=utf-8 ", "table.csv"],
  ["application/json; charset=utf-8", "data.json"],
  ["application/jsonl", "records.data"],
  [" APPLICATION/X-NDJSON; charset=UTF-8 ", "records.data"],
  ["application/octet-stream", "日志 #14 [原件]+%20.jsonl"],
  ["application/octet-stream", "记录 #15 [对照]+%20.NDJSON"],
  ["application/xml", "feed.xml"],
  ["application/yaml", "config.yaml"],
  ["application/javascript", "source.js"],
  ["application/typescript", "source.ts"],
  ["application/schema+json", "schema.json"],
  ["application/atom+xml", "feed.xml"],
  ["image/svg+xml", "drawing.svg"],
  ["application/octet-stream", "config.YAML"],
  ["application/octet-stream", "source.py"],
  ["application/octet-stream", "source.ts"],
  ["application/octet-stream", "dir/file.ts"],
  ["application/octet-stream", "C:\\work\\notes.MD"],
])("classifies readable %s attachment %s", (mime, filename) => {
  expect(isDecodableText(mime, filename)).toBe(true)
})

test.each([
  ["application/octet-stream", "go"],
  ["application/octet-stream", "sh"],
  ["application/octet-stream", "py"],
  ["application/octet-stream", "md"],
  ["application/octet-stream", "json"],
  ["application/octet-stream", "dir.ts/binary"],
  ["application/octet-stream", "dir.ts\\binary"],
  ["application/octet-stream", ".json"],
])("classifies binary %s attachment %s as non-text", (mime, filename) => {
  expect(isDecodableText(mime, filename)).toBe(false)
})
