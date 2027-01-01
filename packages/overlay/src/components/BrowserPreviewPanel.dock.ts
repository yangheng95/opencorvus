import { feedbackText, t, type LocalizedFeedback } from "../utils/i18n"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { type BrowserPreviewViewportID } from "../services/browser-preview"
import { createDockBrowser, type BrowserTargetMode } from "./BrowserDockLive"
import { createBrowserExtensionMonitor, refreshBrowserExtensionTabs } from "./BrowserExtensionFeed"
import { browserExtensionTabs, isNativeRemoteDebuggingReady } from "../utils/browser-extension"
import {
  resolveDockTargetMode, type BrowserDockBucket, type BrowserDockMode, type BrowserRealTransport,
} from "../utils/browser-dock"
import { createBrowserHistory, type BrowserHistoryState } from "../utils/browser-history"
import {
  type BrowserPreviewAddressFeedback, type BrowserPreviewPanelProps,
} from "./BrowserPreviewPanel.contract"
import type { createBrowserEvidence } from "./BrowserPreviewPanel.evidence"
import type { createBrowserNativeLease } from "./BrowserPreviewPanel.native-lease"

export function createBrowserNavigationState(props: BrowserPreviewPanelProps) {
  const [viewportID, setViewportID] = createSignal<BrowserPreviewViewportID>("desktop")
  const [browserMenuOpen, setBrowserMenuOpen] = createSignal(false)
  const [modeMenuOpen, setModeMenuOpen] = createSignal(false)
  const [menuFailure, setBrowserMenuError] = createSignal<string | LocalizedFeedback>("")
  const browserMenuError = () => feedbackText(menuFailure())
  const browserMenuOwner = `browser-menu:${props.tabID}`
  const modeMenuOwner = `browser-mode-menu:${props.tabID}`
  const [browserTabRequested, setBrowserTabRequested] = createSignal(false)
  const [manualNavigationRequest, setManualNavigationRequest] = createSignal<{
    id: number; url: string; phase: "mounting" | "navigating" | "settled"
  }>()
  const addressSubmitting = () => {
    const phase = manualNavigationRequest()?.phase
    return phase === "mounting" || phase === "navigating"
  }
  let nextRequestID = 0
  function beginNavigation(url: string) {
    setManualNavigationRequest({ id: ++nextRequestID, url, phase: "mounting" })
  }
  function dispatchNavigation(id: number) {
    setManualNavigationRequest(request => request?.id === id && request.phase === "mounting"
      ? { ...request, phase: "navigating" as const } : request)
  }
  function settleNavigation(id?: number, accepted = false) {
    setManualNavigationRequest(request => {
      if (id === undefined) return undefined
      if (!request || request.phase === "settled" || request.id !== id) return request
      return accepted ? { ...request, phase: "settled" as const } : undefined
    })
  }
  onCleanup(() => settleNavigation())
  const [webPreviewNonce, setWebPreviewNonce] = createSignal(0)
  const [webHistory, setWebHistory] = createSignal<BrowserHistoryState>(createBrowserHistory())

  return {
    setBrowserMenuError, viewportID, browserTabRequested, manualNavigationRequest, webHistory, settleNavigation, addressSubmitting,
    webPreviewNonce, setWebHistory, setWebPreviewNonce, setBrowserTabRequested, beginNavigation, dispatchNavigation,
    setViewportID, browserMenuOpen, browserMenuOwner, setBrowserMenuOpen, modeMenuOpen, modeMenuOwner,
    setModeMenuOpen, browserMenuError,
  }
}
export function createDockState(
  props: BrowserPreviewPanelProps,
  intent: ReturnType<typeof createBrowserNavigationState>,
  evidence: ReturnType<typeof createBrowserEvidence>,
  native: ReturnType<typeof createBrowserNativeLease>,
) {
  const {
    setBrowserMenuError, setWebHistory, setWebPreviewNonce, setBrowserTabRequested, browserTabRequested,
    settleNavigation, addressSubmitting, beginNavigation, dispatchNavigation, setViewportID, viewportID, webHistory,
    manualNavigationRequest, modeMenuOpen,
  } = intent
  const {
    configuredBrowserMode, isLive, panelActive, setBrowserEngine, setChosenEngine, acceptedWebProbe,
    activeWebPreviewUrl, taskMount, hasTaskPreview, webEmbedHostMode, canRetryTarget, targetLoading,
    currentLatestEvidenceLoading, currentLatestEvidenceError, currentTarget, webPreviewUrl, targetUrl,
  } = evidence
  const {
    setNativeCurrentPage, nativePreviewError, nativePreviewScope, viewports, nativePreviewNavigationReady,
    navigateNativePreview, currentNativeLease, runNativePreviewNavigation, nativeCurrentPage,
    clearNodeSelection, setNativePreviewError,
  } = native

  const [viewportScopeKey, setViewportScopeKey] = createSignal("")
  let disposed = false
  let liveNavigationSequence = 0

  // Codex-style address bar draft. Mirrors the resolved target URL unless the
  // user is mid-edit (addressDirty), so navigating/refresh updates the field
  // while typing keeps their in-flight entry.
  const [addressDraft, setAddressDraft] = createSignal("")
  const [addressDirty, setAddressDirty] = createSignal(false)
  const [addressExternalOpening, setAddressExternalOpening] = createSignal(false)
  const [addressFeedback, setAddressFeedback] = createSignal<BrowserPreviewAddressFeedback>()

  const [chosenBucket, setChosenBucket] = createSignal<BrowserDockBucket | undefined>(
    props.initialMode === "isolated" || props.initialMode === "real" ? props.initialMode : undefined,
  )
  const [preferredRealTransport, setPreferredRealTransport] = createSignal<BrowserRealTransport>()
  const [realSetupMethod, setRealSetupMethod] = createSignal<"native" | "extension">()
  const [viewportBarOpen, setViewportBarOpen] = createSignal(false)
  const [lastLiveUrl, setLastLiveUrl] = createSignal<string>()
  const targetBucket = createMemo<BrowserDockBucket>(() => {
    const explicit = chosenBucket()
    if (explicit) return explicit
    const configured = configuredBrowserMode()
    return configured === "remote_debugging" || configured === "extension" ? "real" : "isolated"
  })
  const dockMode = createMemo<BrowserDockMode>(() => (isLive() ? targetBucket() : "embed"))
  createEffect(() => {
    props.onModeChange?.(dockMode())
  })
  // Pause TCP DevToolsActivePort probing while a live connection handshake is in flight.
  let pauseExtensionPolling = false
  const extension = createBrowserExtensionMonitor(
    () => panelActive(),
    { pausePolling: () => pauseExtensionPolling },
  )
  const extensionConnected = createMemo(() => extension()?.state() === "connected" && !extension()?.failed())
  const nativeRemoteReady = createMemo(() => isNativeRemoteDebuggingReady(extension()?.status()) && !extension()?.failed())
  const nativeBrowserName = createMemo(
    () => extension()?.status()?.nativeRemoteDebugging?.activeBrowser?.name || t("browser.live.browser"),
  )
  const resolveMode = (activeMode?: BrowserTargetMode) =>
    resolveDockTargetMode({
      activeMode,
      bucket: targetBucket(),
      configuredMode: configuredBrowserMode(),
      preferredReal: preferredRealTransport(),
      nativeRemoteReady: nativeRemoteReady(),
      extensionConnected: extensionConnected(),
    })
  const live = createDockBrowser({
    conversationDraft: props.conversationDraft,
    sessionID: props.sessionID, directory: props.directory, active: panelActive, targetMode: () => resolveMode(),
    onExtensionActivity: refreshBrowserExtensionTabs,
  })
  const targetMode = createMemo(() => resolveMode(live.activeMode()))
  const extensionReady = createMemo(() => live.activeMode() === "extension" || live.activeMode() === "remote_debugging" || extensionConnected() || nativeRemoteReady())
  const isRealBrowser = () => isLive() && targetBucket() === "real"
  const realTabs = () => {
    const status = extension()?.status()
    return targetMode() === "extension" && extensionConnected() && status ? browserExtensionTabs(status) : []
  }
  const liveEnabled = createMemo(() =>
    isLive() &&
    (live.activeMode() !== undefined || targetMode() === "isolated" ||
      (targetMode() === "extension" && extensionConnected()) ||
      (targetMode() === "remote_debugging" && nativeRemoteReady())),
  )
  createEffect(() => {
    pauseExtensionPolling = live.opening()
  })
  // Pausing or replacing the extension ends the relay's existing debugging connection.
  let connectedAt: number | null = null
  createEffect(() => {
    const info = extension()?.status()
    if (!info || extension()?.failed()) return
    const replaced = connectedAt !== null && info.connectedAt !== connectedAt
    if (live.activeMode() === "extension" && (!info.connected || info.paused || replaced)) {
      // The relay closes its CDP client and the worker retires the session.
      // Only an operator-initiated disconnect owns a close request here.
      live.disconnect(false)
    }
    connectedAt = info.connectedAt
  })

  return {
    setBrowserMenuError, setWebHistory, setWebPreviewNonce, setBrowserTabRequested, browserTabRequested,
    settleNavigation, addressSubmitting, beginNavigation, dispatchNavigation, setViewportID, viewportID, webHistory,
    manualNavigationRequest, modeMenuOpen, isLive, panelActive, setBrowserEngine, setChosenEngine, acceptedWebProbe,
    activeWebPreviewUrl, taskMount, hasTaskPreview, webEmbedHostMode, canRetryTarget, targetLoading, currentLatestEvidenceLoading,
    currentLatestEvidenceError, currentTarget, webPreviewUrl, targetUrl, setNativeCurrentPage, nativePreviewError,
    nativePreviewScope, viewports, nativePreviewNavigationReady, navigateNativePreview, currentNativeLease,
    runNativePreviewNavigation, nativeCurrentPage, clearNodeSelection, setNativePreviewError, viewportScopeKey,
    setViewportScopeKey, addressDraft, setAddressDraft, addressDirty, setAddressDirty, addressExternalOpening,
    setAddressExternalOpening, addressFeedback, setAddressFeedback, setChosenBucket, setPreferredRealTransport,
    realSetupMethod, setRealSetupMethod, viewportBarOpen, setViewportBarOpen, lastLiveUrl, setLastLiveUrl,
    targetBucket, dockMode, extension, nativeBrowserName, live, targetMode, extensionReady, isRealBrowser, realTabs,
    liveEnabled, tabID: props.tabID, sessionID: props.sessionID, directory: props.directory,
    hasEvidenceSelection: () => Boolean(evidence.evidencePicker.selected()),
    get disposed() { return disposed },
    set disposed(value: typeof disposed) { disposed = value },
    get liveNavigationSequence() { return liveNavigationSequence },
    set liveNavigationSequence(value: typeof liveNavigationSequence) { liveNavigationSequence = value },
  }
}
