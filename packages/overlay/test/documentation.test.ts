import { expect, test } from "bun:test"
import { documentationEntryUrl, releaseNotesUrl } from "../src/services/documentation"

test.each([
  ["quickstart", "en-US", "https://opencorvus.com/start/quickstart/"],
  ["quickstart", "zh-CN", "https://opencorvus.com/zh-cn/start/quickstart/"],
  ["sdk", "en-US", "https://opencorvus.com/reference/sdk/"],
  ["sdk", "zh-CN", "https://opencorvus.com/zh-cn/reference/sdk/"],
] as const)("resolves the %s help entry for %s", (entry, locale, url) => {
  expect(documentationEntryUrl(entry, locale)).toBe(url)
})

test.each([
  ["en-US", "https://opencorvus.com/changelog/0.3.20/"],
  ["zh-CN", "https://opencorvus.com/zh-cn/changelog/0.3.20/"],
] as const)("resolves the offered update's release notes for %s", (locale, url) => {
  expect(releaseNotesUrl("0.3.20", locale)).toBe(url)
})
