import { feedbackText, t, type LocalizedFeedback } from "../utils/i18n"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { type BrowserPreviewViewportID, type WebEmbedProbeResult } from "../services/browser-preview"
import {
  browserPreviewNativeSurfaceAvailable, browserPreviewNativeUrlNavigationAvailable,
  navigateBrowserPreviewNativeUrl, normalizeBrowserPreviewNativeUrl,
} from "../services/browser-preview-native"
import type { BrowserPreviewNativeNavigationAction } from "../services/host-transport"
import { closeCommandMenuSurface, openCommandMenuSurface } from "../services/command-menu-surface"
import { getHostTransport } from "../services/host-transport-runtime"
import { detectedPortsForDirectory } from "../services/detected-ports"
import { captureApiAuthority } from "../services/api"
import { nativeOpen } from "../utils/native"
import { createDockBrowser, type BrowserTargetMode } from "./BrowserDockLive"
import { createBrowserExtensionMonitor, refreshBrowserExtensionTabs } from "./BrowserExtensionCard"
import { browserExtensionTabs, isNativeRemoteDebuggingReady } from "../utils/browser-extension"
import {
  isBrowserUrlBookmarked, readBrowserBookmarks, removeBrowserBookmark, toggleBrowserBookmark,
} from "../utils/browser-bookmarks"
import {
  clampCustomBrowserViewport, clampWebEmbedZoom, mergeBrowserQuickUrls, readRecentBrowserUrls,
  recordRecentBrowserUrl, resolveWebEmbedViewportSize, WEB_EMBED_ZOOM_MAX, WEB_EMBED_ZOOM_MIN,
  WEB_EMBED_ZOOM_STEP, type WebEmbedViewportPresetID,
} from "../utils/browser-viewport"
import {
  canGoBack, canGoForward, createBrowserHistory, currentBrowserHistoryUrl, pushBrowserHistory,
  stepBrowserHistory, type BrowserHistoryState,
} from "../utils/browser-history"
import { createClipboardCopy } from "./ui/clipboard-copy"
import {
  type BrowserPreviewLatestEvidenceResult, type BrowserPreviewAddressFeedback,
  type BrowserPreviewRenderedEvidence, type BrowserPreviewNativeScope, browserPreviewTabTitle,
  BROWSER_PREVIEW_ZOOM_MIN, BROWSER_PREVIEW_ZOOM_MAX, BROWSER_PREVIEW_ZOOM_STEP,
  type BrowserPreviewPanelProps,
} from "./BrowserPreviewPanel.contract"
import { browserPreviewErrorMessage, browserPreviewNativeOwner } from "./BrowserPreviewPanel.format"
import type { createBrowserEvidence } from "./BrowserPreviewPanel.evidence"
import type { createBrowserNativeLease } from "./BrowserPreviewPanel.native-lease"

export function createBrowserNavigationState(props: BrowserPreviewPanelProps) {
  const [viewportID, setViewportID] = createSignal<BrowserPreviewViewportID>("desktop")
  const [browserMenuOpen, setBrowserMenuOpen] = createSignal(false)
  const [menuFailure, setBrowserMenuError] = createSignal<string | LocalizedFeedback>("")
  const browserMenuError = () => feedbackText(menuFailure())
  const browserMenuOwner = `browser-menu:${props.tabID}`
  const [browserTabRequested, setBrowserTabRequested] = createSignal(false)
  const [manualNavigationRequest, setManualNavigationRequest] = createSignal<{ id: number; url: string }>()
  const [webPreviewNonce, setWebPreviewNonce] = createSignal(0)
  const [webHistory, setWebHistory] = createSignal<BrowserHistoryState>(createBrowserHistory())

  return {
    setBrowserMenuError, viewportID, browserTabRequested, manualNavigationRequest, webHistory,
    webPreviewNonce, setWebHistory, setWebPreviewNonce, setBrowserTabRequested, setManualNavigationRequest,
    setViewportID, browserMenuOpen, browserMenuOwner, setBrowserMenuOpen, browserMenuError,
  }
}

