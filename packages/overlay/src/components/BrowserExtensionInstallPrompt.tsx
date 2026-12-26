import { createEffect, createMemo, createSignal, Show } from "solid-js"
import { captureApiAuthority } from "../services/api"
import { openConfigDialog } from "../services/config-dialog-control"
import { appStore } from "../store/app"
import {
  browserExtensionNoticePresentation, browserExtensionPortIssue,
  dismissBrowserExtensionPrompt,
  isNativeRemoteDebuggingActive,
  isNativeRemoteDebuggingReady,
  readBrowserExtensionPromptDismissed,
  shouldMonitorBrowserExtensionPrompt,
  shouldShowBrowserExtensionPrompt,
} from "../utils/browser-extension"
import { t, tc } from "../utils/i18n"
import { BrowserExtensionCard } from "./BrowserExtensionCard"
import { createBrowserExtensionMonitor } from "./BrowserExtensionFeed"
import type { BadgeTone } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { RailNoticeItem } from "./ui/RailNoticeCard"

export function BrowserExtensionInstallPrompt() {
  const [dismissed, setDismissed] = createSignal(readBrowserExtensionPromptDismissed())
  const [open, setOpen] = createSignal(false)
  const [retiredAfterConnect, setRetiredAfterConnect] = createSignal(false)
  createEffect(() => {
    captureApiAuthority()
    setOpen(false)
    setRetiredAfterConnect(false)
  })

  const monitorEnabled = createMemo(() =>
    shouldMonitorBrowserExtensionPrompt({
      connected: appStore.connected,
      dismissed: dismissed(),
      popoverOpen: open(),
      retiredAfterConnect: retiredAfterConnect(),
    }),
  )
  const monitor = createBrowserExtensionMonitor(monitorEnabled)
  const state = createMemo(() => monitor()?.state())
  const status = createMemo(() => monitor()?.status())
  const busy = createMemo(() => monitor()?.busy() ?? false)

  createEffect(() => {
    const currentState = state()
    if (currentState === "connected" || currentState === "paused" || isNativeRemoteDebuggingActive(status())) {
      setRetiredAfterConnect(true)
    }
  })

  const visible = createMemo(() =>
    shouldShowBrowserExtensionPrompt({
      connected: appStore.connected,
      dismissed: dismissed(),
      popoverOpen: open(),
      retiredAfterConnect: retiredAfterConnect(),
      state: state(),
    }),
  )

  const portIssue = createMemo(() => browserExtensionPortIssue(status()))
  const presentation = createMemo(() => {
    const info = status()
    if (isNativeRemoteDebuggingActive(info)) {
      return browserExtensionNoticePresentation("connected", busy())
    }
    return browserExtensionNoticePresentation(state(), busy())
  })

  const popoverBadge = createMemo<{ label: string; tone: BadgeTone } | undefined>(() => {
    const feed = monitor()
    const info = status()
    const currentState = state()
    if (!feed || feed.failed() || !info || !currentState) return undefined
    if (isNativeRemoteDebuggingActive(info)) {
      return {
        tone: "ok",
        label: t("browser_extension.native.connected_badge", {
          browser: info.nativeRemoteDebugging.activeBrowser?.name || t("browser.live.browser"),
        }),
      }
    }
    if (currentState === "connected") {
      return {
        tone: "ok",
        label: tc("browser_extension.connected", info.tabCount, {
          browser: info.browserName || t("browser.live.browser"),
        }),
      }
    }
    if ((currentState === "not_installed" || currentState === "synced") && isNativeRemoteDebuggingReady(info)) {
      return {
        tone: "ok",
        label: t("browser_extension.native.available_badge"),
      }
    }
    return {
      tone: currentState !== "not_installed" ? "warn" : "neutral",
      label: t(`browser_extension.${currentState}`),
    }
  })

  const promptTitle = () => {
    if (monitor()?.failed()) return t("browser_extension.read_failed")
    const issue = portIssue()
    return issue ? t(`browser_extension.help.${issue.kind}`) : t(presentation().titleKey)
  }
  const promptBadge = () => {
    if (monitor()?.failed()) return t("browser_extension.status_unavailable")
    const issue = portIssue()
    return issue ? t(`browser_extension.${issue.kind}`) : t(presentation().badgeKey)
  }

  function handleDismiss(): void {
    dismissBrowserExtensionPrompt()
    setDismissed(true)
    setOpen(false)
  }

  function handleOpenSettings(): void {
    setOpen(false)
    void openConfigDialog("browser-computer")
  }

  return (
    <Show when={visible()}>
      <RailNoticeItem
        open={open()}
        onOpenChange={setOpen}
        tone={presentation().tone}
        icon="web-search"
        label={t("browser_extension.prompt.label")}
        badge={promptBadge()}
        triggerAriaLabel={promptTitle()}
        triggerTitle={promptTitle()}
        dismissAriaLabel={t("browser_extension.prompt.dismiss")}
        onDismiss={handleDismiss}
        regionAriaLabel={t("browser_extension.prompt.aria_label")}
        popoverAriaLabel={t("browser_extension.prompt.aria_label")}
        popoverTitle={t("browser_extension.title")}
        popoverBadge={popoverBadge()}
        hostDataUi="browser-extension-prompt-host"
        triggerDataUi="browser-extension-prompt-trigger"
        dismissDataUi="browser-extension-prompt-dismiss"
        popoverDataUi="browser-extension-prompt-popover"
        popoverActions={
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              data-ui="browser-extension-open-settings-btn"
              onClick={handleOpenSettings}
            >
              {t("browser_extension.prompt.open_settings")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="browser-extension-prompt-refresh"
              aria-disabled={busy() || undefined}
              aria-busy={busy() || undefined}
              aria-label={t("common.refresh")}
              title={t("common.refresh")}
              onClick={() => {
                if (!busy()) void monitor()?.refresh()
              }}
            >
              <Icon name={busy() ? "loading" : "refresh"} size="compact" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              data-ui="browser-extension-prompt-dismiss-popover"
              onClick={handleDismiss}
            >
              {t("browser_extension.prompt.dismiss_short")}
            </Button>
          </>
        }
      >
        <BrowserExtensionCard
          variant="prompt"
          hideHeader
          monitor={monitor}
        />
      </RailNoticeItem>
    </Show>
  )
}
