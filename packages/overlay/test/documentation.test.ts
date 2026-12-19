import { expect, test } from "bun:test"
import { documentationEntryUrl } from "../src/services/documentation"

test.each([
  ["quickstart", "en-US", "https://opencorvus.com/start/quickstart/"],
  ["quickstart", "zh-CN", "https://opencorvus.com/zh-cn/start/quickstart/"],
  ["sdk", "en-US", "https://opencorvus.com/reference/sdk/"],
  ["sdk", "zh-CN", "https://opencorvus.com/zh-cn/reference/sdk/"],
] as const)("resolves the %s help entry for %s", (entry, locale, url) => {
  expect(documentationEntryUrl(entry, locale)).toBe(url)
})
