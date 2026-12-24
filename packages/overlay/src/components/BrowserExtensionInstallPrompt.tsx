import { createEffect, createMemo, createSignal, Show } from "solid-js"
import { captureApiAuthority } from "../services/api"
import { openConfigDialog } from "../services/config-dialog-control"
import { appStore } from "../store/app"
import {
  browserExtensionNoticePresentation,
  dismissBrowserExtensionPrompt,
  isNativeRemoteDebuggingActive,
  isNativeRemoteDebuggingReady,
  readBrowserExtensionPromptDismissed,
  shouldMonitorBrowserExtensionPrompt,
  shouldShowBrowserExtensionPrompt,
} from "../utils/browser-extension"
import { localeTag, t, tc } from "../utils/i18n"
import { BrowserExtensionCard, createBrowserExtensionMonitor } from "./BrowserExtensionCard"
import type { BadgeTone } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { RailNoticeItem } from "./ui/RailNoticeCard"

export function BrowserExtensionInstallPrompt() {
  const [dismissed, setDismissed] = createSignal(readBrowserExtensionPromptDismissed())
  const [open, setOpen] = createSignal(false)
  const [retiredAfterConnect, setRetiredAfterConnect] = createSignal(false)
  const [statusUnavailable, setStatusUnavailable] = createSignal(false)

  createEffect(() => {
    captureApiAuthority()
    setOpen(false)
    setRetiredAfterConnect(false)
    setStatusUnavailable(false)
  })

  const monitorEnabled = createMemo(() =>
    shouldMonitorBrowserExtensionPrompt({
      connected: appStore.connected,
      dismissed: dismissed(),
      popoverOpen: open(),
      retiredAfterConnect: retiredAfterConnect(),
      statusUnavailable: statusUnavailable(),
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

  createEffect(() => {
    const feed = monitor()
    if (!feed || open()) return
    if (feed.failed() && !feed.status()) {
      setStatusUnavailable(true)
    }
  })

  const visible = createMemo(() =>
    shouldShowBrowserExtensionPrompt({
      connected: appStore.connected,
      dismissed: dismissed(),
      popoverOpen: open(),
      retiredAfterConnect: retiredAfterConnect(),
      statusUnavailable: statusUnavailable(),
      state: state(),
    }),
  )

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
          count: info.tabCount.toLocaleString(localeTag()),
        }),
      }
    }
    if (isNativeRemoteDebuggingReady(info)) {
      return {
        tone: "ok",
        label: t("browser_extension.native.available_badge"),
      }
    }
    return {
      tone: currentState === "waiting_connection" || currentState === "paused" ? "warn" : "neutral",
      label: t(`browser_extension.${currentState}`),
    }
  })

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
        badge={t(presentation().badgeKey)}
        triggerAriaLabel={t(presentation().titleKey)}
        triggerTitle={t(presentation().titleKey)}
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
              disabled={busy()}
              aria-label={t("common.refresh")}
              title={t("common.refresh")}
              onClick={() => void monitor()?.refresh()}
            >
              <Icon name="refresh" size="compact" />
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
