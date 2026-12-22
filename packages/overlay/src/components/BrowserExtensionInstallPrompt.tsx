import { createEffect, createMemo, createSignal, Show } from "solid-js"
import { captureApiAuthority } from "../services/api"
import { openConfigDialog } from "../services/config-dialog-control"
import { appStore } from "../store/app"
import {
  dismissBrowserExtensionPrompt,
  readBrowserExtensionPromptDismissed,
  shouldMonitorBrowserExtensionPrompt,
  shouldShowBrowserExtensionPrompt,
} from "../utils/browser-extension"
import { t } from "../utils/i18n"
import { BrowserExtensionCard, createBrowserExtensionMonitor } from "./BrowserExtensionCard"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Popover } from "./ui/Popover"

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
  const busy = createMemo(() => monitor()?.busy() ?? false)

  createEffect(() => {
    const currentState = state()
    if (currentState === "connected" || currentState === "paused") {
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

  const tone = createMemo<"install" | "waiting" | "ready">(() => {
    const currentState = state()
    if (currentState === "connected") return "ready"
    if (currentState === "waiting_connection") return "waiting"
    return "install"
  })

  const title = createMemo(() => {
    const currentState = state()
    if (currentState === "waiting_connection") return t("browser_extension.prompt.title_waiting")
    if (currentState === "connected") return t("browser_extension.prompt.title_connected")
    return t("browser_extension.prompt.title")
  })

  const description = createMemo(() =>
    state() === "waiting_connection"
      ? t("browser_extension.prompt.desc_waiting")
      : t("browser_extension.prompt.desc"),
  )

  const primaryLabel = createMemo(() => {
    if (busy()) return t("browser_extension.prompt.installing")
    return state() === "waiting_connection"
      ? t("browser_extension.prompt.finish_setup")
      : t("browser_extension.prompt.install_now")
  })

  function handleDismiss(): void {
    dismissBrowserExtensionPrompt()
    setDismissed(true)
    setOpen(false)
  }

  async function handlePrimaryAction(): Promise<void> {
    const feed = monitor()
    if (!feed || busy()) return
    if (state() === "not_installed") {
      await feed.install(true)
      if (!dismissed()) setOpen(true)
      return
    }
    setOpen(true)
  }

  function handleOpenSettings(): void {
    setOpen(false)
    void openConfigDialog("browser-computer")
  }

  return (
    <Show when={visible()}>
      <div
        class="browser-ext-prompt-host"
        data-ui="browser-extension-prompt-host"
        role="region"
        aria-label={t("browser_extension.prompt.aria_label")}
      >
        <Popover.Root
          open={open()}
          onOpenChange={setOpen}
          placement="top-start"
          gutter={8}
          fitViewport
        >
          <Popover.Anchor
            as="div"
            class="browser-ext-prompt-card"
            data-ui="browser-extension-prompt-card"
            data-tone={tone()}
            data-open={open() ? "true" : "false"}
          >
            <div class="browser-ext-prompt-card__head">
              <Popover.Trigger
                as="button"
                type="button"
                class="browser-ext-prompt-card__trigger"
                data-ui="browser-extension-prompt-trigger"
                data-tone={tone()}
                aria-label={title()}
                title={title()}
              >
                <span class="browser-ext-prompt-card__icon" aria-hidden="true">
                  <Icon name="web-search" size="compact" />
                </span>
                <span class="browser-ext-prompt-card__dot" aria-hidden="true" />
                <span class="browser-ext-prompt-card__title">{title()}</span>
              </Popover.Trigger>

              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="discovery-bubble-dismiss"
                data-chrome="icon-action"
                data-ui="browser-extension-prompt-dismiss"
                aria-label={t("browser_extension.prompt.dismiss")}
                title={t("browser_extension.prompt.dismiss")}
                onClick={handleDismiss}
              >
                <Icon name="close" size="compact" />
              </Button>
            </div>

            <p class="browser-ext-prompt-card__desc">{description()}</p>

            <div class="browser-ext-prompt-card__actions">
              <Button
                type="button"
                variant="solid"
                size="sm"
                tone="accent"
                class="browser-ext-prompt-card__primary"
                disabled={busy()}
                data-ui="browser-extension-prompt-install"
                onClick={() => void handlePrimaryAction()}
              >
                <Icon
                  name={busy() ? "loading" : state() === "waiting_connection" ? "web-search" : "download"}
                  size="compact"
                />
                {primaryLabel()}
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                data-ui="browser-extension-prompt-details"
                onClick={() => (state() === "waiting_connection" ? handleOpenSettings() : setOpen(true))}
              >
                {state() === "waiting_connection"
                  ? t("browser_extension.prompt.open_settings")
                  : t("browser_extension.prompt.details")}
              </Button>
            </div>
          </Popover.Anchor>

          <Popover.Portal>
            <Popover.Content
              class="browser-extension-popover"
              data-ui="browser-extension-prompt-popover"
              aria-label={t("browser_extension.prompt.aria_label")}
            >
              <BrowserExtensionCard
                variant="prompt"
                monitor={monitor}
                onOpenSettings={handleOpenSettings}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    </Show>
  )
}
