import { afterEach, describe, expect, test } from "bun:test"
import { previewDocument, projectHtml } from "../src/services/project-html"
import { shouldAutoRetrySettingsPanelLoad } from "../src/utils/bundle-drift"
import {
  classifyTransportFailureLogLevel,
  computeStreamReconnectDelayMs,
  flushOfflineTransportWarningSummary,
  notifyBackendOffline,
  notifyBackendOnline,
  pausedStreamReconnectCountForTest,
  registerOfflineProbe,
  resetStreamReconnectStateForTest,
  scheduleStreamReconnect,
} from "../src/services/stream-reconnect"
import { setConnectionStatus } from "../src/store/app"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { mailboxPresentation, resolveMailboxServerSearchQuery } from "../src/utils/mailbox-presentation"
import { renderMarkdown } from "../src/utils/markdown"
import { timelineAxisLabelClipped } from "../src/services/artifact-timeline"
import {
  clearRightDockCloseOpener,
  rememberRightDockCloseOpener,
  resolveRightDockCloseFocusTarget,
} from "../src/utils/right-dock-focus"
import enUs from "../src/i18n/en-US.json"
import zhCn from "../src/i18n/zh-CN.json"

afterEach(() => {
  resetStreamReconnectStateForTest()
  setConnectionStatus("online")
  clearRightDockCloseOpener()
})

