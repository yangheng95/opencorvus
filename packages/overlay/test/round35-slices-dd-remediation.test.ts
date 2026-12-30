import { describe, expect, test } from "bun:test"
import { isSvgImageMime, resolveImageCopyDimensions } from "../src/utils/image-preview-scale"
import { allowProviderInConfig } from "../src/components/settings/providers/config-edits"
import { configProviders, providerPolicyExclusion } from "../src/components/settings/providers/model"
import { formatRsiQualificationSourceOptions } from "../src/components/settings/rsi-presentation"
import { formatDocumentContextForChat } from "../src/services/right-dock-chat-bridge"
import { appStore, setAppStore } from "../src/store/app"
import { readSelectedSpreadsheetCell, spreadsheetCellValueState, spreadsheetSelection } from "../src/utils/document-selection"
import { setLocale, t } from "../src/utils/i18n"
import { formatLocalizedSessionTitle, formatLocalizedSessionTitleParts } from "../src/utils/session-title"

describe("Round 35 Slice DD overlay pure-logic contracts", () => {
  test("DD-01: SVG MIME detection and safe raster copy dimension calculation", () => {
    expect(isSvgImageMime("image/svg+xml")).toBe(true)
    expect(isSvgImageMime("image/svg+xml;charset=utf-8")).toBe(true)
    expect(isSvgImageMime("image/png")).toBe(false)
    expect(isSvgImageMime("image/webp")).toBe(false)

    expect(resolveImageCopyDimensions(720, 320)).toEqual({ width: 720, height: 320 })
    expect(resolveImageCopyDimensions(0, 0, { width: 720, height: 320 })).toEqual({ width: 720, height: 320 })
    expect(resolveImageCopyDimensions(16384, 8192)).toEqual({ width: 8192, height: 4096 })
    expect(resolveImageCopyDimensions(0, 0)).toBeNull()
  })

  test("DD-03: configProviders retains explicitly disabled custom providers for management and policy controls", () => {
    const previous = appStore.config
    try {
      setAppStore("config", {
        enabled_providers: ["dd"],
        disabled_providers: ["ddextra"],
        provider: {
          dd: { name: "DD Local", options: { baseURL: "http://127.0.0.1:19934/v1" }, models: { stream: { name: "DD Stream" } } },
          ddextra: { name: "Atlas Edited", options: { baseURL: "http://127.0.0.1:19934/v1" }, models: { stream: { name: "Extra" } } },
        },
      } as never)

      const configured = configProviders()
      expect(Object.keys(configured).sort()).toEqual(["dd", "ddextra"])
      expect(providerPolicyExclusion("ddextra")).toEqual({ kind: "disabled_list" })

      const editable = {
        disabled_providers: ["ddextra"],
        enabled_providers: ["dd"],
      }
      allowProviderInConfig(editable, "ddextra", ["dd"], ["ddextra"], false)
      expect(editable.disabled_providers).toBeUndefined()
      expect(editable.enabled_providers).toEqual(["dd", "ddextra"])

      const projectLayer: { disabled_providers?: string[]; enabled_providers?: string[] } = {}
      allowProviderInConfig(projectLayer, "ddextra", ["dd", "ddextra"], ["ddextra"], true)
      expect(projectLayer.disabled_providers).toEqual([])
    } finally {
      setAppStore("config", previous)
    }
  })

  test("DD-04: uncached spreadsheet formula cells report Result unavailable instead of empty", async () => {
    const uncachedContext = spreadsheetSelection("forecast.xlsx", {
      sheetName: "Forecast",
      selection: { areas: [{ kind: "cells", left: 4, right: 4, top: 2, bottom: 2 }] },
      cells: [{ address: { col: 4, row: 2 }, formula: "B2*C2", value: null, displayText: "" }],
      truncated: false,
    })
    const cachedContext = spreadsheetSelection("forecast.xlsx", {
      sheetName: "Forecast",
      selection: { areas: [{ kind: "cells", left: 4, right: 4, top: 2, bottom: 2 }] },
      cells: [{ address: { col: 4, row: 2 }, formula: "B2*C2", value: 728, displayText: "728" }],
      truncated: false,
    })
    const emptyContext = spreadsheetSelection("forecast.xlsx", {
      sheetName: "Forecast",
      selection: { areas: [{ kind: "cells", left: 4, right: 4, top: 4, bottom: 4 }] },
      cells: [{ address: { col: 4, row: 4 }, formula: undefined, value: null, displayText: "" }],
      truncated: false,
    })

    expect(spreadsheetCellValueState(uncachedContext.cells[0]!)).toBe("uncached_formula")
    expect(spreadsheetCellValueState(cachedContext.cells[0]!)).toBe("value")
    expect(spreadsheetCellValueState(emptyContext.cells[0]!)).toBe("empty")

    expect(readSelectedSpreadsheetCell(uncachedContext)).toEqual({
      address: "D2",
      kind: "formula",
      text: "=B2*C2",
      valueState: "uncached_formula",
    })
    expect(readSelectedSpreadsheetCell(cachedContext)).toEqual({
      address: "D2",
      kind: "formula",
      text: "=B2*C2",
      valueState: "value",
    })

    await setLocale("en-US")
    const enUncachedQuote = formatDocumentContextForChat(uncachedContext, "", t, "en-US")
    expect(enUncachedQuote).toContain("D2 · Formula =B2*C2 · Value Result unavailable")
    expect(enUncachedQuote).not.toContain("(empty)")
    expect(enUncachedQuote).not.toContain('Displayed ""')

    const enCachedQuote = formatDocumentContextForChat(cachedContext, "", t, "en-US")
    expect(enCachedQuote).toContain('D2 · Formula =B2*C2 · Value 728 · Displayed "728"')

    const enEmptyQuote = formatDocumentContextForChat(emptyContext, "", t, "en-US")
    expect(enEmptyQuote).toContain('D4 · Value (empty) · Displayed ""')

    await setLocale("zh-CN")
    const zhUncachedQuote = formatDocumentContextForChat(uncachedContext, "", t, "zh-CN")
    expect(zhUncachedQuote).toContain("D2 · 公式 =B2*C2 · 值 结果不可用")
    expect(zhUncachedQuote).not.toContain("（空白）")
    expect(zhUncachedQuote).not.toContain('显示文本 ""')
    await setLocale("en-US")
  })

  test("DD-05: Chinese session titles and RSI qualification options localize generated Side chat and fork decorations", async () => {
    await setLocale("zh-CN")
    expect(formatLocalizedSessionTitle("Side chat · ATLAS-DD publish the review artifacts")).toBe(
      "侧聊 · ATLAS-DD publish the review artifacts",
    )
    expect(formatLocalizedSessionTitle("ATLAS-DD publish the review artifacts (fork #1)")).toBe(
      "ATLAS-DD publish the review artifacts（分支 #1）",
    )
    expect(formatLocalizedSessionTitle("Side chat · ATLAS-DD publish the review artifacts (fork #2)")).toBe(
      "侧聊 · ATLAS-DD publish the review artifacts（分支 #2）",
    )
    expect(formatLocalizedSessionTitleParts("Side chat · ATLAS-DD")?.full).toBe("侧聊 · ATLAS-DD")

    const ts = Date.UTC(2026, 11, 31, 5, 42, 26)
    const options = formatRsiQualificationSourceOptions(
      [
        {
          occurrenceID: "occ-fork",
          delivery: "msg_019a0000t09jb8Vill0X",
          kind: "session",
          title: "ATLAS-DD publish the review artifacts (fork #1)",
          agent: "chat",
          time: ts,
          requestExcerpt: "WRITE-DD create review.txt",
        },
        {
          occurrenceID: "occ-side",
          delivery: "msg_019a0000t09jb8Askdd1",
          kind: "session",
          title: "Side chat · ATLAS-DD publish the review artifacts",
          agent: "chat",
          time: ts,
          requestExcerpt: "ASK-DD now",
        },
      ],
      { session: "会话", task: "任务", mission: "多步任务" },
      "zh-CN",
    )

    expect(options.get("occ-fork")?.description).toContain("ATLAS-DD publish the review artifacts（分支 #1）")
    expect(options.get("occ-fork")?.description).not.toContain("(fork #1)")
    expect(options.get("occ-side")?.description).toContain("侧聊 · ATLAS-DD publish the review artifacts")
    expect(options.get("occ-side")?.description).not.toContain("Side chat ·")
    await setLocale("en-US")
  })
})
