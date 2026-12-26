import { Key } from "@solid-primitives/keyed"
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { appStore } from "../store/app"
import {
  browserExtensionDownloadUrl, openBrowserExtensionTarget, requestBrowserExtensionPairingToken,
  revealBrowserExtensionFolder, uninstallBrowserExtension,
} from "../services/browser-extension"
import { copyText } from "../services/clipboard"
import { saveBrowserMode } from "../services/config"
import { downloadZipArchive } from "../services/project-archive"
import {
  browserExtensionPath, browserExtensionPortIssue, browserExtensionTabs, browserExtensionTargets,
  detectBrowserExtensionShortcutPlatform, isNativeRemoteDebuggingReady, resolveBrowserExtensionTarget,
  type BrowserExtensionBrowserId, type BrowserExtensionTabItem,
} from "../utils/browser-extension"
import { localeTag, t, tc } from "../utils/i18n"
import { nativeConfirm, nativeOpen } from "../utils/native"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Disclosure } from "./ui/Disclosure"
import { Icon } from "./ui/Icon"
import { SegmentedControl } from "./ui/SegmentedControl"
import { StatusIndicator } from "./ui/StatusIndicator"
import { createBrowserExtensionMonitor, type BrowserExtensionFeed } from "./BrowserExtensionFeed"