describe("Round 23 overlay pure-logic positive contracts (CD-02..CD-09)", () => {
  test("CD-02: HTML preview bridge intercepts external links via postMessage without stranding the iframe", async () => {
    const prevLocation = (globalThis as { location?: unknown }).location
    ;(globalThis as { location?: unknown }).location = { origin: "http://127.0.0.1:19816" }
    try {
      const result = await projectHtml({
        html: '<!doctype html><html><body><a href="https://example.invalid/docs">External reference</a></body></html>',
        directory: "/workspace",
        path: "report.html",
        read: async () => {
          throw new Error("unexpected read")
        },
      })
      const rendered = previewDocument(result.markup, 1)
      expect(rendered).toContain("port1.postMessage({ externalLink: href })")
      expect(rendered).toContain("event.preventDefault()")
    } finally {
      if (prevLocation === undefined) delete (globalThis as { location?: unknown }).location
      else (globalThis as { location?: unknown }).location = prevLocation
    }
  })

  test("CD-03: settings panel auto-retry fires once on offline->online recovery for import failures only", () => {
    expect(
      shouldAutoRetrySettingsPanelLoad({
        connected: true,
        wasDisconnected: true,
        hasImportFailure: true,
        retiredBundle: false,
        loading: false,
        alreadyRetried: false,
      }),
    ).toBe(true)

    expect(
      shouldAutoRetrySettingsPanelLoad({
        connected: true,
        wasDisconnected: true,
        hasImportFailure: true,
        retiredBundle: true,
        loading: false,
        alreadyRetried: false,
      }),
    ).toBe(false)

    expect(
      shouldAutoRetrySettingsPanelLoad({
        connected: true,
        wasDisconnected: true,
        hasImportFailure: false,
        retiredBundle: false,
        loading: false,
        alreadyRetried: false,
      }),
    ).toBe(false)

    expect(
      shouldAutoRetrySettingsPanelLoad({
        connected: true,
        wasDisconnected: true,
        hasImportFailure: true,
        retiredBundle: false,
        loading: false,
        alreadyRetried: true,
      }),
    ).toBe(false)
  })

  test("CD-04: resolveRightDockCloseFocusTarget prefers recorded Side Chat opener and falls back cleanly", () => {
    const makeBtn = (connected = true, rectCount = 1) =>
      ({
        isConnected: connected,
        disabled: false,
        getAttribute: () => null,
        closest: () => null,
        getClientRects: () => ({ length: rectCount }),
      }) as unknown as HTMLElement

    const sideChatBtn = makeBtn(true, 1)
    const dockToggleBtn = makeBtn(true, 1)
    const dock = { contains: () => false } as unknown as HTMLElement
    const root = {
      querySelector: (selector: string) => {
        if (selector === '[data-ui="open-side-chat"]') return sideChatBtn
        if (selector === '[data-ui="chat-header-right-dock-toggle"]') return dockToggleBtn
        return null
      },
    } as unknown as ParentNode

    rememberRightDockCloseOpener({
      element: sideChatBtn,
      selector: '[data-ui="open-side-chat"]',
      fallbackSelectors: ['[data-ui="chat-header-right-dock-toggle"]'],
    })
    expect(resolveRightDockCloseFocusTarget(dock, undefined, root)).toBe(sideChatBtn)

    // When direct opener disconnects, fall back cleanly to the selector / generic dock toggle
    const detachedBtn = makeBtn(false, 0)
    rememberRightDockCloseOpener({
      element: detachedBtn,
      selector: '[data-ui="missing-quote-target"]',
      fallbackSelectors: ['[data-ui="open-side-chat"]', '[data-ui="chat-header-right-dock-toggle"]'],
    })
    expect(resolveRightDockCloseFocusTarget(dock, undefined, root)).toBe(sideChatBtn)
  })

  test("CD-05: stream reconnect backs off exponentially, triggers coalesced disconnect probe, parks during offline outage, resumes on online, and deduplicates offline warnings", async () => {
    expect(computeStreamReconnectDelayMs(0)).toBe(3000)
    expect(computeStreamReconnectDelayMs(1)).toBe(6000)
    expect(computeStreamReconnectDelayMs(2)).toBe(12000)
    expect(computeStreamReconnectDelayMs(3)).toBe(24000)
    expect(computeStreamReconnectDelayMs(4)).toBe(30000)

    const authority = captureApiAuthority()
    let probeCalls = 0
    registerOfflineProbe(() => {
      probeCalls += 1
    })
    const cancelBurst1 = scheduleStreamReconnect({ authority, attempt: 0, baseDelayMs: 60_000, reconnect: () => {} })
    const cancelBurst2 = scheduleStreamReconnect({ authority, attempt: 0, baseDelayMs: 60_000, reconnect: () => {} })
    await Promise.resolve()
    expect(probeCalls).toBe(1)
    cancelBurst1()
    cancelBurst2()
    registerOfflineProbe(null)

    setConnectionStatus("offline")
    notifyBackendOffline()
    let resumed = 0
    const cancel = scheduleStreamReconnect({
      authority,
      attempt: 0,
      reconnect: () => {
        resumed += 1
      },
    })
    expect(pausedStreamReconnectCountForTest()).toBe(1)
    expect(resumed).toBe(0)

    setConnectionStatus("online")
    notifyBackendOnline()
    expect(pausedStreamReconnectCountForTest()).toBe(0)
    expect(resumed).toBe(1)
    cancel()

    // Active timer is parked on offline transition and dropped if authority rotates
    let staleResumed = 0
    scheduleStreamReconnect({
      authority,
      attempt: 0,
      baseDelayMs: 60_000,
      reconnect: () => {
        staleResumed += 1
      },
    })
    setConnectionStatus("offline")
    notifyBackendOffline()
    expect(pausedStreamReconnectCountForTest()).toBe(1)
    renewApiAuthority()
    setConnectionStatus("online")
    notifyBackendOnline()
    expect(staleResumed).toBe(0)

    // Offline warning deduplication: first network failure warns, repeats downgrade to debug until recovery
    expect(
      classifyTransportFailureLogLevel({
        origin: "http://127.0.0.1:19812",
        authorityRevision: 1,
        status: undefined,
        aborted: false,
        offline: true,
      }),
    ).toBe("warn")
    expect(
      classifyTransportFailureLogLevel({
        origin: "http://127.0.0.1:19812",
        authorityRevision: 1,
        status: undefined,
        aborted: false,
        offline: true,
      }),
    ).toBe("debug")
    expect(
      classifyTransportFailureLogLevel({
        origin: "http://127.0.0.1:19812",
        authorityRevision: 1,
        status: 500,
        aborted: false,
        offline: true,
      }),
    ).toBe("warn")
    flushOfflineTransportWarningSummary()
  })

  test("CD-06: Browser Preview recovery instructions match menu mode names in both English and Chinese", () => {
    expect(enUs["browser_preview.live.open"]).toContain(enUs["browser_extension.isolated"])
    expect(enUs["browser_preview.web.self_origin_body"]).toContain(enUs["browser_extension.isolated"])
    expect(zhCn["browser_preview.live.open"]).toContain(zhCn["browser_extension.isolated"])
    expect(zhCn["browser_preview.web.self_origin_body"]).toContain(zhCn["browser_extension.isolated"])
  })

  test("CD-07 & CD-08: Mailbox search queries only valid category keys and authored messages strip compact Markdown while rendering detail", () => {
    const requestedKeys: string[] = []
    const translate = (key: string) => {
      requestedKeys.push(key)
      const value = (enUs as Record<string, string>)[key]
      if (!value) throw new Error(`MissingI18nKeyError: ${key}`)
      return value
    }
    expect(resolveMailboxServerSearchQuery("Seattle progress", translate)).toBe("Seattle")
    expect(requestedKeys).toContain("mailbox.category.progress")
    expect(requestedKeys).toContain("mailbox.category.status")
    expect(requestedKeys).toContain("mailbox.category.notification")

    const body = "## North · dispatch summary\n\nChecked **24 units** in `north/index.ts`."
    const presented = mailboxPresentation({
      eventType: "mailbox.message",
      sourceAgentID: "dispatch-analyst",
      body,
      taskTitle: "Dispatch audit",
    })
    expect(presented.kind).toBe("authored")
    if (presented.kind === "authored") {
      expect(presented.preview).toBe("North · dispatch summary Checked 24 units in north/index.ts.")
      expect(presented.body).toBe(body)
    }
    const html = renderMarkdown(body)
    expect(html).toContain("<h2")
    expect(html).toContain("<strong>24 units</strong>")
    expect(html).toContain('data-file-path="north/index.ts"')
    expect(html).toContain("<code>")
  })

  test("CD-09: timelineAxisLabelClipped flags partially visible edge ticks on both left and right panel bounds", () => {
    const panel = { left: 66.3, right: 959.3 }
    expect(timelineAxisLabelClipped({ left: 49.7, right: 86.0 }, panel)).toBe(true)
    expect(timelineAxisLabelClipped({ left: 948.6, right: 988.0 }, panel)).toBe(true)
    expect(timelineAxisLabelClipped({ left: 120.0, right: 164.0 }, panel)).toBe(false)
    expect(timelineAxisLabelClipped({ left: 66.0, right: 110.0 }, panel, 1)).toBe(false)
  })
})
