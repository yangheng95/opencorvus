import { expect, test } from "bun:test"
import { replaceEditSpan } from "@/util/replace-exact"
import { searchPage } from "@/tool/search-page"

test("literal local endings win and the normalized search preserves original offsets", () => {
  const original = "\ufeffA\r\nB\r\nC\r\nA\nB\nC"
  const edited = replaceEditSpan(original, "A\nB", "D\nE", "\r\n")
  expect(edited).toBe("\ufeffA\r\nB\r\nC\r\nD\nE\nC")
  expect(replaceEditSpan(edited, "D\r\nE", "X\r\nY", "\r\n")).toBe("\ufeffA\r\nB\r\nC\r\nX\nY\nC")
  expect(() => replaceEditSpan(original, "A\r\nB\nC", "D", "\r\n")).toThrow("Found multiple matches")
  expect(replaceEditSpan(original, "A\r\nB\nC", "X\nY", "\r\n", true)).toBe("\ufeffX\r\nY\r\nX\nY")
})

test("glob reports only reachable next offsets and gives a separate narrowing hint", () => {
  expect(searchPage("files", 0, 1, 2, true)).toMatchObject({
    hasMore: true,
    notice: expect.stringContaining("offset=1"),
  })
  for (const [offset, shown] of [
    [0, 2],
    [1, 1],
    [2, 0],
  ]) {
    expect(searchPage("files", offset, shown, 2, true)).toMatchObject({
      hasMore: false,
      notice: expect.stringContaining("Narrow the path or pattern"),
    })
  }
})
