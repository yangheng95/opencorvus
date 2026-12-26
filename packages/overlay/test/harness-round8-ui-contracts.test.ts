import { describe, expect, test } from "bun:test"
import type { ChangelogEntry } from "@opencorvus-ai/util/changelog"
import { isSameOriginBrowserUrl, mergeBrowserQuickUrls } from "../src/utils/browser-viewport"
import { filterAndRankReleaseNotes } from "../src/utils/release-notes-search"

describe("Round 8 Astra UI pure logic contracts", () => {
  test("AA-04: quick browser URLs exclude the OpenCorvus server origin instead of offering self /ui", () => {
    const selfOrigin = "http://127.0.0.1:18123"
    expect(isSameOriginBrowserUrl("http://127.0.0.1:18123/ui", selfOrigin)).toBe(true)
    expect(isSameOriginBrowserUrl("http://127.0.0.1:18123/global/health", selfOrigin)).toBe(true)
    expect(isSameOriginBrowserUrl("http://127.0.0.1:5173/", selfOrigin)).toBe(false)

    const entries = mergeBrowserQuickUrls(
      ["http://127.0.0.1:18123/ui", "http://127.0.0.1:5173/app", "http://localhost:3000"],
      selfOrigin,
    )
    expect(entries.slice(0, 2)).toEqual([
      { url: "http://127.0.0.1:5173/app", recent: true },
      { url: "http://localhost:3000", recent: true },
    ])
    expect(entries.some((entry) => entry.url.startsWith(selfOrigin))).toBe(false)
  })

  test("AB-09: release notes search ranks exact version matches ahead of body mentions while keeping chronological order", () => {
    const entries: ChangelogEntry[] = [
      {
        version: "0.3.12",
        displayVersion: "0.3.12",
        date: "2026-12-26",
        notes: {
          "en-US": "Upgrading from 0.3.11 migrates OCV2 automatically.",
          "zh-CN": "从 0.3.11 升级会自动执行迁移。",
        },
      },
      {
        version: "0.3.11-beta.1",
        displayVersion: "0.3.11-beta.1",
        date: "2026-12-25",
        notes: {
          "en-US": "Beta release notes.",
          "zh-CN": "测试版日志。",
        },
      },
      {
        version: "0.3.11",
        displayVersion: "0.3.11",
        date: "2026-12-25",
        notes: {
          "en-US": "Custom model input limit settings.",
          "zh-CN": "自定义模型最大输入限制配置。",
        },
      },
    ]

    const ranked = filterAndRankReleaseNotes(
      entries,
      "0.3.11",
      (entry) => [entry.displayVersion, entry.version, entry.date],
      (entry) => entry.notes["zh-CN"],
    )
    expect(ranked.map((entry) => entry.version)).toEqual(["0.3.11", "0.3.11-beta.1", "0.3.12"])

    const prefixed = filterAndRankReleaseNotes(
      entries,
      "v0.3.11",
      (entry) => [entry.displayVersion, entry.version, entry.date],
      (entry) => entry.notes["en-US"],
    )
    expect(prefixed.map((entry) => entry.version)).toEqual(["0.3.11", "0.3.11-beta.1", "0.3.12"])
  })
})
