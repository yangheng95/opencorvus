import { beforeAll, describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { setLocale, setLocaleData, t } from "../src/utils/i18n"
import { parseBrowserDockMode, shouldDeferInitialBrowserNavigation } from "../src/utils/browser-dock"
import {
  parsePersistedRightDockProjectState,
  serializeRightDockSnapshot,
} from "../src/services/right-dock-persistence"
import { shouldAutoRetryArchiveOnReconnect } from "../src/services/archive-state"
import { shouldRestorePresentationJumpFocus } from "../src/utils/presentation-fullscreen"
import { mailboxEmptyStateKeys } from "../src/utils/mailbox-presentation"

beforeAll(() => {
  setLocaleData("en-US", enUS)
  setLocaleData("zh-CN", zhCN)
})

describe("Round 33 Slice CZ overlay pure-logic contracts", () => {
  test("CZ-01: right-dock persistence round-trips browser mode and defers hidden live initial navigation", () => {
    expect(parseBrowserDockMode("embed")).toBe("embed")
    expect(parseBrowserDockMode("isolated")).toBe("isolated")
    expect(parseBrowserDockMode("real")).toBe("real")
    expect(parseBrowserDockMode("unknown")).toBeUndefined()

    const snapshot = serializeRightDockSnapshot({
      open: true,
      expanded: false,
      activeTabID: "file:notes.md",
      tabs: [
        { id: "browser:embed-1", panel: "browser", initialUrl: "http://127.0.0.1:19914/one" },
        { id: "file:notes.md", panel: "file" },
      ],
      fileTargetForTab: (id) => (id === "file:notes.md" ? { path: "notes.md" } : undefined),
      browserUrlForTab: (id) => (id === "browser:embed-1" ? "http://127.0.0.1:19914/two" : undefined),
      browserModeForTab: (id) => (id === "browser:embed-1" ? "embed" : undefined),
      terminalInfoForTab: () => undefined,
    })

    expect(snapshot.tabs[0]).toEqual({
      kind: "browser",
      url: "http://127.0.0.1:19914/two",
      mode: "embed",
    })

    const restored = parsePersistedRightDockProjectState(snapshot)
    expect(restored?.tabs[0]).toEqual({
      kind: "browser",
      url: "http://127.0.0.1:19914/two",
      mode: "embed",
    })

    expect(shouldDeferInitialBrowserNavigation({ isLive: true, active: false })).toBe(true)
    expect(shouldDeferInitialBrowserNavigation({ isLive: true, active: true })).toBe(false)
    expect(shouldDeferInitialBrowserNavigation({ isLive: false, active: false })).toBe(false)
  })

  test("CZ-03: Archive reconnect recovery retries read failures on online transition without replaying mutations", () => {
    expect(
      shouldAutoRetryArchiveOnReconnect({
        previousStatus: "offline",
        nextStatus: "online",
        failureOperation: "initial",
      }),
    ).toBe(true)
    expect(
      shouldAutoRetryArchiveOnReconnect({
        previousStatus: "connecting",
        nextStatus: "online",
        failureOperation: "refresh",
      }),
    ).toBe(true)
    expect(
      shouldAutoRetryArchiveOnReconnect({
        previousStatus: "offline",
        nextStatus: "online",
        failureOperation: "delete",
      }),
    ).toBe(false)
    expect(
      shouldAutoRetryArchiveOnReconnect({
        previousStatus: "offline",
        nextStatus: "online",
        failureOperation: "restore",
      }),
    ).toBe(false)
    expect(
      shouldAutoRetryArchiveOnReconnect({
        previousStatus: "online",
        nextStatus: "online",
        failureOperation: "initial",
      }),
    ).toBe(false)
  })

  test("CZ-05: Presentation jump dismissal restores focus to host on Enter/Escape without stealing focus from other controls", () => {
    expect(
      shouldRestorePresentationJumpFocus({
        jumpWasOpen: true,
        jumpOpen: false,
        jumpOwnedFocus: true,
        deckBlocked: false,
        hostConnected: true,
        activeElementIsBodyOrNull: true,
      }),
    ).toBe(true)

    expect(
      shouldRestorePresentationJumpFocus({
        jumpWasOpen: true,
        jumpOpen: false,
        jumpOwnedFocus: false,
        deckBlocked: false,
        hostConnected: true,
        activeElementIsBodyOrNull: false,
      }),
    ).toBe(false)

    expect(
      shouldRestorePresentationJumpFocus({
        jumpWasOpen: true,
        jumpOpen: false,
        jumpOwnedFocus: true,
        deckBlocked: true,
        hostConnected: true,
        activeElementIsBodyOrNull: true,
      }),
    ).toBe(false)
  })

  test("CZ-06: Mailbox empty-state keys and EN/ZH copy distinguish Archived tab from Inbox", async () => {
    expect(mailboxEmptyStateKeys("active")).toEqual({
      titleKey: "mailbox.empty.active",
      bodyKey: "mailbox.empty.active.body",
    })
    expect(mailboxEmptyStateKeys("archived")).toEqual({
      titleKey: "mailbox.empty.archived",
      bodyKey: "mailbox.empty.archived.body",
    })

    await setLocale("en-US")
    expect(t(mailboxEmptyStateKeys("archived").titleKey)).toBe("No archived messages")
    expect(t(mailboxEmptyStateKeys("archived").bodyKey)).toContain("archive")

    await setLocale("zh-CN")
    expect(t(mailboxEmptyStateKeys("archived").titleKey)).toBe("暂无已归档消息")
    expect(t(mailboxEmptyStateKeys("archived").bodyKey)).toContain("归档")
  })
})
