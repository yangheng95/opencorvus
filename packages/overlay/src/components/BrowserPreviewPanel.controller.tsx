import { reportError as reportDiagnostic, formatErrorDetails } from "../services/diagnostics"
import { feedbackText, type LocalizedFeedback } from "../utils/i18n"
import { createEffect, createMemo, createResource, createSignal, onCleanup } from "solid-js"
import {
  loadTaskBrowserPreviewEvidence, loadTaskBrowserPreviewEvidenceCaptureObjectUrl, probeWebEmbedTarget,
  type BrowserPreviewViewportID, type WebEmbedProbeResult,
} from "../services/browser-preview"
import {
  browserPreviewNativeCurrentPageAvailable, browserPreviewNativeNavigationAvailable,
  browserPreviewNativeSurfaceAvailable, browserPreviewNativeUrlNavigationAvailable, BrowserPreviewNativeSyncError,
  closeBrowserPreviewNativeSurface, teardownBrowserPreview, getBrowserPreviewNativeCurrentPage,
  navigateBrowserPreviewNativeUrl, navigateBrowserPreviewNativeSurface, normalizeBrowserPreviewNativeUrl,
  setBrowserPreviewNativeZoom, setNativeSelectionEnabled, syncBrowserPreviewNativeSurface, takeNativeSelection,
} from "../services/browser-preview-native"
import type {
  BrowserPreviewNativeNavigationAction, BrowserPreviewNativePage, BrowserPreviewNativeSelection,
  BrowserPreviewNativeSelectionLabels, BrowserPreviewNativeSelectionPalette,
  BrowserPreviewNativeSelectionPresentation,
} from "../services/host-transport"
import { registerNativeSurfaceOcclusionHooks } from "../services/native-surface-occlusion"
import { closeCommandMenuSurface, openCommandMenuSurface } from "../services/command-menu-surface"
import { getHostTransport } from "../services/host-transport-runtime"
import { detectedPortsForDirectory } from "../services/detected-ports"
import { observeAppliedTheme } from "../services/theme"
import { t } from "../utils/i18n"
import { nativeOpen } from "../utils/native"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { documentChatTarget, sendContextToChat } from "../services/right-dock-chat-bridge"
import { createDockBrowser, type BrowserTargetMode } from "./BrowserDockLive"
import { createBrowserExtensionMonitor, refreshBrowserExtensionTabs } from "./BrowserExtensionCard"
import { browserExtensionTabs } from "../utils/browser-extension"
import { appStore } from "../store/app"
import {
  isBrowserUrlBookmarked, readBrowserBookmarks, removeBrowserBookmark, toggleBrowserBookmark,
} from "../utils/browser-bookmarks"
import {
  clampCustomBrowserViewport, clampWebEmbedZoom, mergeBrowserQuickUrls, readRecentBrowserUrls,
  recordRecentBrowserUrl, resolveWebEmbedViewportSize, WEB_EMBED_ZOOM_MAX, WEB_EMBED_ZOOM_MIN, WEB_EMBED_ZOOM_STEP,
  type WebEmbedViewportPresetID,
} from "../utils/browser-viewport"
import {
  canGoBack, canGoForward, createBrowserHistory, currentBrowserHistoryUrl, mountBrowserHistory, pushBrowserHistory, stepBrowserHistory, type BrowserHistoryState,
} from "../utils/browser-history"
import { randomUUID } from "../utils/random-id"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import {
  type BrowserPreviewNativeLease, type BrowserPreviewLatestEvidenceScope, type BrowserPreviewLatestEvidenceResult,
  isAbortError, clampBrowserPreviewZoom, type BrowserPreviewAddressFeedback, type BrowserPreviewRenderedEvidence,
  type BrowserPreviewNativeScope, type BrowserPreviewEvidenceImageLoadResult, type BrowserPreviewEvidenceImage,
  type BrowserPreviewNativeRequestOwner, DetachedBrowserPreviewNativeLeaseError, browserPreviewTabTitle,
  BROWSER_PREVIEW_ZOOM_MIN, BROWSER_PREVIEW_ZOOM_MAX, BROWSER_PREVIEW_ZOOM_STEP, type BrowserPreviewPanelProps,
} from "./BrowserPreviewPanel.contract"
import {
  browserPreviewErrorMessage, browserPreviewLogicalTargetKey, browserPreviewNativeElementBounds,
  browserPreviewNativeBoundsKey, browserPreviewNativeOwner,
} from "./BrowserPreviewPanel.format"
import { createNativeCommands, type createNativeTransitions } from "./BrowserPreviewPanel.commands"

