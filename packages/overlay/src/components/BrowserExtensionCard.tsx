import { Key } from "@solid-primitives/keyed"
import { batch, createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import type { BrowserExtensionStatus } from "@opencorvus-ai/sdk"
import { appStore } from "../store/app"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import {
  browserExtensionDownloadUrl, getBrowserExtensionStatus, installBrowserExtension,
  requestBrowserExtensionPairingToken, revealBrowserExtensionFolder, uninstallBrowserExtension,
} from "../services/browser-extension"
import { copyText } from "../services/clipboard"
import { patchGlobalConfig } from "../services/config"
import { loadConfigInfo } from "../services/config-load"
import { downloadZipArchive } from "../services/project-archive"
import {
  browserExtensionPage, browserExtensionPath, browserExtensionTabs, deriveBrowserExtensionState,
  type BrowserExtensionState, type BrowserExtensionTabItem,
} from "../utils/browser-extension"
import { localeTag, t, tc } from "../utils/i18n"
import { nativeConfirm, nativeOpen } from "../utils/native"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { StatusIndicator } from "./ui/StatusIndicator"

function extensionFeed(authority: ApiAuthority) {
  const [status, setStatus] = createSignal<BrowserExtensionStatus>()
  const [failed, setFailed] = createSignal(false)
  const [configFailed, setConfigFailed] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [installNotice, setInstallNotice] = createSignal("")
  const [installError, setInstallError] = createSignal("")
  const state = (): BrowserExtensionState | undefined => {
    const current = status()
    return current ? deriveBrowserExtensionState(current) : undefined
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let reading = false
  const current = () => shared === feed && isApiAuthorityCurrent(authority)

  function clearInstallFeedback() {
    batch(() => {
      setInstallNotice("")
      setInstallError("")
    })
  }

  function schedule() {
    clearTimeout(timer)
    const currentState = state()
    const delay =
      !failed() && currentState === "connected"
        ? 5000
        : !failed() && currentState === "not_installed"
          ? 10000
          : 2000
    timer = setTimeout(refresh, delay)
  }

  function publish(next: BrowserExtensionStatus) {
    if (!current()) return
    revision++
    reading = false
    batch(() => {
      setFailed(false)
      setStatus(next)
      if (deriveBrowserExtensionState(next) === "connected") {
        setInstallNotice("")
        setInstallError("")
      }
    })
    if (current()) schedule()
  }

  async function syncMode() {
    const issues = await loadConfigInfo(undefined, { authority })
    const failed = issues.some((issue) => issue.resource === "config")
    if (current()) setConfigFailed(failed)
    return !failed
  }

  async function install(enableMode: boolean, options?: { onModeChanged?: () => void }) {
    if (busy() || !current()) return false
    setBusy(true)
    clearInstallFeedback()
    try {
      const next = await installBrowserExtension({ enableMode }, authority)
      if (!current()) return false
      publish(next)
      if (enableMode) {
        const [synced, copied] = await Promise.all([
          syncMode(),
          copyText(browserExtensionPath(next.installDir)).then(() => true, () => false),
        ])
        if (synced && current()) options?.onModeChanged?.()
        if (current()) {
          setInstallNotice(copied ? "browser_extension.installed_copied" : "browser_extension.installed_copy_failed")
        }
      } else if (current()) {
        setInstallNotice("browser_extension.updated")
      }
      return true
    } catch {
      if (current()) setInstallError("browser_extension.action_failed")
      return false
    } finally {
      if (current()) setBusy(false)
    }
  }

  function refresh() {
    return readStatus(true)
  }

  async function readStatus(observeModeChange: boolean) {
    if (reading || !current()) return
    reading = true
    const request = ++revision
    try {
      const next = await getBrowserExtensionStatus(authority)
      if (request !== revision || !current()) return
      // Another window can install or remove the plugin. Re-read the
      // effective project config only on a change, preserving its overrides.
      const previous = status()?.currentMode ?? appStore.config?.browser?.mode ?? "isolated"
      publish(next)
      if (observeModeChange && (previous !== next.currentMode || configFailed())) await syncMode()
    } catch {
      if (request !== revision || !current()) return
      reading = false
      setFailed(true)
      if (current()) schedule()
    }
  }

  const feed = {
    authority, status, state, failed, configFailed, syncMode, busy, setBusy, install,
    installNotice, installError, clearInstallFeedback, publish, refresh, current, subscribers: 0,
    refreshAfterChange({ observeModeChange = false } = {}) {
      reading = false
      return readStatus(observeModeChange)
    },
    dispose() {
      clearTimeout(timer)
      window.removeEventListener("focus", refresh)
    },
  }
  window.addEventListener("focus", refresh)
  return feed
}

// The same local relay serves settings and every open Dock tab. Only the
// status snapshot is shared. Pairing secrets live inside the requesting card.
type Feed = ReturnType<typeof extensionFeed>
let shared: Feed | undefined

export function refreshBrowserExtensionTabs() {
  // A queued close can finish after its dock unmounts while settings is still watching.
  void shared?.refreshAfterChange({ observeModeChange: true })
}

export function createBrowserExtensionMonitor(enabled: () => boolean = () => true) {
  const [monitor, setMonitor] = createSignal<Feed>()
  createEffect(() => {
    if (!enabled() || !appStore.connected) return
    const authority = captureApiAuthority()
    if (shared?.authority.revision !== authority.revision) {
      shared?.dispose()
      shared = extensionFeed(authority)
    }
    const feed = shared
    setMonitor(feed)
    if (++feed.subscribers === 1) void feed.refresh()
    onCleanup(() => {
      setMonitor(undefined)
      if (--feed.subscribers === 0 && shared === feed) {
        feed.dispose()
        shared = undefined
      }
    })
  })
  return monitor
}

interface CardProps {
  variant?: "settings" | "dock" | "prompt"
  hideHeader?: boolean
  monitor?: ReturnType<typeof createBrowserExtensionMonitor>
  disabled?: boolean
  onModeChanged?: () => void
  onConnect?: () => void
  onConnectTab?: (browserTabId: number) => void
  onOpenSettings?: () => void
}

export function BrowserExtensionTabContent(props: { tab: BrowserExtensionTabItem }) {
  return (
    <>
      <span class="browser-extension__tab-name">
        <bdi>{props.tab.title}</bdi>
        <Show when={props.tab.host !== props.tab.title}><bdi class="browser-extension__hint">{props.tab.host}</bdi></Show>
      </span>
      <Show when={props.tab.active}><Badge tone="accent">{t("browser_extension.active")}</Badge></Show>
      <Show when={props.tab.attached}><Badge tone="ok">{t("browser_extension.attached")}</Badge></Show>
      <Show when={props.tab.discarded}><Badge tone="neutral">{t("browser_extension.sleeping")}</Badge></Show>
    </>
  )
}

export function BrowserExtensionCard(props: CardProps) {
  const monitor = props.monitor ?? createBrowserExtensionMonitor()
  return (
    <section class="browser-extension" data-variant={props.variant ?? "settings"} aria-label={t("browser_extension.title")}>
      <Show when={monitor()} keyed fallback={<span role="status">{t("browser_extension.offline")}</span>}>
        {(feed) => <ExtensionControls {...props} feed={feed} />}
      </Show>
    </section>
  )
}

function ExtensionControls(props: CardProps & { feed: Feed }) {
  const feed = props.feed
  const { status, state, authority } = feed
  const disabled = () => props.disabled || feed.busy()
  const [token, setToken] = createSignal("")
  const [notice, setNotice] = createSignal("")
  const [error, setError] = createSignal("")
  const visibleNotice = () => notice() || feed.installNotice()
  const visibleError = () => error() || feed.installError()
  let mounted = true
  onCleanup(() => { mounted = false })
  const active = () => mounted && feed.current()
  const path = () => browserExtensionPath(status()?.installDir ?? "")
  const tabs = createMemo(() => {
    const current = status()
    return current && state() === "connected" ? browserExtensionTabs(current) : []
  })
  createEffect(() => {
    if (state() === "not_installed") setToken("")
  })

  async function run(action: () => Promise<unknown>) {
    if (disabled() || !active()) return
    feed.setBusy(true)
    feed.clearInstallFeedback()
    setNotice("")
    setError("")
    try {
      await action()
    } catch {
      if (active()) setError("browser_extension.action_failed")
    } finally {
      feed.setBusy(false)
    }
  }

  async function copy(value: string, installed = false) {
    try {
      await copyText(value)
      if (active()) setNotice(installed ? "browser_extension.installed_copied" : "common.copied")
    } catch {
      if (active()) setError(installed ? "browser_extension.installed_copy_failed" : "browser_extension.copy_failed")
    }
  }

  async function syncMode() {
    if (await feed.syncMode() && active()) props.onModeChanged?.()
  }

  async function install(enableMode: boolean) {
    if (disabled() || !active()) return
    setNotice("")
    setError("")
    await feed.install(enableMode, { onModeChanged: () => { if (active()) props.onModeChanged?.() } })
  }

  async function switchMode() {
    await patchGlobalConfig({ browser: { mode: "extension" } }, { authority })
    await Promise.all([syncMode(), feed.refreshAfterChange()])
  }

  async function uninstall() {
    if (!await nativeConfirm(t("browser_extension.uninstall_confirm"), {
      title: t("browser_extension.uninstall"), okLabel: t("browser_extension.uninstall"), okTone: "danger",
    }) || !active()) return
    const next = await uninstallBrowserExtension({ resetMode: true }, authority)
    feed.publish(next)
    await syncMode()
  }

  async function pairing(rotate: boolean) {
    if (rotate && !await nativeConfirm(t("browser_extension.rotate_confirm"), {
      title: t("browser_extension.rotate"), okLabel: t("browser_extension.rotate"), okTone: "danger",
    })) return
    if (!active()) return
    const result = await requestBrowserExtensionPairingToken({ rotate }, authority)
    if (active()) setToken(result.token)
    if (rotate) await feed.refreshAfterChange()
  }

  return (
    <>
      <Show when={!props.hideHeader}>
        <div class="browser-extension__header">
          <div class="browser-extension__row" role="status">
            <strong>{t("browser_extension.title")}</strong>
            <Show when={!feed.failed() && status()}>
              {(info) =>
              <Badge tone={state() === "connected" ? "ok" : state() === "paused" ? "warn" : "neutral"}>
                {state() === "connected"
                  ? tc("browser_extension.connected", info().tabCount, {
                      browser: info().browserName || t("browser.live.browser"),
                      count: info().tabCount.toLocaleString(localeTag()),
                    })
                  : t(`browser_extension.${state()}`)}
              </Badge>}
            </Show>
          </div>
          <div class="browser-extension__header-actions">
            <Show when={props.onOpenSettings}>
              {(openSettings) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  data-ui="browser-extension-open-settings-btn"
                  onClick={() => openSettings()()}
                >
                  {t("browser_extension.prompt.open_settings")}
                </Button>
              )}
            </Show>
            <Button type="button" variant="ghost" size="icon" tone="neutral" disabled={disabled()}
              aria-label={t("common.refresh")} title={t("common.refresh")} onClick={() => void feed.refresh()}>
              <Icon name="refresh" size="compact" />
            </Button>
          </div>
        </div>
      </Show>
      <Show when={!(props.variant === "prompt" && state() === "not_installed")}>
        <span class="browser-extension__hint">{t("browser_extension.safety")}</span>
      </Show>
      <Show when={feed.failed()}><span role="alert">{t("browser_extension.read_failed")}</span></Show>
      <Show when={feed.configFailed()}><span role="alert">{t("browser_extension.config_failed")}</span></Show>
      <Show when={status()} fallback={<Show when={!feed.failed()}>{t("browser.live.loading")}</Show>}>
        {(info) => <>
          <Show when={state() === "not_installed"}>
            <Show
              when={props.variant === "prompt"}
              fallback={
                <Button type="button" variant="solid" size="sm" tone="accent" disabled={disabled()}
                  data-ui="browser-extension-install-btn" onClick={() => void install(true)}>
                  <Icon name={feed.busy() ? "loading" : "download"} size="compact" />{t("browser_extension.install")}
                </Button>
              }
            >
              <div class="rail-notice-row" data-ui="browser-extension-prompt-install-row">
                <div class="rail-notice-row__main">
                  <span class="rail-notice-row__icon" data-tone="accent">
                    <Icon name="web-search" size="standard" />
                  </span>
                  <div class="rail-notice-row__copy">
                    <strong class="rail-notice-row__title">{t("browser_extension.prompt.title")}</strong>
                    <span class="rail-notice-row__detail rail-notice-row__detail--wrap">
                      {t("browser_extension.safety")}
                    </span>
                  </div>
                </div>
                <div class="rail-notice-row__actions">
                  <Button type="button" variant="solid" size="sm" tone="accent" disabled={disabled()}
                    data-ui="browser-extension-install-btn" onClick={() => void install(true)}>
                    <Icon name={feed.busy() ? "loading" : "download"} size="compact" />
                    {feed.busy() ? t("browser_extension.prompt.badge_installing") : t("browser_extension.prompt.badge_install")}
                  </Button>
                </div>
              </div>
            </Show>
          </Show>
          <Show when={visibleNotice()}>{(key) => <span class="browser-extension__success" role="status">{t(key())}</span>}</Show>
          <Show when={visibleError()}>{(key) => <span role="alert">{t(key())}</span>}</Show>
          <Show when={state() === "paused"}>
            <span class="browser-extension__warning">{t("browser_extension.resume")}</span>
          </Show>
          <Show when={state() === "waiting_connection"}>
            <div class="browser-extension__value" data-ui="browser-extension-path">
              <code dir="ltr">{path()}</code>
              <Button type="button" size="icon" tone="neutral" variant="ghost" disabled={disabled()}
                title={t("browser_extension.copy_path")} aria-label={t("browser_extension.copy_path")}
                onClick={() => void run(() => copy(path()))}><Icon name="copy" size="compact" /></Button>
            </div>
          </Show>
          <Show when={state() === "connected"}>
            <div class="browser-extension__hint">
              {t("browser_extension.details", {
                version: info().extensionVersion, count: info().attachedTabCount.toLocaleString(localeTag()),
              })}
            </div>
            <Show when={props.variant === "dock"} fallback={
              <Show when={info().currentMode !== "extension"}>
                <Button type="button" variant="solid" size="sm" tone="accent" disabled={disabled()}
                  onClick={() => void run(switchMode)}>{t("browser_extension.switch")}</Button>
              </Show>
            }>
              <Button type="button" variant="solid" size="sm" tone="accent" disabled={disabled() || feed.failed()}
                data-ui="browser-extension-connect-live-btn" onClick={() => props.onConnect?.()}>
                <Icon name="web-search" size="compact" />{t("browser_extension.connect")}
              </Button>
            </Show>
            <ul class="browser-extension__tabs" aria-label={t("browser_extension.tabs")}>
              <Key each={tabs()} by="id" fallback={<li>{t("browser_extension.empty")}</li>}>
                {(tab) => <li data-active={tab().active} data-attached={tab().attached}>
                  <Show when={props.variant === "dock" && props.onConnectTab} fallback={<BrowserExtensionTabContent tab={tab()} />}>
                    <button type="button" class="browser-extension__tab-btn" data-ui="browser-extension-tab-btn"
                      data-browser-tab-id={tab().id} disabled={disabled() || feed.failed()}
                      aria-label={t("browser_extension.connect_tab", { title: tab().title })}
                      onClick={() => props.onConnectTab?.(tab().id)}>
                      <BrowserExtensionTabContent tab={tab()} />
                    </button>
                  </Show>
                </li>}
              </Key>
            </ul>
          </Show>
          <Show when={state() !== "not_installed"}>
            <div class="browser-extension__row">
              <Show when={info().installed}>
                <Button type="button" size="sm" variant="outline" tone="neutral" disabled={disabled()}
                  data-ui="browser-extension-reveal-btn" onClick={() => void run(() => revealBrowserExtensionFolder(authority))}>
                  <Icon name="folder-open" size="compact" />{t("browser_extension.reveal")}
                </Button>
              </Show>
              <Button type="button" size="sm" variant="outline" tone="neutral" disabled={disabled()}
                data-ui="browser-extension-download-btn"
                onClick={() => void run(() => downloadZipArchive({ path: browserExtensionDownloadUrl(authority) }))}>
                <Icon name="download" size="compact" />{t("browser_extension.download")}
              </Button>
              <Show when={info().storeUrl}>
                {(url) => <Button type="button" size="sm" variant="outline" tone="neutral" disabled={disabled()}
                  onClick={() => void run(async () => {
                    if (!await nativeOpen(url())) setError("browser_extension.action_failed")
                  })}>
                  <Icon name="open-external" size="compact" />{t("browser_extension.store")}
                </Button>}
              </Show>
            </div>
            <Show when={state() === "waiting_connection"}>
              <ol class="browser-extension__steps">
                <li>{t("browser_extension.step_open")}
                  <div class="browser-extension__row">
                    <For each={["chrome", "edge"] as const}>
                      {(browser) => <Button type="button" size="sm" variant="outline" tone="neutral" disabled={disabled()}
                        aria-label={t("browser_extension.copy_page", { url: browserExtensionPage(browser) })}
                        onClick={() => void run(() => copy(browserExtensionPage(browser)))}>
                        {browserExtensionPage(browser)}<Icon name="copy" size="compact" />
                      </Button>}
                    </For>
                  </div>
                </li>
                <li>{t("browser_extension.step_developer")}</li>
                <li>{t("browser_extension.step_load")}</li>
              </ol>
              <div class="browser-extension__row" role="status">
                <StatusIndicator status="running" appearance="dot" label={t("browser_extension.waiting")} aria-hidden="true" />
                {t("browser_extension.waiting")}
              </div>
            </Show>
            <div class="browser-extension__row browser-extension__manage">
              <Button type="button" size="sm" variant="ghost" tone="neutral" disabled={disabled()}
                onClick={() => void install(false)}>{t("browser_extension.update")}</Button>
              <Button type="button" size="sm" variant="ghost" tone="danger" disabled={disabled()}
                data-ui="browser-extension-uninstall-btn" onClick={() => void run(uninstall)}>
                {t("browser_extension.uninstall")}
              </Button>
              <Button type="button" size="sm" variant="ghost" tone="neutral" disabled={disabled()}
                aria-expanded={!!token()} onClick={() => token() ? setToken("") : void run(() => pairing(false))}>
                {t("browser_extension.pairing")}<Icon name={token() ? "chevron-up" : "chevron-down"} size="compact" />
              </Button>
            </div>
            <Show when={token()}>
              <span class="browser-extension__hint">{t("browser_extension.private")}</span>
              <div class="browser-extension__value">
                <code dir="ltr">{token()}</code>
                <Button type="button" size="icon" variant="ghost" tone="neutral" disabled={disabled()}
                  aria-label={t("browser_extension.copy_token")} title={t("browser_extension.copy_token")}
                  onClick={() => void run(() => copy(token()))}><Icon name="copy" size="compact" /></Button>
              </div>
              <Button type="button" size="sm" variant="outline" tone="danger" disabled={disabled()}
                onClick={() => void run(() => pairing(true))}>{t("browser_extension.rotate")}</Button>
            </Show>
          </Show>
        </>}
      </Show>
    </>
  )
}