export function createBrowserNavigation(
  props: BrowserPreviewPanelProps,
  intent: ReturnType<typeof createBrowserNavigationState>,
  evidence: ReturnType<typeof createBrowserEvidence>,
  native: ReturnType<typeof createBrowserNativeLease>,
  evidenceForDisplay: () => BrowserPreviewRenderedEvidence | undefined,
) {
  const {
    setBrowserMenuError, setWebHistory, setWebPreviewNonce, setBrowserTabRequested,
    setManualNavigationRequest, setViewportID, viewportID, webHistory, manualNavigationRequest,
    browserMenuOpen, browserMenuOwner, setBrowserMenuOpen,
  } = intent
  const {
    configuredBrowserMode, isLive, panelActive, setBrowserEngine, setChosenEngine, acceptedWebProbe,
    activeWebPreviewUrl, taskMount, webEmbedHostMode, canRetryTarget, targetLoading,
    currentLatestEvidenceLoading, currentLatestEvidenceError, currentTarget, webPreviewUrl, targetUrl,
  } = evidence
  const {
    setNativeCurrentPage, nativePreviewError, nativePreviewScope, viewports, nativePreviewNavigationReady,
    navigateNativePreview, currentNativeLease, runNativePreviewNavigation, nativeCurrentPage,
    nativePreviewZoomActive, zoomFactor, zoomPercentLabel, nodeSelectionEnabled, adjustZoom, resetZoom,
    clearNodeSelection, startNodeSelection, setNativePreviewError,
  } = native

  const [viewportScopeKey, setViewportScopeKey] = createSignal("")

  // Codex-style address bar draft. Mirrors the resolved target URL unless the
  // user is mid-edit (addressDirty), so navigating/refresh updates the field
  // while typing keeps their in-flight entry.
  const [addressDraft, setAddressDraft] = createSignal("")
  const [addressDirty, setAddressDirty] = createSignal(false)
  const [addressSubmitting, setAddressSubmitting] = createSignal(false)
  const [addressExternalOpening, setAddressExternalOpening] = createSignal(false)
  const [addressFeedback, setAddressFeedback] = createSignal<BrowserPreviewAddressFeedback>()

  const [chosenTarget, setChosenTarget] = createSignal<BrowserTargetMode>()
  const targetMode = createMemo<BrowserTargetMode>(() => {
    const explicit = chosenTarget()
    if (explicit) return explicit
    const configured = configuredBrowserMode()
    if (configured === "remote_debugging") return "remote_debugging"
    if (configured === "extension") return "extension"
    return "isolated"
  })
  const extension = createBrowserExtensionMonitor(() => isLive() && panelActive())
  const extensionConnected = createMemo(() => extension()?.state() === "connected" && !extension()?.failed())
  const nativeRemoteReady = createMemo(() => isNativeRemoteDebuggingReady(extension()?.status()) && !extension()?.failed())
  const extensionReady = createMemo(() =>
    extensionConnected() || (nativeRemoteReady() && (targetMode() === "remote_debugging" || configuredBrowserMode() === "remote_debugging")),
  )
  const isRealBrowser = () => isLive() && (targetMode() === "extension" || targetMode() === "remote_debugging")
  const realTabs = () => {
    const status = extension()?.status()
    return targetMode() === "extension" && extensionConnected() && status ? browserExtensionTabs(status) : []
  }
  const liveEnabled = createMemo(() =>
    isLive() &&
    (targetMode() === "isolated" ||
      (targetMode() === "extension" && extensionConnected()) ||
      (targetMode() === "remote_debugging" && nativeRemoteReady())),
  )
  const live = createDockBrowser({
    sessionID: props.sessionID, directory: props.directory, active: panelActive, enabled: liveEnabled, targetMode,
    onExtensionActivity: refreshBrowserExtensionTabs,
  })
  // Pausing or replacing the extension ends the relay's existing debugging connection.
  let connectedAt: number | null = null
  createEffect(() => {
    const info = extension()?.status()
    if (!info || extension()?.failed()) return
    const replaced = connectedAt !== null && info.connectedAt !== connectedAt
    if (targetMode() === "extension" && (live.state() || live.opening()) && (!extensionConnected() || replaced)) {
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
    else evidence.refs.addressInput?.focus()
  }
  function chooseTarget(next: BrowserTargetMode) {
    setAddressDirty(false)
    setAddressFeedback(undefined)
    if (next === "extension" && !extensionConnected() && (configuredBrowserMode() === "remote_debugging" || nativeRemoteReady())) {
      setChosenTarget("remote_debugging")
      return
    }
    setChosenTarget(next)
  }
  function attachAgent(agent: { sessionId: string; mode?: string }) {
    setAddressDirty(false)
    setAddressFeedback(undefined)
    setChosenTarget(
      agent.mode === "extension"
        ? "extension"
        : agent.mode === "remote_debugging"
          ? "remote_debugging"
          : "isolated",
    )
    setBrowserEngine("live")
    setCustomViewport(undefined)
    setViewportPreset("custom")
    live.attach(agent.sessionId)
  }
  function connectRealBrowser(browserTabId?: number) {
    const agent = live.agent()
    if (browserTabId === undefined && agent?.mode === "extension") return attachAgent(agent)
    setChosenEngine("live")
    setChosenTarget("extension")
    setAddressDirty(false)
    setAddressFeedback(undefined)
    setCustomViewport(undefined)
    setViewportPreset("responsive")
    setViewportRotated(false)
    void live.openRealBrowser({ browserTabId })
  }
  function connectNativeRemoteBrowser() {
    const agent = live.agent()
    if (agent?.mode === "remote_debugging") return attachAgent(agent)
    setChosenEngine("live")
    setChosenTarget("remote_debugging")
    setAddressDirty(false)
    setAddressFeedback(undefined)
    setCustomViewport(undefined)
    setViewportPreset("responsive")
    setViewportRotated(false)
    void live.openRealBrowser()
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
    if (next === "responsive" && targetMode() === "extension") void live.resetViewport()
    else if (next !== "responsive" || !live.owned()) void live.resize(requestedViewport())
  }
  const adjustWebZoom = (delta: number) => {
    setWebZoomFactor((value) => clampWebEmbedZoom(value + delta))
  }
  const resetWebZoom = () => {
    setWebZoomFactor(1)
  }
  const webZoomPercentLabel = createMemo(() => `${Math.round(webZoomFactor() * 100)}%`)
  let nextManualNavigationRequestID = 0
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
    setManualNavigationRequest(undefined)
    setAddressSubmitting(false)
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
    | { kind: "extension" }
    | { kind: "web-loading" }
    | { kind: "web-iframe"; probe: WebEmbedProbeResult }
    | { kind: "web-card"; probe: WebEmbedProbeResult }
    | { kind: "unavailable" }
    | { kind: "empty" }
  const stageView = createMemo<BrowserPreviewStageView>(() => {
    if (isLive()) {
      if (live.state() || live.opening()) return { kind: "live" }
      return { kind: targetMode() === "extension" || targetMode() === "remote_debugging" ? "extension" : "empty" }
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

  let dispatchedManualNavigationRequestID = 0
  createEffect(() => {
    const request = manualNavigationRequest()
    if (!request || request.id === dispatchedManualNavigationRequestID || !nativePreviewNavigationReady()) return
    const lease = currentNativeLease()
    if (lease?.scope.manualRequestID === request.id) {
      dispatchedManualNavigationRequestID = request.id
      setAddressDraft(request.url)
      setAddressDirty(false)
      setAddressSubmitting(false)
      return
    }
    const result = runNativePreviewNavigation((lease) =>
      navigateBrowserPreviewNativeUrl(browserPreviewNativeOwner(lease), request.url),
    )
    if (!result) return
    dispatchedManualNavigationRequestID = request.id
    void result
      .then(() => {
        if (manualNavigationRequest()?.id !== request.id) return
        setAddressDraft(request.url)
        setAddressDirty(false)
        setAddressSubmitting(false)
      })
      .catch((error) => {
        if (manualNavigationRequest()?.id !== request.id) return
        setAddressFeedback({ key: "navigation_failed", diagnostic: browserPreviewErrorMessage(error) })
        setAddressSubmitting(false)
        setManualNavigationRequest(undefined)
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
  const addressInputAvailable = createMemo(
    () => (addressNavigationSupported() || addressExternalOpenSupported()) && !addressActionBusy(),
  )
  const addressNavigationAvailable = createMemo(() =>
    addressNavigationSupported() && !addressActionBusy() && (!isLive() || liveEnabled()),
  )
  const addressExternalOpenAvailable = createMemo(() => addressExternalOpenSupported() && !addressActionBusy())
  function readAddressInput(raw: string): string | undefined {
    try {
      return isLive() && raw === "about:blank" ? raw : normalizeBrowserPreviewNativeUrl(raw)
    } catch (error) {
      setAddressFeedback({ key: "invalid", diagnostic: browserPreviewErrorMessage(error) })
    }
  }

  function requestAddressNavigation(url: string): void {
    setAddressFeedback(undefined)
    // Protect the submitted address before switching away from an empty
    // page. The live receipt will replace it with the final redirected URL.
    setAddressDirty(isLive())
    setAddressDraft(url)
    if (isLive() && !liveEnabled()) {
      setAddressSubmitting(false)
      return
    }
    setRecentUrls(recordRecentBrowserUrl(url))
    if (isLive()) {
      setAddressSubmitting(false)
      const native = targetMode() === "extension" && resolvedSize().widthPx === null
      void live.navigate(url, native ? undefined : requestedViewport()).then(() => {
        if (addressDraft() === url && !live.error()) setAddressDirty(false)
      })
      return
    }
    if (webEmbedHostMode()) {
      setWebHistory((current) => pushBrowserHistory(current, url))
      setWebPreviewNonce((value) => value + 1)
      setAddressSubmitting(false)
      return
    }
    setAddressSubmitting(true)
    setNativeCurrentPage(undefined)
    setBrowserTabRequested(true)
    setManualNavigationRequest({ id: ++nextManualNavigationRequestID, url })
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
    if (!request || request.id !== dispatchedManualNavigationRequestID || !page?.url) return
    setManualNavigationRequest(undefined)
  })

  async function openBrowserMenu(anchor: HTMLElement): Promise<void> {
    if (browserMenuOpen()) {
      await closeCommandMenuSurface(browserMenuOwner)
      return
    }
    const nativeActionsAvailable = nativePreviewZoomActive()
    const webZoomAvailable = !isLive() && webEmbedHostMode() && Boolean(activeWebPreviewUrl())
    const zoomAvailable = nativeActionsAvailable || webZoomAvailable
    const currentZoom = nativeActionsAvailable ? zoomFactor() : webZoomFactor()
    const minZoom = nativeActionsAvailable ? BROWSER_PREVIEW_ZOOM_MIN : WEB_EMBED_ZOOM_MIN
    const maxZoom = nativeActionsAvailable ? BROWSER_PREVIEW_ZOOM_MAX : WEB_EMBED_ZOOM_MAX
    const zoomLabel = nativeActionsAvailable ? zoomPercentLabel() : webZoomPercentLabel()
    const currentUrl = displayedAddress() || addressDraft().trim()
    setBrowserMenuError("")
    setBrowserMenuOpen(true)
    try {
      await openCommandMenuSurface({
        owner: browserMenuOwner,
        anchor,
        groups: [
          {
            heading: t("browser_preview.zoom.label"),
            layout: "toolbar",
            items: [
              {
                id: "zoom-out",
                label: t("browser_preview.zoom.out_title"),
                ariaLabel: t("browser_preview.zoom.out_title"),
                icon: "zoom-out",
                iconOnly: true,
                enabled: zoomAvailable && currentZoom > minZoom,
              },
              {
                id: "zoom-reset",
                label: zoomLabel,
                ariaLabel: t("browser_preview.zoom.reset_title"),
                enabled: zoomAvailable,
              },
              {
                id: "zoom-in",
                label: t("browser_preview.zoom.in_title"),
                ariaLabel: t("browser_preview.zoom.in_title"),
                icon: "zoom-in",
                iconOnly: true,
                enabled: zoomAvailable && currentZoom < maxZoom,
              },
            ],
          },
          {
            items: [
              {
                id: "copy-url",
                label: t("browser_preview.web.copy_url"),
                icon: "copy",
                enabled: Boolean(currentUrl),
              },
              ...(nativeActionsAvailable
                ? [
                    {
                      id: "select-element",
                      label: t("browser_preview.selection.title"),
                      icon: "message" as const,
                      checked: nodeSelectionEnabled(),
                      enabled: nativeActionsAvailable,
                    },
                  ]
                : []),
            ],
          },
        ],
        onDismiss: () => setBrowserMenuOpen(false),
        onError: (error) => setBrowserMenuError(browserPreviewErrorMessage(error)),
        onAction: (itemID) => {
          const actions: Record<string, () => void> = {
            "zoom-out": () =>
              nativeActionsAvailable
                ? adjustZoom(-BROWSER_PREVIEW_ZOOM_STEP)
                : adjustWebZoom(-WEB_EMBED_ZOOM_STEP),
            "zoom-reset": () => (nativeActionsAvailable ? resetZoom() : resetWebZoom()),
            "zoom-in": () =>
              nativeActionsAvailable
                ? adjustZoom(BROWSER_PREVIEW_ZOOM_STEP)
                : adjustWebZoom(WEB_EMBED_ZOOM_STEP),
            "copy-url": () => void chromeUrlCopy.copy(),
            "select-element": () => nodeSelectionEnabled() ? clearNodeSelection() : startNodeSelection(),
          }
          const action = actions[itemID]
          if (!action) throw new Error(`Unknown Browser menu action: ${itemID}`)
          action()
        },
      })
    } catch (error) {
      setBrowserMenuOpen(false)
      setBrowserMenuError(browserPreviewErrorMessage(error))
    }
  }

  onCleanup(() => {
    setBrowserMenuOpen(false)
    void closeCommandMenuSurface(browserMenuOwner)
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
    setAddressFeedback, addressFeedback, targetMode, extension, extensionReady, isRealBrowser, realTabs,
    live, bookmarks, bookmarked, updateBookmarks, viewportPreset, viewportRotated, resolvedSize,
    shownViewport, commitDimension, rotateViewport, switchEngine, chooseTarget, attachAgent,
    connectRealBrowser, connectNativeRemoteBrowser, webZoomFactor, activePorts, quickUrlEntries, selectViewportPreset, adjustWebZoom,
    resetWebZoom, webZoomPercentLabel, webCardUrlCopy, stageKind, canNavigateBack, canNavigateForward,
    navigatePreview, pageTitle, displayedAddress, chromeUrlCopy, addressNavigationSupported,
    addressActionBusy, addressInputAvailable, addressNavigationAvailable, addressExternalOpenAvailable,
    readAddressInput, requestAddressNavigation, openExternalUrl, openAddressInDefaultBrowser,
    openBrowserMenu, refs,
  }
}
