import { describe, expect, test } from "bun:test"
import { formatGitTimestamp } from "../src/utils/git"

describe("formatGitTimestamp", () => {
  test("formats valid ISO timestamps using the requested locale", () => {
    const iso = "2026-12-24T10:30:00.000Z"
    const expected = new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })
    expect(formatGitTimestamp(iso, "en-US")).toBe(expected)
  })

  test("preserves unparseable timestamps verbatim instead of rendering Invalid Date", () => {
    expect(formatGitTimestamp("not-a-timestamp", "en-US")).toBe("not-a-timestamp")
    expect(formatGitTimestamp("", "zh-CN")).toBe("")
  })
})
