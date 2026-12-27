import { describe, expect, test } from "bun:test"
import { formatGitTimestamp } from "../src/utils/git"

describe("formatGitTimestamp", () => {
  test("preserves unparseable timestamps verbatim instead of rendering Invalid Date", () => {
    expect(formatGitTimestamp("not-a-timestamp", "en-US")).toBe("not-a-timestamp")
    expect(formatGitTimestamp("", "zh-CN")).toBe("")
  })
})