interface CardProps {
  variant?: "settings" | "dock" | "prompt"
  hideHeader?: boolean
  initialMethod?: "native" | "extension"
  monitor?: ReturnType<typeof createBrowserExtensionMonitor>
  disabled?: boolean
  onModeChanged?: () => void
  onConnect?: () => void
  onConnectNative?: () => void
  onConnectTab?: (browserTabId: number) => void
  onFallbackIsolated?: () => void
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

function ExtensionControls(props: CardProps & { feed: BrowserExtensionFeed }) {
  const feed = props.feed
  const { status, state, authority } = feed
  const busy = () => feed.busy()
  const staticDisabled = () => Boolean(props.disabled) || !status()
  const disabled = () => staticDisabled() || busy()
  const [token, setToken] = createSignal("")
  const [notice, setNotice] = createSignal("")
  const [error, setError] = createSignal("")
  const [selectedBrowserId, setSelectedBrowserId] = createSignal<BrowserExtensionBrowserId>()
  const [setupMethod, setSetupMethod] = createSignal<"native" | "extension" | undefined>(props.initialMethod)
  createEffect(() => {
    if (props.initialMethod) setSetupMethod(props.initialMethod)
  })
  const [nativeInspectCopiedUrl, setNativeInspectCopiedUrl] = createSignal("")
  const [launch, setLaunch] = createSignal<"opened" | "open_failed">()
  const [step1CopiedUrl, setStep1CopiedUrl] = createSignal("")
  const [step3PathCopied, setStep3PathCopied] = createSignal(false)
  const [step3OpenedFolder, setStep3OpenedFolder] = createSignal(false)
  const [advancedOpen, setAdvancedOpen] = createSignal(false)
  const visibleNotice = () => notice() || (activeMethod() === "extension" ? feed.installNotice() : "")
  const visibleError = () => error() || (activeMethod() === "extension" ? feed.installError() : "")
  let mounted = true
  onCleanup(() => { mounted = false })
  const active = () => mounted && feed.current()
  const path = () => browserExtensionPath(status()?.installDir ?? "")
  const shortcutPlatform = detectBrowserExtensionShortcutPlatform()
  const browserTargets = createMemo(() => browserExtensionTargets(status()?.detectedBrowsers))
  const selectedBrowser = createMemo(() => resolveBrowserExtensionTarget(browserTargets(), selectedBrowserId()))
  const nativeReady = createMemo(() => isNativeRemoteDebuggingReady(status()))
  const effectiveBrowserMode = () => appStore.config?.browser?.mode ?? status()?.currentMode
  const nativeActive = createMemo(() => effectiveBrowserMode() === "remote_debugging" && nativeReady())
  const nativeBrowserLabel = () => status()?.nativeRemoteDebugging.activeBrowser?.name || t("browser.live.browser")
  const activeMethod = createMemo<"native" | "extension">(() => {
    const explicit = setupMethod()
    if (explicit) return explicit
    if (nativeActive()) return "native"
    if (state() === "connected" || state() === "paused") return "extension"
    if (status() && state() !== "not_installed" && (!nativeReady() || state() !== "synced")) return "extension"
    return "native"
  })
  const launchTarget = createMemo(() => `${activeMethod()}:${selectedBrowser().id}`)
  createEffect(() => {
    launchTarget()
    setLaunch(undefined)
  })
  const tabs = createMemo(() => {
    const current = status()
    return current && state() === "connected" ? browserExtensionTabs(current) : []
  })
  createEffect(() => {
    const currentState = state()
    if (currentState === "not_installed" || currentState === "connected" || nativeActive()) {
      setStep1CopiedUrl("")
      setStep3PathCopied(false)
      setStep3OpenedFolder(false)
      setAdvancedOpen(false)
    }
    if (nativeActive()) setNativeInspectCopiedUrl("")
    if (currentState === "not_installed") setToken("")
  })

  async function run(action: () => Promise<unknown>) {
    if (disabled() || !active()) return
    feed.setBusy(true)
    feed.clearInstallFeedback()
    setLaunch(undefined)
    setNotice("")
    setError("")
    try {
      await action()
    } catch {
      if (active()) setError("browser_extension.action_failed")
    } finally {
      if (feed.current()) feed.setBusy(false)
    }
  }

  async function copy(value: string) {
    try {
      await copyText(value)
      if (active()) setNotice("common.copied")
      return true
    } catch {
      if (active()) setError("browser_extension.copy_failed")
      return false
    }
  }

  function openOrCopy(page: "inspectUrl" | "extensionsUrl") {
    const target = selectedBrowser()
    const setCopied = page === "inspectUrl" ? setNativeInspectCopiedUrl : setStep1CopiedUrl
    return run(async () => {
      setCopied("")
      const [copyResult, launchResult] = await Promise.allSettled([
        copyText(target[page]),
        target.detected ? openBrowserExtensionTarget({ browser: target.id }, authority) : undefined,
      ])
      if (!active() || selectedBrowser().id !== target.id) return
      if (copyResult.status === "fulfilled") setCopied(target[page])
      else setError("browser_extension.copy_failed")
      if (target.detected) setLaunch(launchResult.status === "fulfilled" && launchResult.value?.opened ? "opened" : "open_failed")
    })
  }

  async function persistBrowserMode(nextMode: "remote_debugging" | "extension") {
    try {
      const current = await saveBrowserMode(nextMode, { scope: "default", authority, current: active })
      if (!current()) return false
      const [synced] = await Promise.all([feed.syncMode(), feed.refreshAfterChange()])
      if (!current() || !synced || feed.failed() || appStore.config?.browser?.mode !== nextMode) {
        throw new Error("Browser mode could not be confirmed")
      }
      props.onModeChanged?.()
      return current()
    } catch {
      if (active()) setError("browser_extension.mode_failed")
      return false
    }
  }

  async function enableNativeRemoteDebugging() {
    if (await persistBrowserMode("remote_debugging") && active()) setNotice("browser_extension.native.enabled_notice")
  }

  async function connectNativeInOneClick() {
    await run(async () => {
      if ((!nativeActive() || appStore.config?.browser?.mode !== "remote_debugging") &&
          !await persistBrowserMode("remote_debugging")) return
      if (active() && nativeActive() && !feed.failed()) props.onConnectNative?.()
      else if (active()) setError("browser_extension.mode_failed")
    })
  }

  async function handleStep3CopyPath() {
    if (disabled() || !active()) return
    feed.clearInstallFeedback()
    setLaunch(undefined)
    setNotice("")
    setError("")
    try {
      await copyText(path())
      if (active()) setStep3PathCopied(true)
    } catch {
      if (active()) setError("browser_extension.copy_failed")
    }
  }

  async function handleStep3RevealFolder() {
    await run(async () => {
      await revealBrowserExtensionFolder(authority)
      if (active()) setStep3OpenedFolder(true)
    })
  }

  async function syncMode() {
    if (await feed.syncMode() && active()) props.onModeChanged?.()
  }

  async function install(enableMode: boolean) {
    if (disabled() || !active()) return
    setNotice("")
    setError("")
    setLaunch(undefined)
    setSetupMethod("extension")
    await feed.install(enableMode, { onModeChanged: () => { if (active()) props.onModeChanged?.() } })
  }

  async function switchMode() {
    await persistBrowserMode("extension")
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

  const step3DescKey = () => {
    const isEdge = selectedBrowser().id === "edge"
    if (shortcutPlatform === "mac") {
      return isEdge ? "browser_extension.step3_desc_edge_mac" : "browser_extension.step3_desc_chrome_mac"
    }
    return isEdge ? "browser_extension.step3_desc_edge" : "browser_extension.step3_desc_chrome"
  }

  return (
    <>
      <Show when={!props.hideHeader}>
        <div class="browser-extension__header">
          <div class="browser-extension__row" role="status">
            <strong>{t("browser_extension.title")}</strong>
            <Show when={status()}>
              {(info) =>
                <Badge tone={state() === "connected" || (activeMethod() === "native" && nativeReady()) ? "ok" : state() === "not_installed" ? "neutral" : "warn"}>
                  {activeMethod() === "native" && nativeActive()
                    ? t("browser_extension.native.connected_badge", {
                        browser: info().nativeRemoteDebugging.activeBrowser?.name || t("browser.live.browser"),
                      })
                    : state() === "connected"
                      ? tc("browser_extension.connected", info().tabCount, {
                          browser: info().browserName || t("browser.live.browser"),
                        })
                      : activeMethod() === "native" && nativeReady()
                        ? t("browser_extension.native.available_badge")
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
            <Button type="button" variant="ghost" size="icon" tone="neutral" disabled={props.disabled}
              aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
              aria-label={t("common.refresh")} title={t("common.refresh")} onClick={() => { if (!props.disabled && !busy()) void feed.refresh() }}>
              <Icon name={busy() ? "loading" : "refresh"} size="compact" />
            </Button>
          </div>
        </div>
      </Show>
      <Show when={visibleError()}>{(key) => <span role="alert">{t(key())}</span>}</Show>
      <Show when={feed.failed()}><span role="alert">{t("browser_extension.read_failed")}</span></Show>
      <Show when={feed.configFailed()}><span role="alert">{t("browser_extension.config_failed")}</span></Show>
      <Show when={status()} fallback={<Show when={!feed.failed()}>{t("browser.live.loading")}</Show>}>
        {(info) => <>
          <Show when={launch()}>{result =>
            <span role={result() === "opened" ? "status" : "alert"}>{t(`browser_extension.${result()}`)}</span>
          }</Show>
          <Show when={activeMethod() === "extension" && browserExtensionPortIssue(info())}>{issue => <>
            <span class="browser-extension__warning" role="status">{t(`browser_extension.help.${issue().kind}`)}</span>
            <Show when={issue().canRegenerate}>
              <Button type="button" size="sm" variant="outline" tone="neutral" disabled={staticDisabled()}
                aria-disabled={busy() || undefined} aria-busy={busy() || undefined} onClick={() => void install(false)}>
                {t("browser_extension.update")}
              </Button>
            </Show>
          </>}</Show>
          <Show when={activeMethod() === "native" && nativeReady()}>
            <Show
              when={props.variant === "dock" && props.onConnectNative}
              fallback={
                <Show
                  when={nativeActive()}
                  fallback={
                    <div class="browser-extension__ready" data-ui="browser-native-detected">
                      <div class="browser-extension__ready-copy">
                        <strong>
                          {t("browser_extension.native.detected_title", { browser: nativeBrowserLabel() })}
                        </strong>
                        <span class="browser-extension__hint">{t("browser_extension.native.detected_hint")}</span>
                      </div>
                      <Button
                        type="button"
                        variant="solid"
                        size="sm"
                        tone="accent"
                        disabled={staticDisabled()}
                        aria-disabled={busy() || undefined}
                        aria-busy={busy() || undefined}
                        data-ui="browser-native-enable-btn"
                        onClick={() => void run(enableNativeRemoteDebugging)}
                      >
                        <Icon name="check" size="compact" />
                        {t("browser_extension.native.enable")}
                      </Button>
                    </div>
                  }
                >
                  <div class="browser-extension__ready" data-ui="browser-native-ready">
                    <div class="browser-extension__ready-copy">
                      <strong>{t("browser_extension.native.ready_title")}</strong>
                      <span class="browser-extension__hint">
                        {t("browser_extension.native.ready_hint", { browser: nativeBrowserLabel() })}
                      </span>
                    </div>
                  </div>
                </Show>
              }
            >
              <div class="browser-extension__dock-ready" data-ui="browser-native-ready">
                <Badge tone="ok">{t("browser_extension.native.available_badge")}</Badge>
                <div class="browser-extension__ready-copy">
                  <strong>{t("browser_extension.native.connect_browser", { browser: nativeBrowserLabel() })}</strong>
                  <span class="browser-extension__hint">{t("browser_extension.native.dock_hint")}</span>
                </div>
                <div class="browser-extension__dock-ready-actions">
                  <Button
                    type="button"
                    variant="solid"
                    size="sm"
                    tone="accent"
                    disabled={staticDisabled()}
                    aria-disabled={busy() || undefined}
                    aria-busy={busy() || undefined}
                    data-ui="browser-native-connect-live-btn"
                    onClick={() => void connectNativeInOneClick()}
                  >
                    <Icon name={feed.busy() ? "loading" : "web-search"} size="compact" />
                    {t("browser_extension.native.connect_browser", { browser: nativeBrowserLabel() })}
                  </Button>
                  <Show when={props.onFallbackIsolated}>
                    {(fallbackIsolated) => (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="neutral"
                        disabled={staticDisabled()}
                        aria-disabled={busy() || undefined}
                        data-ui="browser-fallback-isolated-btn"
                        onClick={() => {
                          if (!disabled()) fallbackIsolated()()
                        }}
                      >
                        {t("browser_extension.fallback_isolated")}
                      </Button>
                    )}
                  </Show>
                </div>
              </div>
            </Show>
          </Show>

          <Show when={activeMethod() === "native" && !nativeReady()}>
            <div class="browser-extension__wizard" data-ui="browser-native-setup">
              <Show when={browserTargets().length > 1}>
                <div class="browser-extension__picker" data-ui="browser-native-browser-picker">
                  <span class="browser-extension__picker-label">{t("browser_extension.picker_label")}</span>
                  <SegmentedControl<BrowserExtensionBrowserId>
                    size="sm"
                    value={selectedBrowser().id}
                    readOnly={busy()}
                    ariaBusy={busy()}
                    ariaLabel={t("browser_extension.picker_label")}
                    options={browserTargets().map((item) => ({
                      value: item.id,
                      label: item.name,
                      disabled: staticDisabled(),
                    }))}
                    onChange={(next) => {
                      if (disabled()) return
                      setSelectedBrowserId(next)
                      setNativeInspectCopiedUrl("")
                    }}
                  />
                </div>
              </Show>

              <ol class="browser-extension__steps">
                <li
                  class="browser-extension__step"
                  data-ui="browser-native-step-1"
                  data-done={nativeInspectCopiedUrl() === selectedBrowser().inspectUrl ? "true" : undefined}
                >
                  <span class="browser-extension__step-num" aria-hidden="true">
                    <Show when={nativeInspectCopiedUrl() === selectedBrowser().inspectUrl} fallback="1">
                      <Icon name="check" size="compact" />
                    </Show>
                  </span>
                  <div class="browser-extension__step-body">
                    <strong class="browser-extension__step-title">
                      {t("browser_extension.native.step1_title", { browser: selectedBrowser().name })}
                    </strong>
                    <span class="browser-extension__step-desc">
                      {t(
                        shortcutPlatform === "mac"
                          ? "browser_extension.native.step1_desc_mac"
                          : "browser_extension.native.step1_desc",
                        { browser: selectedBrowser().name },
                      )}
                    </span>
                    <div class="browser-extension__step-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="solid"
                        tone="accent"
                        disabled={staticDisabled()}
                        aria-disabled={busy() || undefined}
                        aria-busy={busy() || undefined}
                        data-ui="browser-native-open-btn"
                        aria-label={t("browser_extension.copy_page", { url: selectedBrowser().inspectUrl })}
                        onClick={() => void openOrCopy("inspectUrl")}
                      >
                        <Icon name={selectedBrowser().detected ? "open-external" : "copy"} size="compact" />
                        {selectedBrowser().detected
                          ? t("browser_extension.native.open_and_copy", { browser: selectedBrowser().name })
                          : t("browser_extension.copy_page", { url: selectedBrowser().inspectUrl })}
                      </Button>
                      <Show when={nativeInspectCopiedUrl() === selectedBrowser().inspectUrl}>
                        <span class="browser-extension__step-feedback" role="status">
                          <Icon name="check" size="compact" />
                          {t("browser_extension.page_copied", { url: selectedBrowser().inspectUrl })}
                        </span>
                      </Show>
                    </div>
                  </div>
                </li>

                <li class="browser-extension__step" data-ui="browser-native-step-2">
                  <span class="browser-extension__step-num" aria-hidden="true">2</span>
                  <div class="browser-extension__step-body">
                    <strong class="browser-extension__step-title">{t("browser_extension.native.step2_title")}</strong>
                    <span class="browser-extension__step-desc">{t("browser_extension.native.step2_desc")}</span>
                  </div>
                </li>
              </ol>

              <div class="browser-extension__waiting-bar" role="status">
                <StatusIndicator
                  status="running"
                  appearance="dot"
                  label={t("browser_extension.native.waiting")}
                  aria-hidden="true"
                />
                <span>{t("browser_extension.native.waiting")}</span>
              </div>
            </div>
          </Show>

          <Show when={activeMethod() === "extension" && state() === "not_installed"}>
            <Show
              when={props.variant === "prompt"}
              fallback={
                <div class="browser-extension__hero" data-ui="browser-extension-install-hero">
                  <div class="browser-extension__hero-copy">
                    <strong>{t("browser_extension.hero_title")}</strong>
                    <span class="browser-extension__hint">{t("browser_extension.safety")}</span>
                  </div>
                  <div class="browser-extension__hero-actions">
                    <Show when={info().storeUrl}>
                      {(url) => (
                        <Button type="button" variant="solid" size="sm" tone="accent" disabled={staticDisabled()}
                          aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                          onClick={() => void run(async () => {
                            if (!await nativeOpen(url())) setError("browser_extension.action_failed")
                          })}>
                          <Icon name="open-external" size="compact" />{t("browser_extension.store")}
                        </Button>
                      )}
                    </Show>
                    <Button
                      type="button"
                      variant={info().storeUrl ? "outline" : "solid"}
                      size="sm"
                      tone={info().storeUrl ? "neutral" : "accent"}
                      disabled={staticDisabled()}
                      aria-disabled={busy() || undefined}
                      aria-busy={busy() || undefined}
                      data-ui="browser-extension-install-btn"
                      onClick={() => void install(true)}
                    >
                      <Icon name={feed.busy() ? "loading" : "download"} size="compact" />
                      {info().storeUrl ? t("browser_extension.install_local") : t("browser_extension.install")}
                    </Button>
                  </div>
                </div>
              }
            >
              <div class="rail-notice-row" data-ui="browser-extension-prompt-install-row">
                <div class="rail-notice-row__main">
                  <span class="rail-notice-row__icon" data-tone="accent">
                    <Icon name="web-search" size="standard" />
                  </span>
                  <div class="rail-notice-row__copy">
                    <strong class="rail-notice-row__title">{t("browser_extension.hero_title")}</strong>
                    <span class="rail-notice-row__detail rail-notice-row__detail--wrap">
                      {t("browser_extension.safety")}
                    </span>
                  </div>
                </div>
                <div class="rail-notice-row__actions">
                  <Button type="button" variant="solid" size="sm" tone="accent" disabled={staticDisabled()}
                    aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                    data-ui="browser-extension-install-btn" onClick={() => void install(true)}>
                    <Icon name={feed.busy() ? "loading" : "download"} size="compact" />
                    {feed.busy() ? t("browser_extension.prompt.badge_installing") : t("browser_extension.install")}
                  </Button>
                </div>
              </div>
            </Show>
          </Show>

          <Show when={visibleNotice()}>{(key) => <span class="browser-extension__success" role="status">{t(key())}</span>}</Show>

          <Show when={state() === "paused"}>
            <span class="browser-extension__warning">{t("browser_extension.resume")}</span>
          </Show>

          <Show when={activeMethod() === "extension" && state() === "synced"}>
            <div class="browser-extension__wizard" data-ui="browser-extension-wizard">
              <div class="browser-extension__picker" data-ui="browser-extension-browser-picker">
                <span class="browser-extension__picker-label">{t("browser_extension.picker_label")}</span>
                <SegmentedControl<BrowserExtensionBrowserId>
                  size="sm"
                  value={selectedBrowser().id}
                  readOnly={busy()}
                  ariaBusy={busy()}
                  ariaLabel={t("browser_extension.picker_label")}
                  options={browserTargets().map((item) => ({
                    value: item.id,
                    label: item.name,
                    disabled: staticDisabled(),
                  }))}
                  onChange={(next) => {
                    if (disabled()) return
                    setSelectedBrowserId(next)
                    setStep1CopiedUrl("")
                  }}
                />
              </div>

              <ol class="browser-extension__steps">
                <li
                  class="browser-extension__step"
                  data-ui="browser-extension-step-1"
                  data-done={step1CopiedUrl() === selectedBrowser().extensionsUrl ? "true" : undefined}
                >
                  <span class="browser-extension__step-num" aria-hidden="true">
                    <Show when={step1CopiedUrl() === selectedBrowser().extensionsUrl} fallback="1">
                      <Icon name="check" size="compact" />
                    </Show>
                  </span>
                  <div class="browser-extension__step-body">
                    <strong class="browser-extension__step-title">
                      {t("browser_extension.step1_title", { browser: selectedBrowser().name })}
                    </strong>
                    <span class="browser-extension__step-desc">
                      {t(shortcutPlatform === "mac" ? "browser_extension.step1_desc_mac" : "browser_extension.step1_desc", {
                        browser: selectedBrowser().name,
                      })}
                    </span>
                    <div class="browser-extension__step-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        tone="neutral"
                        disabled={staticDisabled()}
                        aria-disabled={busy() || undefined}
                        aria-busy={busy() || undefined}
                        data-ui="browser-extension-step-open-btn"
                        aria-label={t("browser_extension.copy_page", { url: selectedBrowser().extensionsUrl })}
                        onClick={() => void openOrCopy("extensionsUrl")}
                      >
                        <Icon name={selectedBrowser().detected ? "open-external" : "copy"} size="compact" />
                        {selectedBrowser().detected
                          ? t("browser_extension.open_and_copy", { browser: selectedBrowser().name })
                          : t("browser_extension.copy_page", { url: selectedBrowser().extensionsUrl })}
                      </Button>
                      <Show when={step1CopiedUrl() === selectedBrowser().extensionsUrl}>
                        <span class="browser-extension__step-feedback" role="status">
                          <Icon name="check" size="compact" />
                          {t("browser_extension.page_copied", { url: selectedBrowser().extensionsUrl })}
                        </span>
                      </Show>
                    </div>
                  </div>
                </li>

                <li class="browser-extension__step" data-ui="browser-extension-step-2">
                  <span class="browser-extension__step-num" aria-hidden="true">2</span>
                  <div class="browser-extension__step-body">
                    <strong class="browser-extension__step-title">{t("browser_extension.step2_title")}</strong>
                    <span class="browser-extension__step-desc">
                      {t(
                        selectedBrowser().toggleLocation === "sidebar"
                          ? "browser_extension.step2_desc_sidebar"
                          : "browser_extension.step2_desc_top_right",
                      )}
                    </span>
                    <span class="browser-extension__toggle-cue" aria-hidden="true">
                      <span>
                        {t(
                          selectedBrowser().id === "edge"
                            ? "browser_extension.step2_toggle_label_edge"
                            : "browser_extension.step2_toggle_label",
                        )}
                      </span>
                      <span class="browser-extension__toggle-track">
                        <span class="browser-extension__toggle-thumb" />
                      </span>
                    </span>
                  </div>
                </li>

                <li
                  class="browser-extension__step"
                  data-ui="browser-extension-step-3"
                  data-done={step3PathCopied() || step3OpenedFolder() ? "true" : undefined}
                >
                  <span class="browser-extension__step-num" aria-hidden="true">
                    <Show when={step3PathCopied() || step3OpenedFolder()} fallback="3">
                      <Icon name="check" size="compact" />
                    </Show>
                  </span>
                  <div class="browser-extension__step-body">
                    <strong class="browser-extension__step-title">{t("browser_extension.step3_title")}</strong>
                    <span class="browser-extension__step-desc">{t(step3DescKey())}</span>
                    <div class="browser-extension__step-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="solid"
                        tone="accent"
                        disabled={staticDisabled()}
                        aria-disabled={busy() || undefined}
                        data-ui="browser-extension-copy-path-btn"
                        onClick={() => void handleStep3CopyPath()}
                      >
                        <Icon name={step3PathCopied() ? "check" : "copy"} size="compact" />
                        {t("browser_extension.copy_path")}
                      </Button>
                      <Show when={info().installed}>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          tone="neutral"
                          disabled={staticDisabled()}
                          aria-disabled={busy() || undefined}
                          aria-busy={busy() || undefined}
                          data-ui="browser-extension-reveal-btn"
                          onClick={() => void handleStep3RevealFolder()}
                        >
                          <Icon name="folder-open" size="compact" />{t("browser_extension.reveal")}
                        </Button>
                      </Show>
                      <Show when={step3PathCopied()}>
                        <span class="browser-extension__step-feedback" role="status">
                          <Icon name="check" size="compact" />
                          {t("browser_extension.path_copied")}
                        </span>
                      </Show>
                    </div>
                    <div class="browser-extension__value" data-ui="browser-extension-path">
                      <code dir="ltr">{path()}</code>
                    </div>
                  </div>
                </li>
              </ol>

              <div class="browser-extension__waiting-bar" role="status">
                <StatusIndicator status="running" appearance="dot" label={t("browser_extension.waiting")} aria-hidden="true" />
                <span>{t("browser_extension.waiting")}</span>
              </div>
            </div>
          </Show>

          <Show when={activeMethod() === "extension" && state() === "connected"}>
            <Show
              when={props.variant === "dock"}
              fallback={
                <div class="browser-extension__ready" data-ui="browser-extension-ready">
                  <div class="browser-extension__ready-copy">
                    <strong>{t("browser_extension.ready_title")}</strong>
                    <span class="browser-extension__hint">
                      {t("browser_extension.ready_hint", {
                        browser: info().browserName || t("browser.live.browser"),
                      })}
                    </span>
                    <span class="browser-extension__hint">
                      {t("browser_extension.details", {
                        version: info().extensionVersion,
                        count: info().attachedTabCount.toLocaleString(localeTag()),
                      })}
                    </span>
                  </div>
                  <Show when={info().currentMode !== "extension"}>
                    <Button type="button" variant="solid" size="sm" tone="accent" disabled={staticDisabled()}
                      aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                      onClick={() => void run(switchMode)}>{t("browser_extension.switch")}</Button>
                  </Show>
                </div>
              }
            >
              <div class="browser-extension__row">
                <Button type="button" variant="solid" size="sm" tone="accent" disabled={staticDisabled()}
                  aria-disabled={busy() || undefined}
                  data-ui="browser-extension-connect-live-btn" onClick={() => { if (!disabled()) props.onConnect?.() }}>
                  <Icon name="web-search" size="compact" />{t("browser_extension.connect")}
                </Button>
                <span class="browser-extension__hint">
                  {t("browser_extension.details", {
                    version: info().extensionVersion,
                    count: info().attachedTabCount.toLocaleString(localeTag()),
                  })}
                </span>
              </div>
            </Show>
            <ul class="browser-extension__tabs" aria-label={t("browser_extension.tabs")}>
              <Key each={tabs()} by="id" fallback={<li>{t("browser_extension.empty")}</li>}>
                {(tab) => <li data-active={tab().active} data-attached={tab().attached}>
                  <Show when={props.variant === "dock" && props.onConnectTab} fallback={<BrowserExtensionTabContent tab={tab()} />}>
                    <button type="button" class="browser-extension__tab-btn" data-ui="browser-extension-tab-btn"
                      data-browser-tab-id={tab().id} disabled={staticDisabled()}
                      aria-disabled={busy() || undefined}
                      aria-label={t("browser_extension.connect_tab", { title: tab().title })}
                      onClick={() => { if (!disabled()) props.onConnectTab?.(tab().id) }}>
                      <BrowserExtensionTabContent tab={tab()} />
                    </button>
                  </Show>
                </li>}
              </Key>
            </ul>
          </Show>

          <Show when={activeMethod() === "extension" && state() !== "not_installed"}>
            <Disclosure.Root
              class="browser-extension__advanced"
              variant="plain"
              size="sm"
              open={advancedOpen()}
              onOpenChange={(open) => {
                setAdvancedOpen(open)
                if (!open) setToken("")
              }}
            >
              <Disclosure.Trigger data-ui="browser-extension-advanced-toggle">
                {t("browser_extension.advanced")}
              </Disclosure.Trigger>
              <Disclosure.Content>
                <div class="browser-extension__row">
                  <Show when={state() !== "synced" && info().installed}>
                    <Button type="button" size="sm" variant="outline" tone="neutral" disabled={staticDisabled()}
                      aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                      data-ui="browser-extension-reveal-btn" onClick={() => void run(() => revealBrowserExtensionFolder(authority))}>
                      <Icon name="folder-open" size="compact" />{t("browser_extension.reveal")}
                    </Button>
                  </Show>
                  <Button type="button" size="sm" variant="outline" tone="neutral" disabled={staticDisabled()}
                    aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                    data-ui="browser-extension-download-btn"
                    onClick={() => void run(() => downloadZipArchive({ path: browserExtensionDownloadUrl(authority) }))}>
                    <Icon name="download" size="compact" />{t("browser_extension.download")}
                  </Button>
                  <Show when={info().storeUrl}>
                    {(url) => <Button type="button" size="sm" variant="outline" tone="neutral" disabled={staticDisabled()}
                      aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                      onClick={() => void run(async () => {
                        if (!await nativeOpen(url())) setError("browser_extension.action_failed")
                      })}>
                      <Icon name="open-external" size="compact" />{t("browser_extension.store")}
                    </Button>}
                  </Show>
                  <Button type="button" size="sm" variant="outline" tone="neutral" disabled={staticDisabled()}
                    aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                    onClick={() => void install(false)}>{t("browser_extension.update")}</Button>
                </div>
                <div class="browser-extension__row browser-extension__manage">
                  <Button type="button" size="sm" variant="ghost" tone="neutral" disabled={staticDisabled()}
                    aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                    aria-expanded={!!token()} onClick={() => { if (!disabled()) { if (token()) setToken(""); else void run(() => pairing(false)) } }}>
                    {t("browser_extension.pairing")}<Icon name={token() ? "chevron-up" : "chevron-down"} size="compact" />
                  </Button>
                  <Button type="button" size="sm" variant="ghost" tone="danger" disabled={staticDisabled()}
                    aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                    data-ui="browser-extension-uninstall-btn" onClick={() => void run(uninstall)}>
                    {t("browser_extension.uninstall")}
                  </Button>
                </div>
                <Show when={token()}>
                  <span class="browser-extension__hint">{t("browser_extension.private")}</span>
                  <div class="browser-extension__value">
                    <code dir="ltr">{token()}</code>
                    <Button type="button" size="icon" variant="ghost" tone="neutral" disabled={staticDisabled()}
                      aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                      aria-label={t("browser_extension.copy_token")} title={t("browser_extension.copy_token")}
                      onClick={() => void run(() => copy(token()))}><Icon name="copy" size="compact" /></Button>
                  </div>
                  <Button type="button" size="sm" variant="outline" tone="danger" disabled={staticDisabled()}
                    aria-disabled={busy() || undefined} aria-busy={busy() || undefined}
                    onClick={() => void run(() => pairing(true))}>{t("browser_extension.rotate")}</Button>
                </Show>
              </Disclosure.Content>
            </Disclosure.Root>
          </Show>

          <div class="browser-extension__footer-links">
            <Show
              when={activeMethod() === "native"}
              fallback={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  data-ui="browser-switch-to-native-btn"
                  onClick={() => {
                    setNotice("")
                    setError("")
                    setSetupMethod("native")
                  }}
                >
                  <Icon name="nav-back" size="compact" />
                  {t("browser_extension.native.back_to_native")}
                </Button>
              }
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                data-ui="browser-switch-to-extension-btn"
                onClick={() => {
                  setNotice("")
                  setError("")
                  setSetupMethod("extension")
                }}
              >
                {t("browser_extension.native.switch_to_plugin")}
              </Button>
            </Show>
            <Show when={props.variant === "dock" && !nativeReady() && props.onFallbackIsolated}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                data-ui="browser-fallback-isolated-btn"
                onClick={() => props.onFallbackIsolated?.()}
              >
                {t("browser_extension.fallback_isolated")}
              </Button>
            </Show>
          </div>
        </>}
      </Show>
    </>
  )
}