export function createBrowserPreviewPanelController(
  props: BrowserPreviewPanelProps,
  { runNativeLeaseTransition, awaitNativeTransitions }: ReturnType<typeof createNativeTransitions>,
) {
  const mountGeneration = randomUUID()
  const mountedTabID = props.tabID
  let panelElement: HTMLElement | undefined
  const [appliedTheme, setAppliedTheme] = createSignal(document.documentElement.dataset.theme || "light")
  onCleanup(observeAppliedTheme(setAppliedTheme))
  const [viewportID, setViewportID] = createSignal<BrowserPreviewViewportID>("desktop")
  const [viewportScopeKey, setViewportScopeKey] = createSignal("")
  const [nativeFailure, setNativePreviewError] = createSignal<string | LocalizedFeedback>("")
  const nativePreviewError = () => feedbackText(nativeFailure())
  const [nativePreviewCleanupError, setNativePreviewCleanupError] = createSignal("")
  const [nativeLeaseTransitionFailure, setNativeLeaseTransitionFailure] = createSignal<{ error: unknown }>()
  const [nativePreviewSyncing, setNativePreviewSyncing] = createSignal(false)
  // True only after the native child webview has been created by a successful
  // sync. Zoom must not be pushed before this or Rust rejects the command with
  // "browser preview webview is not mounted".
  const [nativePreviewMounted, setNativePreviewMounted] = createSignal(false)
  const [annotationTarget, setAnnotationTarget] = createSignal<string>()
  const nodeSelectionEnabled = () => annotationTarget() !== undefined
  const startNodeSelection = () => {
    const target = documentChatTarget()
    if (target === undefined) return setBrowserMenuError({ key: "browser_preview.live.chat_unavailable" })
    setAnnotationTarget(target)
  }
  // User-driven page-content zoom (browser-style Ctrl +/-). Multiplied by the
  // viewport-fit base zoom to produce the WebView2 ZoomFactor we push to Rust.
  const [zoomFactor, setZoomFactor] = createSignal(1)
  // Actual final URL of the live native webview (after redirects/navigations),
  // polled while the surface is mounted so the address bar reflects reality.
  const [nativeCurrentPage, setNativeCurrentPage] = createSignal<BrowserPreviewNativePage>()
  // CSS width of the mounted native surface, tracked so we can fit the selected
  // viewport width into it. Set from the sync bounds; 0 until first mount.
  const [nativeSurfaceWidth, setNativeSurfaceWidth] = createSignal(0)
  const [nativeLeaseRevision, setNativeLeaseRevision] = createSignal(0)
  let activeNativeLease: BrowserPreviewNativeLease | undefined
  function currentNativeLease(): BrowserPreviewNativeLease | undefined {
    nativeLeaseRevision()
    return activeNativeLease
  }
  const panelActive = createMemo(() => props.active())
  const configuredBrowserMode = createMemo<string | undefined>((previous) =>
    appStore.config ? appStore.config.browser?.mode : previous,
  )
  const [chosenEngine, setChosenEngine] = createSignal<"embed" | "live">()
  const browserEngine = createMemo<"embed" | "live">(() =>
    chosenEngine() ?? (configuredBrowserMode() === "extension" ? "live" : "embed"),
  )
  const setBrowserEngine = (next: "embed" | "live") => setChosenEngine(next)
  const isLive = () => browserEngine() === "live"
  const currentTarget = () => props.targetRead?.target()
  const targetLoading = () => props.targetRead?.loading() ?? false
  const canRetryTarget = () => props.targetRead?.retryable()
  let addressInput: HTMLInputElement | undefined
  let retryFocus: { button: HTMLButtonElement; owned: boolean } | undefined

  async function retryTarget(button: HTMLButtonElement): Promise<void> {
    const read = props.targetRead
    const scope = read?.scope()
    if (!read || !scope || !read.retryable() || targetLoading()) return
    const focus = { button, owned: document.activeElement === button }
    retryFocus = focus
    try {
      const accepted = await read.retry()
      if (!accepted || read.scope() !== scope || retryFocus !== focus || !focus.owned || !panelActive()) return
      if (document.activeElement !== button && document.activeElement !== document.body) return
      if (addressInput?.isConnected && !addressInput.disabled) addressInput.focus()
    } finally {
      if (retryFocus === focus) retryFocus = undefined
    }
  }
  onCleanup(() => { retryFocus = undefined })
  const latestEvidenceScope = createMemo<BrowserPreviewLatestEvidenceScope | undefined>(() => {
    if (!panelActive() || isLive()) return undefined
    const taskID = props.taskID()
    const targetID = currentTarget()?.id
    const evidenceID = currentTarget()?.latestEvidenceIDs?.[viewportID()]
    const directory = props.directory()
    if (!taskID || !directory || !targetID || !evidenceID) return undefined
    return { taskID, directory, evidenceID, targetID, viewportID: viewportID(), authority: captureApiAuthority() }
  })
  let latestEvidenceAbort: AbortController | undefined
  const [latestEvidence] = createResource(
    latestEvidenceScope,
    async (scope): Promise<BrowserPreviewLatestEvidenceResult> => {
      latestEvidenceAbort?.abort()
      const controller = new AbortController()
      latestEvidenceAbort = controller
      try {
        return {
          ...scope,
          status: "loaded",
          evidence: await loadTaskBrowserPreviewEvidence({ ...scope, signal: controller.signal }),
        }
      } catch (error) {
        if (isAbortError(error)) throw error
        return { ...scope, status: "failed", message: browserPreviewErrorMessage(error) }
      } finally {
        if (latestEvidenceAbort === controller) latestEvidenceAbort = undefined
      }
    },
  )
  const viewports = createMemo(() => currentTarget()?.viewports ?? [])
  const activeViewport = createMemo(() => {
    const list = viewports()
    return list.find((item) => item.id === viewportID()) ?? list[0]
  })
  // Base zoom fits the selected viewport width into the mounted surface. With
  // WebView2 zoom, layout viewport width is roughly surfaceWidth / zoom, so
  // `surfaceWidth / viewportWidth` makes desktop/tablet/mobile render at their
  // selected CSS width while scaling the result into the visible native surface.
  const viewportBaseZoom = createMemo(() => {
    const surfaceWidth = nativeSurfaceWidth()
    const viewportWidth = activeViewport()?.width ?? 0
    if (surfaceWidth <= 0 || viewportWidth <= 0) return 1
    return surfaceWidth / viewportWidth
  })
  // Final WebView2 ZoomFactor = viewport-fit base × user manual zoom, clamped.
  const effectiveZoom = createMemo(() => clampBrowserPreviewZoom(viewportBaseZoom() * zoomFactor()))
  // Percent shown in the toolbar reflects the user-facing manual zoom, not the
  // viewport-fit base (which is an implicit "fit" the user did not request).
  const zoomPercentLabel = createMemo(() => `${Math.round(zoomFactor() * 100)}%`)
  const targetUrl = createMemo(() => currentTarget()?.url)
  // Codex-style address bar draft. Mirrors the resolved target URL unless the
  // user is mid-edit (addressDirty), so navigating/refresh updates the field
  // while typing keeps their in-flight entry.
  const [addressDraft, setAddressDraft] = createSignal("")
  const [addressDirty, setAddressDirty] = createSignal(false)
  const [addressSubmitting, setAddressSubmitting] = createSignal(false)
  const [addressExternalOpening, setAddressExternalOpening] = createSignal(false)
  const [addressFeedback, setAddressFeedback] = createSignal<BrowserPreviewAddressFeedback>()
  const [browserMenuOpen, setBrowserMenuOpen] = createSignal(false)
  const [menuFailure, setBrowserMenuError] = createSignal<string | LocalizedFeedback>("")
  const browserMenuError = () => feedbackText(menuFailure())
  const browserMenuOwner = `browser-menu:${props.tabID}`
  const [browserTabRequested, setBrowserTabRequested] = createSignal(false)
  const [manualNavigationRequest, setManualNavigationRequest] = createSignal<{ id: number; url: string }>()
  const [webPreviewNonce, setWebPreviewNonce] = createSignal(0)
  const [webHistory, setWebHistory] = createSignal<BrowserHistoryState>(createBrowserHistory())
  const [chosenTarget, setChosenTarget] = createSignal<BrowserTargetMode>()
  const targetMode = createMemo<BrowserTargetMode>(() =>
    chosenTarget() ?? (configuredBrowserMode() === "extension" ? "extension" : "isolated"),
  )
  const extension = createBrowserExtensionMonitor(() => isLive() && panelActive())
  const extensionReady = createMemo(() => extension()?.state() === "connected" && !extension()?.failed())
  const isRealBrowser = () => isLive() && targetMode() === "extension"
  const realTabs = () => {
    const status = extension()?.status()
    return isRealBrowser() && extensionReady() && status ? browserExtensionTabs(status) : []
  }
  const liveEnabled = createMemo(() => isLive() && (targetMode() === "isolated" || extensionReady()))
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
    if (targetMode() === "extension" && (live.state() || live.opening()) && (!extensionReady() || replaced)) {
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
  const fitTab = createMemo(() => isLive() && targetMode() !== "extension" && panelActive() && live.owned() &&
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
    else addressInput?.focus()
  }
  function chooseTarget(next: BrowserTargetMode) {
    setAddressDirty(false)
    setAddressFeedback(undefined)
    setChosenTarget(next)
  }
  function attachAgent(agent: { sessionId: string; mode?: string }) {
    chooseTarget(agent.mode === "extension" ? "extension" : "isolated")
    setAddressDirty(false)
    setAddressFeedback(undefined)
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
  const webEmbedHostMode = () => !browserPreviewNativeSurfaceAvailable()
  const webPreviewUrl = () => currentBrowserHistoryUrl(webHistory())
  const activeWebPreviewUrl = createMemo(() => {
    if (!webEmbedHostMode()) return ""
    return webPreviewUrl()
  })

  let webProbeAbort: AbortController | undefined
  const [webProbeResult, { refetch: refetchWebProbe }] = createResource(
    () => {
      const url = activeWebPreviewUrl()
      if (isLive() || !webEmbedHostMode() || !url) return undefined
      return {
        url,
        nonce: webPreviewNonce(),
        viewerOrigin: typeof window !== "undefined" ? window.location.origin : undefined,
        authority: captureApiAuthority(),
      }
    },
    async (scope) => {
      webProbeAbort?.abort()
      const controller = new AbortController()
      webProbeAbort = controller
      try {
        const probe = await probeWebEmbedTarget({
          url: scope.url,
          viewerOrigin: scope.viewerOrigin,
          authority: scope.authority,
          signal: controller.signal,
        })
        return { scope, probe }
      } catch (error) {
        if (controller.signal.aborted) return
        const probe: WebEmbedProbeResult = {
          url: scope.url,
          finalUrl: scope.url,
          embeddable: false,
          blockReason: "unreachable",
          detail: browserPreviewErrorMessage(error),
        }
        return { scope, probe }
      } finally {
        if (webProbeAbort === controller) webProbeAbort = undefined
      }
    },
  )
  onCleanup(() => webProbeAbort?.abort())
  const acceptedWebProbe = createMemo(() => {
    if (isLive() || webProbeResult.loading) return
    const result = webProbeResult()
    if (!result || result.scope.url !== activeWebPreviewUrl() || result.scope.nonce !== webPreviewNonce() ||
      !isApiAuthorityCurrent(result.scope.authority)) return
    return result.probe
  })
  const webCardUrlCopy = createClipboardCopy({
    text: () => acceptedWebProbe()?.finalUrl || activeWebPreviewUrl(),
    label: () => t("browser_preview.web.copy_url"),
    diagnosticID: "browser-preview-copy-url",
  })
  const taskMount = createMemo(() => {
    if (isLive()) return
    const taskID = props.taskID()
    const directory = props.directory()
    const resolved = currentTarget()
    if (!taskID || !directory || resolved?.status !== "ready" || !resolved.id || !resolved.url) return
    return mountBrowserHistory(taskID, directory, resolved.id, resolved.url)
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
  const renderedEvidence = createMemo<BrowserPreviewRenderedEvidence | undefined>(() => {
    const resolved = currentTarget()
    if (resolved?.status !== "ready" || !resolved.id) return undefined
    const scope = latestEvidenceScope()
    const latest = latestEvidence()
    const taskID = props.taskID()
    const targetID = resolved.id
    if (
      !scope ||
      !latest ||
      !isApiAuthorityCurrent(latest.authority) ||
      latest.status !== "loaded" ||
      !taskID ||
      !targetID
    )
      return undefined
    if (
      latest.taskID !== scope.taskID ||
      latest.directory !== scope.directory ||
      latest.targetID !== scope.targetID ||
      latest.evidenceID !== scope.evidenceID ||
      latest.viewportID !== scope.viewportID
    ) {
      return undefined
    }
    const evidence = latest.evidence
    const selectedViewportID = viewportID()
    if (evidence.taskID !== taskID || evidence.targetID !== targetID || evidence.viewportID !== selectedViewportID) {
      return undefined
    }
    if (evidence.id !== scope.evidenceID) {
      return undefined
    }
    return {
      ...evidence,
      viewportID: selectedViewportID,
    }
  })
  const currentLatestEvidenceError = createMemo(() => {
    const scope = latestEvidenceScope()
    if (!scope || latestEvidence.loading || renderedEvidence()) return undefined
    const latest = latestEvidence()
    if (!latest || !isApiAuthorityCurrent(latest.authority) || latest.status !== "failed") return undefined
    if (
      latest.taskID !== scope.taskID ||
      latest.directory !== scope.directory ||
      latest.targetID !== scope.targetID ||
      latest.evidenceID !== scope.evidenceID ||
      latest.viewportID !== scope.viewportID
    ) {
      return undefined
    }
    return latest
  })
  const currentLatestEvidenceLoading = createMemo(() =>
    Boolean(latestEvidenceScope() && latestEvidence.loading && !renderedEvidence()),
  )
  const previewActionPending = createMemo(() => targetLoading() || currentLatestEvidenceLoading())
  const nativePreviewScope = createMemo<BrowserPreviewNativeScope | undefined>(
    () => {
      if (isLive() || !panelActive() || !browserPreviewNativeSurfaceAvailable()) return undefined
      if (browserTabRequested()) {
        const request = manualNavigationRequest()
        const mountUrl = request?.url || nativeCurrentPage()?.url
        if (!mountUrl) return undefined
        return {
          tabID: props.tabID,
          mountKey: "operator-browser-tab",
          mountUrl,
          manualRequestID: request?.id,
        }
      }
      const mount = taskMount()
      if (!mount) return undefined
      return {
        tabID: props.tabID,
        mountKey: mount.key,
        mountUrl: currentBrowserHistoryUrl(mount.history),
      }
    },
    undefined,
    {
      // This memo rebuilds a fresh object on every dependency change. Without a
      // stable equality check its identity churns on every open/close cycle,
      // and the stage view keyed on it re-reads the condition after it has
      // flipped to undefined mid-flush, which crashed the panel render and made
      // the browser preview refuse to reopen. Compare by scope key so the
      // identity only changes when the scope actually changes.
      equals: (prev, next) => {
        if (prev === next) return true
        if (!prev || !next) return false
        return browserPreviewLogicalTargetKey(prev) === browserPreviewLogicalTargetKey(next)
      },
    },
  )
  // Zoom controls (buttons + hotkeys) only act on a live native preview surface.
  const nativePreviewZoomActive = createMemo(
    () => Boolean(currentNativeLease()) && browserPreviewNativeSurfaceAvailable(),
  )
  // Stable single-accessor conditions for the <Switch> below. Reading a signal
  // twice inside a <Match when={...}> ternary (or gating one behind a compound
  // expression) lets the resolved value flip between the guard check and the
  // keyed child's read, which surfaces as "Stale read from <Match>". Funnel
  // each through its own memo so the Match reads one consistent value.
  const evidenceForDisplay = createMemo(() => {
    if (nodeSelectionEnabled()) return undefined
    return renderedEvidence()
  })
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
      return { kind: targetMode() === "extension" ? "extension" : "empty" }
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
  let captureImageAbort: AbortController | undefined
  const [captureImage, { mutate: setCaptureImage }] = createResource(
    () => {
      if (!panelActive() || isLive()) return undefined
      if (nativePreviewScope()) return undefined
      const evidence = renderedEvidence()
      if (!evidence?.captureAvailable || !evidence.id) {
        return undefined
      }
      const directory = props.directory()
      if (!directory) return undefined
      return {
        taskID: evidence.taskID,
        directory,
        evidenceID: evidence.id,
        viewportID: evidence.viewportID,
        authority: captureApiAuthority(),
      }
    },
    async (scope): Promise<BrowserPreviewEvidenceImageLoadResult> => {
      captureImageAbort?.abort()
      const controller = new AbortController()
      captureImageAbort = controller
      try {
        const capture = await loadTaskBrowserPreviewEvidenceCaptureObjectUrl({
          ...scope,
          signal: controller.signal,
        })
        const currentEvidence = renderedEvidence()
        const stillOwnsScope =
          panelActive() &&
          isApiAuthorityCurrent(scope.authority) &&
          captureImageAbort === controller &&
          !controller.signal.aborted &&
          props.directory() === scope.directory &&
          currentEvidence?.taskID === scope.taskID &&
          currentEvidence.id === scope.evidenceID &&
          currentEvidence.viewportID === scope.viewportID
        if (!stillOwnsScope) {
          URL.revokeObjectURL(capture.url)
          throw new DOMException("Browser Preview capture scope changed", "AbortError")
        }
        return {
          ...scope,
          status: "loaded",
          url: capture.url,
          resourceUrl: capture.resourceUrl,
        }
      } catch (error) {
        if (isAbortError(error)) throw error
        return {
          ...scope,
          status: "failed",
          message: browserPreviewErrorMessage(error),
        }
      } finally {
        if (captureImageAbort === controller) captureImageAbort = undefined
      }
    },
  )
  const currentCaptureImage = createMemo(() => {
    const evidence = renderedEvidence()
    const image = captureImage()
    const directory = props.directory()
    if (!evidence?.id || !image) return undefined
    if (image.status !== "loaded" || !isApiAuthorityCurrent(image.authority)) return undefined
    if (
      image.taskID !== evidence.taskID ||
      image.evidenceID !== evidence.id ||
      image.viewportID !== evidence.viewportID ||
      image.directory !== directory
    ) {
      return undefined
    }
    return image
  })
  const currentCaptureImageError = createMemo(() => {
    const evidence = renderedEvidence()
    if (!evidence?.captureAvailable || !evidence.id) {
      return undefined
    }
    const result = captureImage()
    if (!result || result.status !== "failed" || !isApiAuthorityCurrent(result.authority)) return undefined
    if (
      result.taskID !== evidence.taskID ||
      result.evidenceID !== evidence.id ||
      result.viewportID !== evidence.viewportID ||
      result.directory !== props.directory()
    ) {
      return undefined
    }
    return feedbackText({ key: "browser_preview.evidence.image_failed", diagnostic: result.message })
  })

  createEffect<BrowserPreviewEvidenceImage | undefined>((previous) => {
    const current = captureImage()
    if (previous?.url && (current?.status !== "loaded" || previous.url !== current.url))
      URL.revokeObjectURL(previous.url)
    return current?.status === "loaded" ? current : undefined
  })

  createEffect(() => {
    if (panelActive()) return
    latestEvidenceAbort?.abort()
    captureImageAbort?.abort()
    const current = captureImage()
    if (current?.status === "loaded") URL.revokeObjectURL(current.url)
    setCaptureImage(undefined)
  })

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

  let nativeSurfaceOccluded = false
  const { runNativeLeaseCommand, observeSettledNativeLeaseCommand, requestOwnerIsCurrent } = createNativeCommands(() => activeNativeLease)

  const createNativeLease = (scope: BrowserPreviewNativeScope): BrowserPreviewNativeLease => {
    if (activeNativeLease) {
      throw new Error("Browser preview native lease acquisition requires the previous lease to be detached.")
    }
    const lease: BrowserPreviewNativeLease = {
      key: randomUUID(),
      logicalTargetKey: browserPreviewLogicalTargetKey(scope),
      scope,
      commandTail: Promise.resolve(),
      nextRequestID: 0,
      navigationOwner: 0,
      activeRequest: {},
    }
    activeNativeLease = lease
    setNativeLeaseRevision((value) => value + 1)
    return lease
  }

  const detachNativeLease = (expected?: BrowserPreviewNativeLease): BrowserPreviewNativeLease | undefined => {
    if (!activeNativeLease || (expected && activeNativeLease !== expected)) return undefined
    const detached = activeNativeLease
    activeNativeLease = undefined
    setNativeLeaseRevision((value) => value + 1)
    lastNativePreviewSyncKey = ""
    nativePreviewSyncSequence += 1
    setNativePreviewSyncing(false)
    return detached
  }

  const [unsent, setUnsent] = createSignal<{ selection: BrowserPreviewNativeSelection; comment: string }>()
  const buildNodeCommentDraft = (selection: BrowserPreviewNativeSelection, comment: string): string => {
    const url = targetUrl() ?? ""
    const details = [
      t("browser_preview.comment.heading", { comment }),
      "",
      `${t("browser_preview.comment.page")}: ${selection.pageTitle || currentTarget()?.url || url}`,
      `URL: ${selection.pageUrl || url}`,
      `${t("browser_preview.comment.target")}: ${selection.pageTitle || selection.label} <${selection.tagName || selection.label}>`,
      `${t("browser_preview.comment.source")}: ${selection.sourceHint || selection.domPath || selection.selector || "DOM"}`,
      `${t("browser_preview.comment.node")}: ${selection.label}`,
      t("browser_preview.comment.region", { x: selection.x, y: selection.y, width: selection.width, height: selection.height }),
    ]
    if (selection.textPreview) details.push(`${t("browser_preview.comment.text")}: ${selection.textPreview}`)
    if (selection.computedColor) details.push(`${t("browser_preview.comment.color")}: ${selection.computedColor}`)
    if (selection.computedFont) details.push(`${t("browser_preview.comment.font")}: ${selection.computedFont}`)
    if (selection.jsPath) details.push(`${t("browser_preview.comment.path")}: ${selection.jsPath}`)
    return details.join("\n")
  }

  const applyGuestNodeComment = (selection: BrowserPreviewNativeSelection, comment: string) => {
    const target = annotationTarget()
    if (target === undefined || !comment.trim() || !sendContextToChat(buildNodeCommentDraft(selection, comment), target)) {
      setUnsent({ selection, comment })
      return
    }
    clearNodeSelection()
  }

  const nativeSelectionLabels = (): BrowserPreviewNativeSelectionLabels => ({
    page: t("browser_preview.comment.page"),
    target: t("browser_preview.comment.target"),
    source: t("browser_preview.comment.source"),
    color: t("browser_preview.comment.color"),
    font: t("browser_preview.comment.font"),
    placeholder: t("browser_preview.comment.placeholder"),
    cancel: t("browser_preview.comment.cancel"),
    send: t("browser_preview.comment.send"),
    label: t("browser_preview.comment.label"),
    annotate: t("browser_preview.comment.annotate"),
    contextHint: t("browser_preview.comment.context_hint"),
  })

  const nativeSelectionPalette = (): BrowserPreviewNativeSelectionPalette => {
    appliedTheme()
    const styles = window.getComputedStyle(document.documentElement)
    const semanticColor = (name: string): string => {
      const value = styles.getPropertyValue(name).trim()
      if (!value) throw new Error(`Browser preview annotation palette token ${name} is unavailable.`)
      return value
    }
    return {
      surface: semanticColor("--surface"),
      surfaceInset: semanticColor("--surface-inset"),
      surfaceHover: semanticColor("--surface-hover"),
      text: semanticColor("--text-strong"),
      textMuted: semanticColor("--text-muted"),
      border: semanticColor("--border"),
      accent: semanticColor("--accent"),
      accentDim: semanticColor("--accent-dim"),
      accentRing: semanticColor("--accent-ring"),
      shadow: semanticColor("--shadow-lg"),
    }
  }

  const nativeSelectionPresentation = (): BrowserPreviewNativeSelectionPresentation => ({
    labels: nativeSelectionLabels(),
    palette: nativeSelectionPalette(),
  })

  let nativeSurfaceElement: HTMLElement | null = null
  let nativeSurfaceScrollElement: HTMLElement | null = null
  let nativeSurfaceResizeObserver: ResizeObserver | null = null
  let lastNativePreviewSyncKey = ""
  let nativePreviewSyncSequence = 0

  const syncNativePreviewOnFrame = createAnimationFrameScheduler(() => {
    void syncNativePreviewSurface()
  })

  function currentNativePreviewSyncKey(): string {
    const scope = nativePreviewScope()
    const lease = currentNativeLease()
    const element = nativeSurfaceElement
    if (!scope || !lease || lease.logicalTargetKey !== browserPreviewLogicalTargetKey(scope) || !element) return ""
    if (!browserPreviewNativeSurfaceAvailable()) return ""
    const bounds = browserPreviewNativeElementBounds(element)
    if (!bounds) return ""
    return `${lease.key}:${browserPreviewNativeBoundsKey(bounds)}`
  }

  const nativePreviewNavigationReady = createMemo(() => {
    nativePreviewSyncing()
    const syncKey = currentNativePreviewSyncKey()
    return Boolean(
      syncKey &&
        lastNativePreviewSyncKey === syncKey &&
        browserPreviewNativeNavigationAvailable() &&
        !previewActionPending(),
    )
  })

  const scheduleNativePreviewSync = () => {
    syncNativePreviewOnFrame.schedule()
  }

  const disconnectNativePreviewElement = () => {
    nativeSurfaceResizeObserver?.disconnect()
    nativeSurfaceResizeObserver = null
    nativeSurfaceScrollElement?.removeEventListener("scroll", scheduleNativePreviewSync)
    nativeSurfaceScrollElement = null
    if (typeof window !== "undefined") window.removeEventListener("resize", scheduleNativePreviewSync)
    nativeSurfaceElement = null
    lastNativePreviewSyncKey = ""
  }

  const bindNativePreviewElement = (element: HTMLElement) => {
    if (nativeSurfaceElement === element) {
      scheduleNativePreviewSync()
      return
    }
    nativeSurfaceResizeObserver?.disconnect()
    nativeSurfaceScrollElement?.removeEventListener("scroll", scheduleNativePreviewSync)
    if (typeof window !== "undefined") window.removeEventListener("resize", scheduleNativePreviewSync)
    const scrollElement = props.scrollElement()
    if (!scrollElement) {
      throw new Error("Browser preview native surface must mount inside the center workbench scroll body.")
    }
    nativeSurfaceElement = element
    nativeSurfaceScrollElement = scrollElement
    nativeSurfaceScrollElement.addEventListener("scroll", scheduleNativePreviewSync, { passive: true })
    if (typeof window !== "undefined") window.addEventListener("resize", scheduleNativePreviewSync)
    if (typeof ResizeObserver !== "undefined") {
      nativeSurfaceResizeObserver = new ResizeObserver(scheduleNativePreviewSync)
      nativeSurfaceResizeObserver.observe(element)
    } else {
      nativeSurfaceResizeObserver = null
    }
    lastNativePreviewSyncKey = ""
    scheduleNativePreviewSync()
  }

  const combinedNativeFailure = (operationError: unknown, releaseError: unknown): AggregateError =>
    new AggregateError([operationError, releaseError], "Browser preview native operation and surface release failed")

  async function releaseNativeLease(
    lease: BrowserPreviewNativeLease,
    operationFailure?: { error: unknown },
  ): Promise<void> {
    return runNativeLeaseTransition(async () => {
      if (!browserPreviewNativeSurfaceAvailable()) {
        setNativePreviewMounted(false)
        return
      }
      const result = runNativeLeaseCommand(
        lease,
        "release",
        () => closeBrowserPreviewNativeSurface(browserPreviewNativeOwner(lease)),
        {},
        false,
      )
      try {
        await result
        setNativePreviewMounted(false)
        setNativePreviewCleanupError("")
        setNativeLeaseTransitionFailure(undefined)
      } catch (releaseError) {
        const exposedError =
          operationFailure !== undefined ? combinedNativeFailure(operationFailure.error, releaseError) : releaseError
        setNativeLeaseTransitionFailure({ error: exposedError })
        setNativePreviewCleanupError(browserPreviewErrorMessage(exposedError))
        throw exposedError
      }
    })
  }

  function requestNativePreviewClose(lease: BrowserPreviewNativeLease): void {
    const detached = detachNativeLease(lease)
    if (!detached) return
    void releaseNativeLease(detached).catch((error) => {
      setNativePreviewCleanupError(browserPreviewErrorMessage(error))
    })
  }

  function exposeNativeOperationFailure(
    lease: BrowserPreviewNativeLease,
    owner: BrowserPreviewNativeRequestOwner,
    error: unknown,
    surfaceAlreadyHidden = false,
  ): void {
    if (error instanceof DetachedBrowserPreviewNativeLeaseError || !requestOwnerIsCurrent(lease, owner)) return
    if (!detachNativeLease(lease)) return
    if (surfaceAlreadyHidden) {
      setNativePreviewMounted(false)
      setNativePreviewCleanupError("")
      setNativeLeaseTransitionFailure(undefined)
      setNativePreviewError(browserPreviewErrorMessage(error))
      return
    }
    const release = lease.commandTail.then(async () => {
      try {
        await releaseNativeLease(lease, { error })
        setNativePreviewError(browserPreviewErrorMessage(error))
      } catch {
        // The combined operation/release failure remains visible above the native
        // child bounds. Do not select the HTML error stage while the OS surface
        // may still be visible.
      }
    })
    observeSettledNativeLeaseCommand(release)
  }

  async function exposeNativeSyncFailure(
    lease: BrowserPreviewNativeLease,
    owner: BrowserPreviewNativeRequestOwner,
    error: unknown,
  ): Promise<void> {
    if (!(error instanceof BrowserPreviewNativeSyncError)) {
      exposeNativeOperationFailure(lease, owner, error)
      return
    }
    if (!requestOwnerIsCurrent(lease, owner) || !detachNativeLease(lease)) return
    if (error.surfaceHidden) {
      setNativePreviewMounted(false)
      setNativePreviewCleanupError("")
      setNativeLeaseTransitionFailure(undefined)
      setNativePreviewError(error.message)
      return
    }
    setNativeLeaseTransitionFailure({ error })
    setNativePreviewCleanupError(error.message)
  }

  const disableNativeSelection = (lease: BrowserPreviewNativeLease | undefined): void => {
    if (!lease || !browserPreviewNativeSurfaceAvailable()) return
    const result = runNativeLeaseCommand(
      lease,
      "selection",
      () => setNativeSelectionEnabled(browserPreviewNativeOwner(lease), false),
      {
        failure: (error, owner) => exposeNativeOperationFailure(lease, owner, error),
      },
    )
    observeSettledNativeLeaseCommand(result)
  }

  const clearNodeSelection = (_reportNativeDisableError = false) => {
    const lease = currentNativeLease()
    setUnsent(undefined)
    setAnnotationTarget(undefined)
    disableNativeSelection(lease)
  }

  async function syncNativePreviewSurface(propagateFailure = false): Promise<void> {
    const scope = nativePreviewScope()
    const element = nativeSurfaceElement
    if (!scope || !element || nativeSurfaceOccluded) return
    const existingTransitionFailure = nativeLeaseTransitionFailure()
    if (existingTransitionFailure !== undefined) {
      if (propagateFailure) throw existingTransitionFailure.error
      return
    }
    // Node selection and the comment panel now live inside the native child
    // webview as an injected DOM overlay (see main.rs guest runtime), so the
    // live preview stays visible the whole time. The host no longer hides the
    // child webview while a selection is pending.
    if (!browserPreviewNativeSurfaceAvailable()) {
      setNativePreviewSyncing(false)
      setNativePreviewError({ key: "browser_preview.empty.native_unsupported" })
      return
    }
    const bounds = browserPreviewNativeElementBounds(element)
    if (!bounds) {
      lastNativePreviewSyncKey = ""
      return
    }
    setNativeSurfaceWidth(bounds.width)
    await awaitNativeTransitions()
    if (nativePanelDisposed || scope !== nativePreviewScope() || nativeSurfaceOccluded) return
    const transitionFailure = nativeLeaseTransitionFailure()
    if (transitionFailure !== undefined) {
      if (propagateFailure) throw transitionFailure.error
      return
    }
    let lease = currentNativeLease()
    const logicalTargetKey = browserPreviewLogicalTargetKey(scope)
    if (lease && lease.logicalTargetKey !== logicalTargetKey) {
      const detached = detachNativeLease(lease)
      try {
        if (detached) await releaseNativeLease(detached)
      } catch (error) {
        if (propagateFailure) throw error
        return
      }
      lease = undefined
    }
    if (nativePanelDisposed || scope !== nativePreviewScope() || nativeSurfaceOccluded) return
    if (!lease) lease = createNativeLease(scope)
    const syncKey = `${lease.key}:${browserPreviewNativeBoundsKey(bounds)}`
    if (lastNativePreviewSyncKey === syncKey) return
    const sequence = ++nativePreviewSyncSequence
    setNativePreviewSyncing(true)
    setNativePreviewError("")
    const result = runNativeLeaseCommand(
      lease,
      "sync",
      () =>
        syncBrowserPreviewNativeSurface({
          surfaceID: lease.scope.tabID,
          scopeKey: lease.key,
          mountGeneration,
          mountUrl: scope.mountUrl,
          bounds,
        }),
      {
        success: () => {
          if (sequence !== nativePreviewSyncSequence) return
          lastNativePreviewSyncKey = syncKey
          setNativePreviewMounted(true)
          pushNativePreviewZoom()
        },
        failure: (error, owner) => exposeNativeSyncFailure(lease, owner, error),
      },
    )
    try {
      await result
    } catch (error) {
      if (propagateFailure) throw error
    } finally {
      if (sequence === nativePreviewSyncSequence) setNativePreviewSyncing(false)
    }
  }

  // Push the current effective ZoomFactor (viewport-fit × manual) to the native
  // child webview. No-op unless a live native preview is mounted and idle.
  function pushNativePreviewZoom(): void {
    const lease = currentNativeLease()
    if (!lease || !browserPreviewNativeSurfaceAvailable()) return
    const result = runNativeLeaseCommand(
      lease,
      "zoom",
      () => setBrowserPreviewNativeZoom(browserPreviewNativeOwner(lease), effectiveZoom()),
      {
        failure: (error, owner) => exposeNativeOperationFailure(lease, owner, error),
      },
    )
    observeSettledNativeLeaseCommand(result)
  }

  function pushNativePreviewInteractionContext(): void {
    const lease = currentNativeLease()
    if (!lease || nodeSelectionEnabled() || !browserPreviewNativeSurfaceAvailable()) return
    const presentation = nativeSelectionPresentation()
    const result = runNativeLeaseCommand(
      lease,
      "selection",
      () => setNativeSelectionEnabled(browserPreviewNativeOwner(lease), false, presentation),
      {
        failure: (error, owner) => exposeNativeOperationFailure(lease, owner, error),
      },
    )
    observeSettledNativeLeaseCommand(result)
  }

  function adjustZoom(delta: number): void {
    setZoomFactor((value) => clampBrowserPreviewZoom(value + delta))
  }

  function resetZoom(): void {
    setZoomFactor(1)
  }

  function runNativePreviewNavigation(
    operation: (lease: BrowserPreviewNativeLease) => Promise<void>,
  ): Promise<void> | undefined {
    if (!nativePreviewNavigationReady()) return undefined
    const syncKey = currentNativePreviewSyncKey()
    const lease = currentNativeLease()
    if (!syncKey || !lease) return undefined
    clearNodeSelection()
    setNativePreviewError("")
    const result = runNativeLeaseCommand(lease, "navigation", () => operation(lease), {
      failure: (error, owner) => {
        if (lastNativePreviewSyncKey !== syncKey || currentNativePreviewSyncKey() !== syncKey) return
        return exposeNativeOperationFailure(lease, owner, error)
      },
    })
    observeSettledNativeLeaseCommand(result)
    return result
  }

  function navigateNativePreview(action: BrowserPreviewNativeNavigationAction): void {
    runNativePreviewNavigation((lease) => navigateBrowserPreviewNativeSurface(browserPreviewNativeOwner(lease), action))
  }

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

  // Poll the live native webview for its actual final URL and document title
  // while mounted, so both the address bar and tab reflect the guest page.
  createEffect(() => {
    const lease = currentNativeLease()
    if (!lease || !nativePreviewMounted() || !browserPreviewNativeCurrentPageAvailable()) {
      return
    }
    let disposed = false
    const poll = () => {
      if (disposed || activeNativeLease !== lease) return
      if (lease.readingPage) {
        lease.pendingPageRead = poll
        return
      }
      lease.readingPage = true
      const result = runNativeLeaseCommand(
        lease,
        "current-page",
        () => getBrowserPreviewNativeCurrentPage(browserPreviewNativeOwner(lease)),
        {
          success: (page, owner) => {
            if (disposed || !page || !requestOwnerIsCurrent(lease, owner)) return
            if (page.annotationRequested && !nodeSelectionEnabled()) startNodeSelection()
            if (!page.interactionReady && !nodeSelectionEnabled()) pushNativePreviewInteractionContext()
            const current = nativeCurrentPage()
            if (current?.url !== page.url || current.title !== page.title) {
              setNativeCurrentPage(page)
            }
          },
          failure: (error, owner) => {
            if (disposed) return
            return exposeNativeOperationFailure(lease, owner, error)
          },
        },
      )
      observeSettledNativeLeaseCommand(result.finally(() => {
        lease.readingPage = false
        const pending = lease.pendingPageRead
        lease.pendingPageRead = undefined
        pending?.()
      }))
    }
    poll()
    const handle = window.setInterval(poll, 1000)
    onCleanup(() => {
      disposed = true
      if (lease.pendingPageRead === poll) lease.pendingPageRead = undefined
      window.clearInterval(handle)
    })
  })

  const addressNavigationSupported = createMemo(
    () => isLive() || (browserPreviewNativeSurfaceAvailable() && browserPreviewNativeUrlNavigationAvailable()) || webEmbedHostMode(),
  )
  const addressExternalOpenSupported = createMemo(
    () => getHostTransport().capabilities.nativeCommands["open-url"] || typeof window !== "undefined",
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

  async function openExternalUrl(url: string): Promise<boolean> {
    if (getHostTransport().capabilities.nativeCommands["open-url"]) {
      return await nativeOpen(url)
    }
    const opened = window.open(url, "_blank", "noopener,noreferrer")
    return Boolean(opened)
  }

  async function openAddressInDefaultBrowser(): Promise<void> {
    if (!addressExternalOpenAvailable()) return
    const raw = addressDraft().trim()
    if (!raw) return
    const url = readAddressInput(raw)
    if (!url) return
    setAddressFeedback(undefined)
    try {
      setAddressDirty(true)
      setAddressDraft(url)
      setAddressExternalOpening(true)
      if (!(await openExternalUrl(url))) setAddressFeedback({ key: "external_open_failed" })
    } catch (error) {
      setAddressFeedback({ key: "external_open_failed", diagnostic: browserPreviewErrorMessage(error) })
    } finally {
      setAddressExternalOpening(false)
    }
  }

  createEffect(() => {
    const request = manualNavigationRequest()
    const page = nativeCurrentPage()
    if (!request || request.id !== dispatchedManualNavigationRequestID || !page?.url) return
    setManualNavigationRequest(undefined)
  })

  // The native browser-preview child webview is an operating-system-level
  // window that z-orders above host HTML dialogs and Settings. Register it
  // with the shared owner-aware occlusion lifecycle so every overlapping
  // surface keeps it hidden until the final owner closes.
  let nativePanelDisposed = false
  const unregisterNativeSurfaceHooks = registerNativeSurfaceOcclusionHooks({
    hide: async () => {
      nativeSurfaceOccluded = true
      const lease = detachNativeLease()
      try {
        if (lease) await releaseNativeLease(lease)
        else await awaitNativeTransitions()
        const transitionFailure = nativeLeaseTransitionFailure()
        if (transitionFailure !== undefined) throw transitionFailure.error
      } catch (error) {
        nativeSurfaceOccluded = false
        throw error
      }
    },
    restore: async () => {
      nativeSurfaceOccluded = false
      if (nativePanelDisposed) return
      if (nativePreviewScope() && browserPreviewNativeSurfaceAvailable()) {
        await syncNativePreviewSurface(true)
      }
    },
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
    latestEvidenceAbort?.abort()
    captureImageAbort?.abort()
    nativePanelDisposed = true
    setBrowserMenuOpen(false)
    void closeCommandMenuSurface(browserMenuOwner)
    syncNativePreviewOnFrame.cancel()
    disconnectNativePreviewElement()
    const lease = detachNativeLease()
    const release = lease
      ? releaseNativeLease(lease)
      : awaitNativeTransitions().then(() => {
          const transitionFailure = nativeLeaseTransitionFailure()
          if (transitionFailure !== undefined) throw transitionFailure.error
        })
    if (browserPreviewNativeSurfaceAvailable() || lease) {
      void teardownBrowserPreview(mountedTabID, mountGeneration, release, unregisterNativeSurfaceHooks).then(receipt => {
        if (receipt.failures.length) reportDiagnostic({
          id: "browser-preview.teardown",
          title: t("browser_preview.teardown_failed"),
          details: [receipt.surfaceID, receipt.mountGeneration, ...receipt.failures.map(
            failure => failure.phase + " · " + formatErrorDetails(failure.cause),
          )].join("\n"),
        })
      })
    } else unregisterNativeSurfaceHooks()
    const current = captureImage()
    if (current?.status === "loaded") URL.revokeObjectURL(current.url)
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

  createEffect<string | undefined>((previous) => {
    const scope = nativePreviewScope()
    const key = scope ? browserPreviewLogicalTargetKey(scope) : undefined
    const lease = currentNativeLease()
    if (lease && lease.logicalTargetKey !== key) requestNativePreviewClose(lease)
    if (previous !== key) {
      nativePreviewSyncSequence += 1
      lastNativePreviewSyncKey = ""
      setNativePreviewError("")
      // A newly mounted browser tab starts at 100% manual zoom.
      setZoomFactor(1)
    }
    if (!scope) {
      setNativePreviewSyncing(false)
      return key
    }
    if (!browserPreviewNativeSurfaceAvailable()) {
      setNativePreviewSyncing(false)
      setNativePreviewError({ key: "browser_preview.empty.native_unsupported" })
      return key
    }
    if (!nativeSurfaceOccluded) scheduleNativePreviewSync()
    return key
  })

  // Reactively push zoom to the native surface whenever the effective factor
  // changes (manual zoom or viewport-fit base). Skipped until a live preview is
  // mounted; the initial value is also pushed right after each sync completes.
  createEffect(() => {
    const factor = effectiveZoom()
    const lease = currentNativeLease()
    if (!lease || !browserPreviewNativeSurfaceAvailable()) return
    // Wait for the child webview to actually mount; pushing zoom earlier makes
    // Rust reject with "browser preview webview is not mounted".
    if (!nativePreviewMounted()) return
    const result = runNativeLeaseCommand(
      lease,
      "zoom",
      () => setBrowserPreviewNativeZoom(browserPreviewNativeOwner(lease), factor),
      {
        failure: (error, owner) => exposeNativeOperationFailure(lease, owner, error),
      },
    )
    observeSettledNativeLeaseCommand(result)
  })

  createEffect(() => {
    const scope = nativePreviewScope()
    if (!scope && nodeSelectionEnabled()) clearNodeSelection()
  })

  // Browser-style zoom hotkeys: Ctrl/Cmd + "+"/"-"/"0" and Ctrl/Cmd + wheel.
  // The browser chrome owns these shortcuts only when the event originated
  // inside this panel. An active Right Dock tab is not focus ownership: treating
  // it as such also lets the global Overlay zoom handler consume the same key.
  // Wheel is best-effort because the operating-system child webview can absorb
  // pointer events over its own region.
  createEffect(() => {
    if (typeof window === "undefined") return
    if (!panelActive() || !nativePreviewZoomActive()) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!panelElement?.contains(event.target as Node | null)) return
      if (!event.ctrlKey && !event.metaKey) return
      if (event.key === "+" || event.key === "=") {
        event.preventDefault()
        adjustZoom(BROWSER_PREVIEW_ZOOM_STEP)
      } else if (event.key === "-" || event.key === "_") {
        event.preventDefault()
        adjustZoom(-BROWSER_PREVIEW_ZOOM_STEP)
      } else if (event.key === "0") {
        event.preventDefault()
        resetZoom()
      }
    }
    const onWheel = (event: WheelEvent) => {
      if (!panelElement?.contains(event.target as Node | null)) return
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      adjustZoom(event.deltaY < 0 ? BROWSER_PREVIEW_ZOOM_STEP : -BROWSER_PREVIEW_ZOOM_STEP)
    }
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("wheel", onWheel, { passive: false })
    onCleanup(() => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("wheel", onWheel)
    })
  })

  // Native child-webview element picker (matches open-mirror-app): when the
  // live native preview is active and selection mode is on, arm the in-guest
  // picker + comment panel and poll the host for the result. Both the highlight
  // box and the comment panel are injected DOM overlays INSIDE the native
  // webview, so the live preview stays fully visible and the host never hides
  // or renders its own popover. A node click opens that guest panel while the
  // host keeps polling; only comment submission or cancellation completes it.
  createEffect(() => {
    appliedTheme()
    if (!nativePreviewMounted() || nodeSelectionEnabled()) return
    pushNativePreviewInteractionContext()
  })

  createEffect(() => {
    const lease = currentNativeLease()
    const enabled = nodeSelectionEnabled()
    if (!lease || !enabled) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = () => {
      const result = runNativeLeaseCommand(
        lease,
        "selection",
        () => takeNativeSelection(browserPreviewNativeOwner(lease)),
        {
          success: (selectionResult, owner) => {
            if (cancelled || !requestOwnerIsCurrent(lease, owner)) return
            if (selectionResult.kind === "comment") {
              applyGuestNodeComment(selectionResult.selection, selectionResult.comment)
              return
            }
            if (selectionResult.kind === "canceled") {
              clearNodeSelection()
              return
            }
            timer = setTimeout(poll, 80)
          },
          failure: (error, owner) => {
            if (cancelled) return
            return exposeNativeOperationFailure(lease, owner, error)
          },
        },
      )
      observeSettledNativeLeaseCommand(result)
    }
    const presentation = nativeSelectionPresentation()
    const enableResult = runNativeLeaseCommand(
      lease,
      "selection",
      () => setNativeSelectionEnabled(browserPreviewNativeOwner(lease), true, presentation),
      {
        success: () => {
          if (!cancelled) poll()
        },
        failure: (error, owner) => exposeNativeOperationFailure(lease, owner, error),
      },
    )
    observeSettledNativeLeaseCommand(enableResult)
    onCleanup(() => {
      cancelled = true
      if (timer) clearTimeout(timer)
      disableNativeSelection(lease)
    })
  })

  return {
    browser: {
      nativePreviewError, nativePreviewCleanupError, nativePreviewSyncing, nodeSelectionEnabled, panelActive,
      browserEngine, isLive, currentTarget, targetLoading, canRetryTarget, retryTarget, targetUrl, addressDraft,
      setAddressDraft, addressDirty, setAddressDirty, addressSubmitting, addressExternalOpening, setAddressFeedback,
      addressFeedback, browserMenuOpen, browserMenuError, setBrowserMenuError, targetMode, extension, extensionReady,
      isRealBrowser, realTabs, live, bookmarks, bookmarked, updateBookmarks, viewportPreset, viewportRotated,
      resolvedSize, shownViewport, commitDimension, rotateViewport, switchEngine, chooseTarget, attachAgent,
      connectRealBrowser, webZoomFactor, activePorts, quickUrlEntries, selectViewportPreset, adjustWebZoom,
      resetWebZoom,
    },
    preview: {
      webZoomPercentLabel, webEmbedHostMode, activeWebPreviewUrl, refetchWebProbe, acceptedWebProbe, webCardUrlCopy,
      currentLatestEvidenceError, nativePreviewScope, evidenceForDisplay, stageKind, currentCaptureImage,
      currentCaptureImageError,
    },
    navigation: {
      unsent, setUnsent, applyGuestNodeComment, nativePreviewNavigationReady, bindNativePreviewElement,
      clearNodeSelection, canNavigateBack, canNavigateForward, navigatePreview, pageTitle, displayedAddress,
      chromeUrlCopy, addressNavigationSupported, addressActionBusy, addressInputAvailable,
      addressNavigationAvailable, addressExternalOpenAvailable, readAddressInput, requestAddressNavigation,
      openExternalUrl, openAddressInDefaultBrowser, openBrowserMenu,
    },
    refs: {
      get panelElement() { return panelElement },
      set panelElement(value: typeof panelElement) { panelElement = value },
      get addressInput() { return addressInput },
      set addressInput(value: typeof addressInput) { addressInput = value },
      get retryFocus() { return retryFocus },
      get stageElement() { return stageElement },
      set stageElement(value: typeof stageElement) { stageElement = value },
    }
  }
}

export type BrowserPreviewPanelController = ReturnType<typeof createBrowserPreviewPanelController>
