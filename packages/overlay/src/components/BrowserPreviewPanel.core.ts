import { feedbackText, t, type LocalizedFeedback } from "../utils/i18n"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { type BrowserPreviewViewportID, type WebEmbedProbeResult } from "../services/browser-preview"
import {
  browserPreviewNativeSurfaceAvailable, browserPreviewNativeUrlNavigationAvailable,
  navigateBrowserPreviewNativeUrl, normalizeBrowserPreviewNativeUrl,
} from "../services/browser-preview-native"
import type { BrowserPreviewNativeNavigationAction } from "../services/host-transport"
import { getHostTransport } from "../services/host-transport-runtime"
import { detectedPortsForDirectory } from "../services/detected-ports"
import { captureApiAuthority } from "../services/api"
import { nativeOpen } from "../utils/native"
import { createDockBrowser, type BrowserTargetMode } from "./BrowserDockLive"
import { createBrowserExtensionMonitor, refreshBrowserExtensionTabs } from "./BrowserExtensionFeed"
import { browserExtensionTabs, isNativeRemoteDebuggingReady } from "../utils/browser-extension"
import { isBrowserUrlBookmarked, readBrowserBookmarks, removeBrowserBookmark, toggleBrowserBookmark } from "../utils/browser-bookmarks"
import {
  resolveDockTargetMode, resolveLiveDockStage,
  type BrowserDockBucket, type BrowserDockMode, type BrowserRealTransport,
} from "../utils/browser-dock"
import {
  clampCustomBrowserViewport, clampWebEmbedZoom, mergeBrowserQuickUrls, readRecentBrowserUrls,
  recordRecentBrowserUrl, resolveWebEmbedViewportSize, type WebEmbedViewportPresetID,
} from "../utils/browser-viewport"
import {
  canGoBack, canGoForward, createBrowserHistory, currentBrowserHistoryUrl, pushBrowserHistory,
  stepBrowserHistory, type BrowserHistoryState,
} from "../utils/browser-history"
import { createClipboardCopy } from "./ui/clipboard-copy"
import {
  type BrowserPreviewLatestEvidenceResult, type BrowserPreviewAddressFeedback,
  type BrowserPreviewRenderedEvidence, type BrowserPreviewNativeScope, browserPreviewTabTitle,
  type BrowserPreviewPanelProps,
} from "./BrowserPreviewPanel.contract"
import { browserPreviewErrorMessage, browserPreviewNativeOwner } from "./BrowserPreviewPanel.format"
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

