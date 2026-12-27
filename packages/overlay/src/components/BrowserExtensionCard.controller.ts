import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import { appStore } from "../store/app"
import {
  openBrowserExtensionTarget, requestBrowserExtensionPairingToken, revealBrowserExtensionFolder,
  uninstallBrowserExtension,
} from "../services/browser-extension"
import { copyText } from "../services/clipboard"
import { saveBrowserMode } from "../services/config"
import {
  browserExtensionPath, browserExtensionTabs, browserExtensionTargets,
  detectBrowserExtensionShortcutPlatform, isNativeRemoteDebuggingReady, resolveBrowserExtensionTarget,
  type BrowserExtensionBrowserId,
} from "../utils/browser-extension"
import { t } from "../utils/i18n"
import { nativeConfirm } from "../utils/native"
import { createBrowserExtensionMonitor, type BrowserExtensionFeed } from "./BrowserExtensionFeed"

export interface CardProps {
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

/** A disclosure owns reveals only until it closes, changes method or is disposed. */
export function createPairingDisclosure() {
  const [token, setToken] = createSignal("")
  const [advancedOpen, setOpen] = createSignal(false)
  let generation = 0
  let disposed = false
  function hideToken() {
    generation += 1
    setToken("")
  }
  function setAdvancedOpen(open: boolean) {
    if (disposed || (open && untrack(advancedOpen))) return
    hideToken()
    setOpen(open)
  }
  function changeMethod() {
    setAdvancedOpen(false)
  }
  function dispose() {
    setAdvancedOpen(false)
    disposed = true
  }
  async function reveal(fetch: (current: () => boolean) => Promise<string | undefined>) {
    const occurrence = ++generation
    const current = () => occurrence === generation && advancedOpen() && !disposed
    if (!current()) return
    const value = await fetch(current)
    if (current() && value !== undefined) setToken(value)
  }
  return { token, hideToken, advancedOpen, setAdvancedOpen, changeMethod, dispose, reveal }
}

export function createBrowserExtensionCard(props: CardProps & { feed: BrowserExtensionFeed }) {
  const feed = props.feed
  const { status, state, authority } = feed
  const busy = () => feed.busy()
  const staticDisabled = () => Boolean(props.disabled) || !status()
  const disabled = () => staticDisabled() || busy()
  const disclosure = createPairingDisclosure()
  const { token, hideToken, advancedOpen, setAdvancedOpen } = disclosure
  const [notice, setNotice] = createSignal("")
  const [error, setError] = createSignal("")
  const [selectedBrowserId, setSelectedBrowserId] = createSignal<BrowserExtensionBrowserId>()
  const [setupMethod, selectMethod] = createSignal<"native" | "extension" | undefined>(props.initialMethod)
  function setSetupMethod(method: "native" | "extension") {
    if (method !== setupMethod()) disclosure.changeMethod()
    selectMethod(method)
  }
  createEffect(on(() => props.initialMethod, (method) => {
    if (method) setSetupMethod(method)
  }))
  const [nativeInspectCopiedUrl, setNativeInspectCopiedUrl] = createSignal("")
  const [launch, setLaunch] = createSignal<"opened" | "open_failed">()
  const [step1CopiedUrl, setStep1CopiedUrl] = createSignal("")
  const [step3PathCopied, setStep3PathCopied] = createSignal(false)
  const [step3OpenedFolder, setStep3OpenedFolder] = createSignal(false)
  const visibleNotice = () => notice() || (activeMethod() === "extension" ? feed.installNotice() : "")
  const visibleError = () => error() || (activeMethod() === "extension" ? feed.installError() : "")
  let mounted = true
  onCleanup(() => {
    mounted = false
    disclosure.dispose()
  })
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
  createEffect(on(activeMethod, disclosure.changeMethod, { defer: true }))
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
    if (!currentState || currentState === "not_installed" || currentState === "connected" || nativeActive()) {
      setStep1CopiedUrl("")
      setStep3PathCopied(false)
      setStep3OpenedFolder(false)
      setAdvancedOpen(false)
    }
    if (nativeActive()) setNativeInspectCopiedUrl("")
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
    await disclosure.reveal(async (current) => {
      if (rotate && !await nativeConfirm(t("browser_extension.rotate_confirm"), {
        title: t("browser_extension.rotate"), okLabel: t("browser_extension.rotate"), okTone: "danger",
      })) return
      if (!current() || !active() || activeMethod() !== "extension") return
      const result = await requestBrowserExtensionPairingToken({ rotate }, authority)
      if (rotate && active()) await feed.refreshAfterChange()
      if (active() && activeMethod() === "extension") return result.token
    })
  }

  const step3DescKey = () => {
    const isEdge = selectedBrowser().id === "edge"
    if (shortcutPlatform === "mac") {
      return isEdge ? "browser_extension.step3_desc_edge_mac" : "browser_extension.step3_desc_chrome_mac"
    }
    return isEdge ? "browser_extension.step3_desc_edge" : "browser_extension.step3_desc_chrome"
  }

  return {
    feed, status, state, authority, busy, staticDisabled, disabled, token, hideToken,
    setNotice, setError, setSelectedBrowserId, setSetupMethod, nativeInspectCopiedUrl,
    setNativeInspectCopiedUrl, launch, step1CopiedUrl, setStep1CopiedUrl, step3PathCopied,
    step3OpenedFolder, advancedOpen, setAdvancedOpen, visibleNotice, visibleError, path,
    shortcutPlatform, browserTargets, selectedBrowser, nativeReady, nativeActive, nativeBrowserLabel,
    activeMethod, tabs, run, copy, openOrCopy, enableNativeRemoteDebugging, connectNativeInOneClick,
    handleStep3CopyPath, handleStep3RevealFolder, install, switchMode, uninstall, pairing,
    step3DescKey,
  }
}
