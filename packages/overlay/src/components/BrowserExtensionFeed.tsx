import { batch, createEffect, createSignal, onCleanup } from "solid-js"
import type { BrowserExtensionStatus } from "@opencorvus-ai/sdk"
import { appStore } from "../store/app"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { getBrowserExtensionStatus, installBrowserExtension } from "../services/browser-extension"
import { loadConfigInfo } from "../services/config-load"
import { deriveBrowserExtensionState, isNativeRemoteDebuggingActive, type BrowserExtensionState } from "../utils/browser-extension"

function extensionFeed(authority: ApiAuthority) {
  type Observation =
    | { kind: "loading"; confirmed?: undefined }
    | { kind: "fresh"; confirmed: BrowserExtensionStatus }
    | { kind: "failed"; confirmed?: BrowserExtensionStatus; error: unknown }
  const [observation, observe] = createSignal<Observation>({ kind: "loading" })
  const failed = () => observation().kind === "failed"
  const status = () => failed() ? undefined : observation().confirmed
  const [configFailed, setConfigFailed] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [installNotice, setInstallNotice] = createSignal("")
  const [installError, setInstallError] = createSignal("")
  const state = (): BrowserExtensionState | undefined => {
    const current = status()
    return current ? deriveBrowserExtensionState(current) : undefined
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let statusController: AbortController | undefined
  let revision = 0
  let reading = false
  const pausePollers = new Set<() => boolean>()
  const current = () => shared === feed && isApiAuthorityCurrent(authority)
  const pageHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden"
  const pollingPaused = () => {
    if (pageHidden()) return true
    for (const check of pausePollers) {
      if (check()) return true
    }
    return false
  }

  function abortStatusRead() {
    statusController?.abort()
    statusController = undefined
  }

  function clearInstallFeedback() {
    batch(() => {
      setInstallNotice("")
      setInstallError("")
    })
  }

  let consecutiveFailures = 0

  function schedule() {
    clearTimeout(timer)
    timer = undefined
    if (!current() || pageHidden()) return
    if (pollingPaused()) {
      timer = setTimeout(schedule, 1000)
      return
    }
    const currentState = state()
    const nativeActive = isNativeRemoteDebuggingActive(status())
    const delay = failed()
      ? Math.min(60_000, 5_000 * Math.pow(2, Math.max(0, consecutiveFailures - 1)))
      : currentState === "connected" || nativeActive
        ? 30_000
        : currentState === "not_installed"
          ? 15_000
          : 5_000
    timer = setTimeout(refresh, delay)
  }

  function publish(next: BrowserExtensionStatus) {
    if (!current()) return
    abortStatusRead()
    revision++
    reading = false
    consecutiveFailures = 0
    batch(() => {
      observe({ kind: "fresh", confirmed: next })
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
        const synced = await syncMode()
        if (synced && current()) options?.onModeChanged?.()
        if (synced && current() && next.portSync === "synced") setInstallNotice("browser_extension.prepared")
      } else if (current() && next.portSync === "synced") {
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
    if (pollingPaused()) {
      schedule()
      return Promise.resolve()
    }
    return readStatus(true)
  }

  async function readStatus(observeModeChange: boolean) {
    if (reading || !current()) return
    reading = true
    const request = ++revision
    abortStatusRead()
    const controller = new AbortController()
    statusController = controller
    let next: BrowserExtensionStatus
    try {
      next = await getBrowserExtensionStatus(authority, { signal: controller.signal })
    } catch (error) {
      if (statusController === controller) statusController = undefined
      if (controller.signal.aborted || request !== revision || !current()) return
      reading = false
      consecutiveFailures += 1
      observe(previous => ({ kind: "failed", confirmed: previous.confirmed, error }))
      if (current()) schedule()
      return
    }
    if (statusController === controller) statusController = undefined
    if (controller.signal.aborted || request !== revision || !current()) return
    // Another window can install or remove the plugin. Re-read the
    // effective project config only on a change, preserving its overrides.
    const previous = observation().confirmed?.currentMode ?? appStore.config?.browser?.mode ?? "isolated"
    publish(next)
    if (observeModeChange && (previous !== next.currentMode || configFailed())) {
      await syncMode().catch(() => {
        if (current()) setConfigFailed(true)
      })
    }
  }

  const handleVisibilityChange = () => {
    if (!current()) return
    if (pageHidden()) {
      clearTimeout(timer)
      timer = undefined
      return
    }
    void refresh()
  }

  const feed = {
    authority, status, state, failed, configFailed, syncMode, busy, setBusy, install,
    installNotice, installError, clearInstallFeedback, publish, refresh, current, subscribers: 0,
    pausePollers,
    refreshAfterChange({ observeModeChange = false } = {}) {
      abortStatusRead()
      reading = false
      return readStatus(observeModeChange)
    },
    dispose() {
      clearTimeout(timer)
      timer = undefined
      abortStatusRead()
      reading = false
      window.removeEventListener("focus", refresh)
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange)
      }
    },
  }
  window.addEventListener("focus", refresh)
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange)
  }
  return feed
}

// The same local relay serves settings and every open Dock tab. Only the
// status snapshot is shared. Pairing secrets live inside the requesting card.
export type BrowserExtensionFeed = ReturnType<typeof extensionFeed>
let shared: BrowserExtensionFeed | undefined

export function refreshBrowserExtensionTabs() {
  // A queued close can finish after its dock unmounts while settings is still watching.
  void shared?.refreshAfterChange({ observeModeChange: true })
}

export function createBrowserExtensionMonitor(
  enabled: () => boolean = () => true,
  options?: { pausePolling?: () => boolean },
) {
  const [monitor, setMonitor] = createSignal<BrowserExtensionFeed>()
  createEffect(() => {
    if (!enabled() || !appStore.connected) return
    const authority = captureApiAuthority()
    if (shared?.authority.revision !== authority.revision) {
      shared?.dispose()
      shared = extensionFeed(authority)
    }
    const feed = shared
    const pauseCheck = options?.pausePolling
    if (pauseCheck) feed.pausePollers.add(pauseCheck)
    setMonitor(feed)
    if (++feed.subscribers === 1) void feed.refresh()
    onCleanup(() => {
      if (pauseCheck) feed.pausePollers.delete(pauseCheck)
      setMonitor(undefined)
      if (--feed.subscribers === 0 && shared === feed) {
        feed.dispose()
        shared = undefined
      }
    })
  })
  return monitor
}