export function createBrowserCore(
  props: BrowserPreviewPanelProps,
  intent: ReturnType<typeof createBrowserNavigationState>,
  evidence: ReturnType<typeof createBrowserEvidence>,
  native: ReturnType<typeof createBrowserNativeLease>,
  evidenceForDisplay: () => BrowserPreviewRenderedEvidence | undefined,
) {
  const {
    setBrowserMenuError, setWebHistory, setWebPreviewNonce, setBrowserTabRequested, browserTabRequested,
    settleNavigation, addressSubmitting, beginNavigation, dispatchNavigation, setViewportID, viewportID, webHistory,
    manualNavigationRequest, modeMenuOpen,
  } = intent
  const {
    configuredBrowserMode, isLive, panelActive, setBrowserEngine, setChosenEngine, acceptedWebProbe,
    activeWebPreviewUrl, taskMount, webEmbedHostMode, canRetryTarget, targetLoading,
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

  const [chosenBucket, setChosenBucket] = createSignal<BrowserDockBucket>()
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
  const [bookmarks, setBookmarks] = createSignal(readBrowserBookmarks())
  const bookmarked = () => isBrowserUrlBookmarked(displayedAddress(), bookmarks())
  createEffect(() => {
    if (panelActive()) setBookmarks(readBrowserBookmarks())
  })
  function updateBookmarks(url: string, remove = false) {
    try {
      setBookmarks(remove ? removeBrowserBookmark(url) : toggleBrowserBookmark(url, pageTitle()))
    } catch (cause) {
      setBrowserMenuError({ key: "browser_preview.bookmark.failed", vars: { error: browserPreviewErrorMessage(cause) } })
    }
  }
  const [viewportPreset, setViewportPreset] = createSignal<WebEmbedViewportPresetID | "custom">("responsive")
  const [customViewport, setCustomViewport] = createSignal<{ width: number; height: number } | undefined>()
  const [viewportRotated, setViewportRotated] = createSignal(false)
  const resolvedSize = createMemo(() => {
    const preset = viewportPreset()
    if (preset === "custom") {
      const custom = customViewport()
      return custom ? { widthPx: custom.width, heightPx: custom.height } : { widthPx: null, heightPx: null }
    }
    return resolveWebEmbedViewportSize(preset, viewportRotated())
  })
  let stageElement: HTMLDivElement | undefined
  function requestedViewport() {
    const { widthPx, heightPx } = resolvedSize()
    return clampCustomBrowserViewport(widthPx ?? stageElement?.clientWidth ?? 1280, heightPx ?? stageElement?.clientHeight ?? 800)
  }
  // Fit the canvas after the live tabs, control strip and optional capture
  // have taken their space. Observing another owner's browser is read-only.
  const fitTab = createMemo(() => isLive() && targetMode() === "isolated" && panelActive() && live.owned() &&
    viewportPreset() === "responsive" && live.state()?.ownership === "human" && live.state()?.tabId)
  createEffect(() => {
    if (!fitTab() || !stageElement) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!stageElement?.clientWidth || !stageElement.clientHeight) return
        const size = requestedViewport()
        const viewport = live.state()?.viewport
        if (viewport && (viewport.width !== size.width || viewport.height !== size.height)) void live.resize(size)
      }, 100)
    })
    observer.observe(stageElement)
    onCleanup(() => {
      clearTimeout(timer)
      observer.disconnect()
    })
  })
  const shownViewport = () => {
    const custom = viewportPreset() === "custom" ? customViewport() : undefined
    if (custom) return custom
    return isLive() && live.state() ? live.state()!.viewport : requestedViewport()
  }
  function applySize(width: number, height: number) {
    const size = clampCustomBrowserViewport(width, height)
    setCustomViewport(size)
    setViewportPreset("custom")
    setViewportRotated(false)
    if (isLive()) void live.resize(size)
    return size
  }
  function commitDimension(input: HTMLInputElement, dimension: "width" | "height") {
    const current = shownViewport()
    const next = input.value === "" ? current[dimension] : input.valueAsNumber
    const size = next === current[dimension] ? current : applySize(
      dimension === "width" ? next : current.width, dimension === "height" ? next : current.height,
    )
    input.value = String(size[dimension])
  }
  function rotateViewport() {
    const { width, height } = shownViewport()
    if (viewportPreset() === "custom" || isLive()) {
      applySize(height, width)
      return
    }
    setViewportRotated((value) => !value)
  }
  function switchEngine(next: "live" | "embed", explicitUrl?: string) {
    const url = explicitUrl || displayedAddress()
    setAddressFeedback(undefined)
    setAddressDirty(false)
    setBrowserEngine(next)
    if (next === "embed") live.disconnect()
    else if (url && (targetMode() === "isolated" || explicitUrl)) requestAddressNavigation(url)
    else if (evidence.refs.addressInput?.isConnected) evidence.refs.addressInput.focus()
  }
  function selectDockMode(next: BrowserDockMode) {
    const currentUrl = displayedAddress()
    setAddressFeedback(undefined)
    setAddressDirty(false)
    setRealSetupMethod(undefined)
    setPreferredRealTransport(undefined)
    if (next === "embed") {
      setBrowserEngine("embed")
      live.disconnect()
      return
    }
    const switchingBucket = targetBucket() !== next
    if (switchingBucket && (live.state() || live.opening() || live.error())) live.disconnect()
    setChosenBucket(next)
    setBrowserEngine("live")
    if (next === "isolated") {
      if (currentUrl) requestAddressNavigation(currentUrl)
      else if (evidence.refs.addressInput?.isConnected) evidence.refs.addressInput.focus()
    }
  }
  function attachAgent(agent: { sessionId: string; mode?: string }) {
    setAddressDirty(false)
    setAddressFeedback(undefined)
    setRealSetupMethod(undefined)
    if (agent.mode === "extension" || agent.mode === "remote_debugging") {
      setChosenBucket("real")
      setPreferredRealTransport(agent.mode)
    } else {
      setChosenBucket("isolated")
      setPreferredRealTransport(undefined)
    }
    setBrowserEngine("live")
    setCustomViewport(undefined)
    setViewportPreset("custom")
    live.attach(agent.sessionId, agent.mode === "extension" || agent.mode === "remote_debugging" ? agent.mode : "isolated")
  }
  function connectRealBrowser(browserTabId?: number) {
    const agent = live.agent()
    if (browserTabId === undefined && agent?.mode === "extension") return attachAgent(agent)
    if (live.activeMode() && live.activeMode() !== "extension") live.disconnect()
    setChosenEngine("live")
    setChosenBucket("real")
    setPreferredRealTransport("extension")
    setRealSetupMethod(undefined)
    setAddressDirty(false)
    setAddressFeedback(undefined)
    setCustomViewport(undefined)
    setViewportPreset("responsive")
    setViewportRotated(false)
    void live.openRealBrowser({ browserTabId })
  }
  function connectNativeRemoteBrowser(url?: string) {
    if (url) {
      url = readAddressInput(url)
      if (!url) return
    }
    const agent = live.agent()
    if (!url && agent?.mode === "remote_debugging") return attachAgent(agent)
    if (live.activeMode() && live.activeMode() !== "remote_debugging") live.disconnect()
    setChosenEngine("live")
    setChosenBucket("real")
    setPreferredRealTransport("remote_debugging")
    setRealSetupMethod(undefined)
    setAddressDirty(false)
    setAddressFeedback(undefined)
    setCustomViewport(undefined)
    setViewportPreset("responsive")
    setViewportRotated(false)
    if (url) setLastLiveUrl(url)
    void live.openRealBrowser(url ? { url } : {})
  }
  function cancelLiveConnection() {
    live.disconnect()
  }
  function retryLiveConnection() {
    if (targetBucket() === "real") {
      if (targetMode() === "extension") connectRealBrowser()
      else connectNativeRemoteBrowser(lastLiveUrl())
      return
    }
    requestAddressNavigation(lastLiveUrl() || displayedAddress() || "about:blank")
  }
  function fallbackToIsolated() {
    const url = lastLiveUrl() || displayedAddress() || undefined
    live.disconnect()
    setPreferredRealTransport(undefined)
    setRealSetupMethod(undefined)
    setChosenBucket("isolated")
    setBrowserEngine("live")
    if (url) requestAddressNavigation(url)
    else if (evidence.refs.addressInput?.isConnected) evidence.refs.addressInput.focus()
  }
  function fallbackToExtensionSetup() {
    live.disconnect()
    setPreferredRealTransport("extension")
    setRealSetupMethod("extension")
    setChosenBucket("real")
    setBrowserEngine("live")
  }
  function dismissLiveError() {
    live.disconnect()
  }
  const [webZoomFactor, setWebZoomFactor] = createSignal(1)
  const [recentUrls, setRecentUrls] = createSignal<string[]>(readRecentBrowserUrls())
  const activePorts = createMemo(() => detectedPortsForDirectory(props.directory()))
  const quickUrlEntries = createMemo(() => {
    const urls = new Set(activePorts().map(entry => entry.url))
    const saved = mergeBrowserQuickUrls(recentUrls(), typeof window !== "undefined" ? window.location.origin : undefined)
    return [
      ...activePorts().map(entry => ({ url: entry.url, recent: false, live: true })),
      ...saved.filter(entry => !urls.has(entry.url)).map(entry => ({ ...entry, live: false })),
    ]
  })
  const selectViewportPreset = (next: WebEmbedViewportPresetID) => {
    setCustomViewport(undefined)
    setViewportPreset(next)
    if (next === "responsive") setViewportRotated(false)
    if (!isLive()) return
    if (next === "responsive" && (targetMode() === "extension" || targetMode() === "remote_debugging")) void live.resetViewport()
    else if (next !== "responsive" || !live.owned()) void live.resize(requestedViewport())
  }
  const adjustWebZoom = (delta: number) => {
    setWebZoomFactor((value) => clampWebEmbedZoom(value + delta))
  }
  const resetWebZoom = () => {
    setWebZoomFactor(1)
  }
  const webZoomPercentLabel = createMemo(() => `${Math.round(webZoomFactor() * 100)}%`)
  let initializedUrlApplied = false
  createEffect(() => {
    const initial = props.initialUrl?.trim()
    if (!initial || initializedUrlApplied) return
    initializedUrlApplied = true
    try {
      requestAddressNavigation(normalizeBrowserPreviewNativeUrl(initial))
    } catch {
      setAddressDraft(initial)
      setAddressFeedback({ key: "invalid" })
    }
  })

  const webCardUrlCopy = createClipboardCopy({
    text: () => acceptedWebProbe()?.finalUrl || activeWebPreviewUrl(),
    label: () => t("browser_preview.web.copy_url"),
    diagnosticID: "browser-preview-copy-url",
  })

  let lastReadyTaskMountKey = ""
  createEffect(() => {
    const mount = taskMount()
    if (!mount || mount.key === lastReadyTaskMountKey) return
    lastReadyTaskMountKey = mount.key
    if (webEmbedHostMode()) {
      setWebHistory(mount.history)
      setWebPreviewNonce(value => value + 1)
    }
    setBrowserTabRequested(false)
    settleNavigation()
    setAddressDirty(false)
    setAddressDraft(currentBrowserHistoryUrl(mount.history))
    setAddressFeedback(undefined)
    setNativeCurrentPage(undefined)
  })

  // Stable single-accessor conditions for the <Switch> below. Reading a signal
  // twice inside a <Match when={...}> ternary (or gating one behind a compound
  // expression) lets the resolved value flip between the guard check and the
  // keyed child's read, which surfaces as "Stale read from <Match>". Funnel
  // each through its own memo so the Match reads one consistent value.

  // Collapse the whole stage <Switch> decision into a single discriminated memo.
  // SolidJS throws "Stale read from <Match>" when a <Switch> re-reads a signal
  // that a downstream effect flips mid-flush (the native preview sync effect
  // toggles nativePreviewScope/nativePreviewError as the panel opens/closes).
  // By computing the branch once, atomically, the <Switch> reads one stable
  // value per flush and each <Match> only inspects that value — so a condition
  // can never flip between the guard check and the keyed child's read.
  type BrowserPreviewStageView =
    | { kind: "target-loading" }
    | { kind: "target-failed" }
    | { kind: "evidence-loading" }
    | { kind: "evidence-load-failed"; error: BrowserPreviewLatestEvidenceResult & { status: "failed" } }
    | { kind: "native-error"; error: string }
    | { kind: "evidence"; evidence: BrowserPreviewRenderedEvidence }
    | { kind: "native-preview"; scope: BrowserPreviewNativeScope }
    | { kind: "live" }
    | { kind: "live-connecting" }
    | { kind: "live-error" }
    | { kind: "extension" }
    | { kind: "web-loading" }
    | { kind: "web-iframe"; probe: WebEmbedProbeResult }
    | { kind: "web-card"; probe: WebEmbedProbeResult }
    | { kind: "unavailable" }
    | { kind: "empty" }
  const stageView = createMemo<BrowserPreviewStageView>(() => {
    if (isLive()) {
      return {
        kind: resolveLiveDockStage({
          hasState: Boolean(live.state()),
          opening: live.opening(),
          hasError: Boolean(live.error()),
          bucket: targetBucket(),
        }),
      }
    }
    if (canRetryTarget()) return { kind: "target-failed" }
    if (targetLoading()) return { kind: "target-loading" }
    if (currentLatestEvidenceLoading()) return { kind: "evidence-loading" }
    const evidenceError = currentLatestEvidenceError()
    if (evidenceError) return { kind: "evidence-load-failed", error: evidenceError }
    const nativeError = nativePreviewError()
    if (nativeError) return { kind: "native-error", error: nativeError }
    const scope = nativePreviewScope()
    if (scope) return { kind: "native-preview", scope }
    if (webEmbedHostMode() && activeWebPreviewUrl()) {
      const probe = acceptedWebProbe()
      if (probe) {
        return probe.embeddable ? { kind: "web-iframe", probe } : { kind: "web-card", probe }
      }
      return { kind: "web-loading" }
    }
    const evidence = evidenceForDisplay()
    if (evidence) return { kind: "evidence", evidence }
    if (!browserPreviewNativeSurfaceAvailable()) return { kind: "empty" }
    return { kind: "empty" }
  })
  // Only the discriminant is needed to pick the branch. Driving each <Match>
  // off this plain string (a *non-keyed* boolean condition) means Solid never
  // installs a keyed child accessor, so reopening the preview — which flips the
  // underlying signals mid-flush — can no longer surface "Stale read from
  // <Match>". Each branch re-reads its own stable data memo for rendering.
  const stageKind = createMemo(() => stageView().kind)

  createEffect(() => {
    const taskID = props.taskID()
    const resolved = currentTarget()
    const ids = viewports().map((item) => item.id)
    if (!taskID || ids.length === 0) return
    const key = `${taskID}:${resolved?.id ?? resolved?.url ?? "missing"}:${ids.join(",")}`
    if (viewportScopeKey() === key) return
    setViewportScopeKey(key)
    setViewportID(ids.includes(viewportID()) ? viewportID() : ids[0])
  })

  const canNavigateBack = createMemo(() =>
    isLive() ? !!live.state()?.canGoBack : webEmbedHostMode() ? canGoBack(webHistory()) : nativePreviewNavigationReady(),
  )
  const canNavigateForward = createMemo(() =>
    isLive() ? !!live.state()?.canGoForward : webEmbedHostMode() ? canGoForward(webHistory()) : nativePreviewNavigationReady(),
  )

  function navigatePreview(action: BrowserPreviewNativeNavigationAction): void {
    if (isLive()) {
      setAddressDirty(false)
      setAddressFeedback(undefined)
      void live.input({ kind: action })
      return
    }
    const nativeNavigationRequested = Boolean(nativePreviewScope() && browserPreviewNativeSurfaceAvailable())
    if (nativeNavigationRequested) {
      navigateNativePreview(action)
      return
    }
    if (!webEmbedHostMode()) return
    if (action === "reload" && activeWebPreviewUrl()) {
      setWebPreviewNonce((value) => value + 1)
      return
    }
    if (action === "back" || action === "forward") {
      const stepped = stepBrowserHistory(webHistory(), action === "back" ? -1 : 1)
      if (!stepped.url) return
      setWebHistory(stepped.state)
      setAddressFeedback(undefined)
      setAddressDraft(stepped.url)
      setAddressDirty(false)
      setWebPreviewNonce((value) => value + 1)
    }
  }

  createEffect(() => {
    const request = manualNavigationRequest()
    if (!request || request.phase === "settled") return
    if (!panelActive() || isLive() || !browserTabRequested() || !nativePreviewScope() || nativePreviewError() ||
      native.nativePreviewCleanupError() || canRetryTarget() || currentLatestEvidenceError()) {
      settleNavigation(request.id)
      return
    }
    if (request.phase === "navigating" || !native.nativeUrlNavigationReady()) return
    const lease = currentNativeLease()
    if (lease?.scope.manualRequestID === request.id) {
      setAddressDraft(request.url)
      setAddressDirty(false)
      settleNavigation(request.id, true)
      return
    }
    const result = runNativePreviewNavigation((lease) =>
      navigateBrowserPreviewNativeUrl(browserPreviewNativeOwner(lease), request.url),
    )
    if (!result) return
    dispatchNavigation(request.id)
    void result
      .then(() => {
        if (disposed || manualNavigationRequest()?.id !== request.id) return
        setAddressDraft(request.url)
        setAddressDirty(false)
        settleNavigation(request.id, true)
      })
      .catch((error) => {
        if (disposed || manualNavigationRequest()?.id !== request.id) return
        setAddressFeedback({ key: "navigation_failed", diagnostic: browserPreviewErrorMessage(error) })
        settleNavigation(request.id)
      })
  })

  // Keep the address draft in sync with the displayed URL unless the user is
  // actively editing it. Prefer the live native webview URL (post-redirect
  // reality) when the surface is mounted; otherwise use the Web preview URL or
  // the resolved backend target URL.
  const pageTitle = () => isLive() ? live.current()?.title || "" : nativeCurrentPage()?.title || acceptedWebProbe()?.title || ""
  const displayedAddress = createMemo(
    () => isLive() ? live.current()?.url || "" :
      nativeCurrentPage()?.url ||
      manualNavigationRequest()?.url ||
      (webEmbedHostMode() ? acceptedWebProbe()?.finalUrl || webPreviewUrl() : "") ||
      targetUrl() ||
      "",
  )
  const chromeUrlCopy = createClipboardCopy({
    text: () => displayedAddress() || addressDraft().trim(),
    label: () => t("browser_preview.web.copy_url"),
    diagnosticID: "browser-preview-chrome-copy-url",
  })
  createEffect(() => {
    const url = displayedAddress()
    props.onCurrentUrlChange?.(url)
    if (addressDirty()) return
    if (addressDraft() !== url) setAddressDraft(url)
  })

  createEffect(() => {
    if (isLive()) {
      props.onPageTitleChange?.(pageTitle() || browserPreviewTabTitle(undefined, displayedAddress()))
      return
    }
    const page = nativeCurrentPage()
    if (page) {
      props.onPageTitleChange?.(browserPreviewTabTitle(page, page.url))
      return
    }
    if (webEmbedHostMode()) {
      const probe = acceptedWebProbe()
      const url = probe?.finalUrl || activeWebPreviewUrl()
      const syntheticPage = probe?.title ? { url, title: probe.title, interactionReady: false, annotationRequested: false } : undefined
      props.onPageTitleChange?.(browserPreviewTabTitle(syntheticPage, url))
      return
    }
    const url = manualNavigationRequest()?.url || targetUrl() || ""
    props.onPageTitleChange?.(browserPreviewTabTitle(undefined, url))
  })

  onCleanup(() => props.onPageTitleChange?.(""))

  const addressNavigationSupported = createMemo(
    () => isLive() || (browserPreviewNativeSurfaceAvailable() && browserPreviewNativeUrlNavigationAvailable()) || webEmbedHostMode(),
  )
  const addressExternalOpenSupported = createMemo(
    () => getHostTransport().capabilities.nativeCommands["open-url"],
  )
  const addressActionBusy = createMemo(() => addressSubmitting() || addressExternalOpening())
  const addressInputSupported = createMemo(
    () => addressNavigationSupported() || addressExternalOpenSupported(),
  )
  const addressNavigationReady = createMemo(() =>
    addressNavigationSupported() && (!isLive() || liveEnabled()),
  )
  const addressInputAvailable = createMemo(
    () => addressInputSupported() && !addressActionBusy(),
  )
  const addressNavigationAvailable = createMemo(() =>
    addressNavigationReady() && !addressActionBusy(),
  )
  const addressExternalOpenAvailable = createMemo(() => addressExternalOpenSupported() && !addressActionBusy())
  function readAddressInput(raw: string): string | undefined {
    try {
      return isLive() && raw === "about:blank" ? raw : normalizeBrowserPreviewNativeUrl(raw)
    } catch (error) {
      setAddressFeedback({ key: "invalid", diagnostic: browserPreviewErrorMessage(error) })
    }
  }

  function submitAddress(input: string) {
    const raw = input.trim()
    if (!raw || addressActionBusy()) return
    if (!addressNavigationSupported()) {
      setAddressFeedback({ key: "use_external" })
      return
    }
    if (addressNavigationAvailable()) requestAddressNavigation(raw)
  }

  function requestAddressNavigation(input: string): void {
    const url = readAddressInput(input)
    if (!url) return
    setAddressFeedback(undefined)
    // Protect the submitted address before switching away from an empty
    // page. The live receipt will replace it with the final redirected URL.
    setAddressDirty(isLive())
    setAddressDraft(url)
    if (isLive() && !liveEnabled()) {
      settleNavigation()
      return
    }
    if (url !== "about:blank") setRecentUrls(recordRecentBrowserUrl(url))
    if (isLive()) {
      settleNavigation()
      setLastLiveUrl(url)
      const sequence = ++liveNavigationSequence
      const native = (targetMode() === "extension" || targetMode() === "remote_debugging") && resolvedSize().widthPx === null
      void live.navigate(url, native ? undefined : requestedViewport()).then(() => {
        if (!disposed && sequence === liveNavigationSequence && isLive() && addressDraft() === url && !live.error()) {
          setAddressDirty(false)
        }
      })
      return
    }
    if (webEmbedHostMode()) {
      setWebHistory((current) => pushBrowserHistory(current, url))
      setWebPreviewNonce((value) => value + 1)
      settleNavigation()
      return
    }
    setNativePreviewError("")
    setNativeCurrentPage(undefined)
    setBrowserTabRequested(true)
    beginNavigation(url)
  }

  const previewOwner = createMemo(() => ({
    active: panelActive(),
    authority: captureApiAuthority(),
    task: props.taskID(),
    session: props.sessionID(),
    directory: props.directory(),
    target: currentTarget(),
    mode: targetMode(),
    live: isLive(),
    displayed: displayedAddress(),
    address: addressDraft(),
  }))
  let opening: ReturnType<typeof previewOwner> | undefined
  createEffect(() => {
    const owner = previewOwner()
    onCleanup(() => {
      if (opening === owner) {
        opening = undefined
        setAddressExternalOpening(false)
      }
    })
  })

  async function openExternalUrl(url: string): Promise<void> {
    if (!addressExternalOpenAvailable()) return
    const owner = previewOwner()
    if (!owner.active) return
    opening = owner
    const owns = () => opening === owner && previewOwner() === owner
    setAddressFeedback(undefined)
    setAddressExternalOpening(true)
    try {
      const opened = await nativeOpen(url)
      if (owns() && !opened) setAddressFeedback({ key: "external_open_failed" })
    } catch (error) {
      if (owns()) setAddressFeedback({ key: "external_open_failed", diagnostic: browserPreviewErrorMessage(error) })
    } finally {
      if (owns()) {
        opening = undefined
        setAddressExternalOpening(false)
      }
    }
  }

  async function openAddressInDefaultBrowser(): Promise<void> {
    if (!addressExternalOpenAvailable()) return
    const raw = addressDraft().trim()
    if (!raw) return
    const url = readAddressInput(raw)
    if (!url) return
    setAddressDirty(true)
    setAddressDraft(url)
    await openExternalUrl(url)
  }

  createEffect(() => {
    const request = manualNavigationRequest()
    const page = nativeCurrentPage()
    if (request?.phase !== "settled" || !page?.url) return
    settleNavigation()
  })

  onCleanup(() => {
    disposed = true
    liveNavigationSequence += 1
  })

  const taskScopeKey = createMemo(() => {
    const taskID = props.taskID()
    const directory = props.directory()
    return taskID && directory ? `${taskID}:${directory}` : ""
  })

  createEffect<string>((previous) => {
    const key = taskScopeKey()
    if (previous !== key) {
      setNativePreviewError("")
      if (key) {
        settleNavigation()
        setBrowserTabRequested(false)
      }
      clearNodeSelection()
    }
    return key
  })

  const refs = {
    get stageElement() { return stageElement },
    set stageElement(value: typeof stageElement) { stageElement = value },
  }

  return {
    addressDraft, setAddressDraft, addressDirty, setAddressDirty, addressSubmitting, addressExternalOpening,
    setAddressFeedback, addressFeedback, targetMode, dockMode, modeMenuOpen, nativeBrowserName, extension,
    extensionReady, isRealBrowser, realTabs, realSetupMethod, viewportBarOpen, setViewportBarOpen,
    live, bookmarks, bookmarked, updateBookmarks, viewportPreset, viewportRotated, resolvedSize,
    shownViewport, commitDimension, rotateViewport, switchEngine, selectDockMode, attachAgent,
    connectRealBrowser, connectNativeRemoteBrowser, cancelLiveConnection, retryLiveConnection,
    fallbackToIsolated, fallbackToExtensionSetup, dismissLiveError, webZoomFactor, activePorts,
    quickUrlEntries, selectViewportPreset, adjustWebZoom, resetWebZoom, webZoomPercentLabel, webCardUrlCopy,
    stageKind, canNavigateBack, canNavigateForward, navigatePreview, pageTitle, displayedAddress,
    chromeUrlCopy, addressNavigationSupported, addressExternalOpenSupported, addressActionBusy,
    addressInputSupported, addressNavigationReady, addressInputAvailable,
    addressNavigationAvailable, addressExternalOpenAvailable, readAddressInput, requestAddressNavigation: submitAddress,
    openExternalUrl, openAddressInDefaultBrowser, refs,
  }
}
