import { t } from "../utils/i18n"
import { batch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import {
  browserTabReopenRevision,
  shouldReprobeBrowserTabOnReopen,
  type WebEmbedProbeResult,
} from "../services/browser-preview"
import {
  browserPreviewNativeSurfaceAvailable, browserPreviewNativeUrlNavigationAvailable, navigateBrowserPreviewNativeUrl,
  normalizeBrowserPreviewNativeUrl,
} from "../services/browser-preview-native"
import type { BrowserPreviewNativeNavigationAction } from "../services/host-transport"
import { getHostTransport } from "../services/host-transport-runtime"
import { detectedPortsForDirectory } from "../services/detected-ports"
import { captureApiAuthority } from "../services/api"
import { nativeOpen } from "../utils/native"
import {
  addBrowserBookmark, isBrowserUrlBookmarked, readBrowserBookmarks, removeBrowserBookmark, subscribeBrowserBookmarks,
} from "../utils/browser-bookmarks"
import { resolveLiveDockStage, shouldDeferInitialBrowserNavigation } from "../utils/browser-dock"
import {
  clampWebEmbedZoom, isSameOriginBrowserEmbedTarget, mergeBrowserQuickUrls, readRecentBrowserUrls, resolveEmbeddedNavigation,
  recordRecentBrowserUrl,
} from "../utils/browser-viewport"
import {
  canGoBack, canGoForward, currentBrowserHistoryUrl, pushBrowserHistory, stepBrowserHistory,
} from "../utils/browser-history"
import { createClipboardCopy } from "./ui/clipboard-copy"
import {
  type BrowserPreviewLatestEvidenceResult, type BrowserPreviewRenderedEvidence, type BrowserPreviewNativeScope,
  browserPreviewTabTitle, type BrowserPreviewPanelProps,
} from "./BrowserPreviewPanel.contract"
import { browserPreviewErrorMessage, browserPreviewNativeOwner } from "./BrowserPreviewPanel.format"
import type { createBrowserEvidence } from "./BrowserPreviewPanel.evidence"
import type { createBrowserNativeLease } from "./BrowserPreviewPanel.native-lease"
import { createDockState, createBrowserNavigationState } from "./BrowserPreviewPanel.dock"
import { createBrowserControls } from "./BrowserPreviewPanel.controls"

export { createBrowserNavigationState } from "./BrowserPreviewPanel.dock"

export function createBrowserCore(
  props: BrowserPreviewPanelProps,
  intent: ReturnType<typeof createBrowserNavigationState>,
  evidence: ReturnType<typeof createBrowserEvidence>,
  native: ReturnType<typeof createBrowserNativeLease>,
  evidenceForDisplay: () => BrowserPreviewRenderedEvidence | undefined,
) {
  const dock = createDockState(props, intent, evidence, native)
  const {
    setBrowserMenuError, setWebHistory, setWebPreviewNonce, setBrowserTabRequested, browserTabRequested,
    settleNavigation, addressSubmitting, beginNavigation, dispatchNavigation, setViewportID, viewportID, webHistory,
    manualNavigationRequest, modeMenuOpen, isLive, panelActive, acceptedWebProbe,
    activeWebPreviewUrl, taskMount, webEmbedHostMode, canRetryTarget, targetLoading, currentLatestEvidenceLoading,
    currentLatestEvidenceError, currentTarget, webPreviewUrl, targetUrl, setNativeCurrentPage, nativePreviewError,
    nativePreviewScope, viewports, nativePreviewNavigationReady, navigateNativePreview, currentNativeLease,
    runNativePreviewNavigation, nativeCurrentPage, clearNodeSelection, setNativePreviewError, viewportScopeKey,
    setViewportScopeKey, addressDraft, setAddressDraft, addressDirty, setAddressDirty, addressExternalOpening,
    setAddressExternalOpening, addressFeedback, setAddressFeedback,
    realSetupMethod, viewportBarOpen, setViewportBarOpen, setLastLiveUrl,
    targetBucket, dockMode, extension, nativeBrowserName, live, targetMode, extensionReady, isRealBrowser, realTabs,
    liveEnabled,
  } = dock

  const [bookmarks, setBookmarks] = createSignal(readBrowserBookmarks())
  onCleanup(subscribeBrowserBookmarks(setBookmarks))
  const [embedFrameDiverged, setEmbedFrameDiverged] = createSignal(false)
  let embedFrameLoadCount = 0
  let embedFrameLoadScope = ""
  const bookmarked = () => isBrowserUrlBookmarked(displayedAddress(), bookmarks())
  createEffect(() => {
    const scope = webEmbedHostMode() ? `${acceptedWebProbe()?.finalUrl ?? ""}#${intent.webPreviewNonce()}` : ""
    if (scope !== embedFrameLoadScope) {
      embedFrameLoadScope = scope
      embedFrameLoadCount = 0
      setEmbedFrameDiverged(false)
    }
  })
  function handleWebEmbedIframeLoad(iframe: HTMLIFrameElement): void {
    if (!webEmbedHostMode()) return
    const expectedUrl = acceptedWebProbe()?.finalUrl ?? activeWebPreviewUrl()
    let readableHref: string | null = null
    try {
      const candidate = iframe.contentWindow?.location?.href
      if (typeof candidate === "string" && candidate && candidate !== "about:blank") {
        readableHref = candidate
      }
    } catch {
      readableHref = null
    }
    const next = resolveEmbeddedNavigation({
      previousLoadCount: embedFrameLoadCount,
      expectedUrl,
      readableHref,
    }, addressDirty())
    embedFrameLoadCount = next.loadCount
    setEmbedFrameDiverged(next.diverged)
    const url = next.syncedUrl
    if (!url) return
    setWebHistory((current) => pushBrowserHistory(current, url))
    if (next.address === "sync") {
      setAddressDraft(url)
      setAddressFeedback(undefined)
    }
  }
  createEffect(() => {
    if (panelActive()) setBookmarks(readBrowserBookmarks())
  })
  function updateBookmarks(url: string, remove = false) {
    try {
      setBookmarks(remove ? removeBrowserBookmark(url) : addBrowserBookmark(url, pageTitle()))
    } catch (cause) {
      setBrowserMenuError({ key: "browser_preview.bookmark.failed", vars: { error: browserPreviewErrorMessage(cause) } })
    }
  }
  const [webZoomFactor, setWebZoomFactor] = createSignal(1)
  const { requestedViewport, resolvedSize, ...controls } = createBrowserControls(
    dock,
    {
      displayedAddress: () => displayedAddress(),
      requestAddressNavigation,
      readAddressInput,
      focus: () => {
        if (evidence.refs.addressInput?.isConnected) evidence.refs.addressInput.focus()
      },
    },
    webZoomFactor,
  )
  const [recentUrls, setRecentUrls] = createSignal<string[]>(readRecentBrowserUrls())
  const activePorts = createMemo(() => detectedPortsForDirectory(props.directory()))
  const quickUrlEntries = createMemo(() => {
    const selfOrigin = typeof window !== "undefined" ? window.location.origin : undefined
    const livePorts = activePorts().filter(entry => !isSameOriginBrowserEmbedTarget(entry.url, selfOrigin))
    const urls = new Set(livePorts.map(entry => entry.url))
    const saved = mergeBrowserQuickUrls(recentUrls(), selfOrigin)
    return [
      ...livePorts.map(entry => ({ url: entry.url, recent: false, live: true })),
      ...saved.filter(entry => !urls.has(entry.url)).map(entry => ({ ...entry, live: false })),
    ]
  })
  const adjustWebZoom = (delta: number) => {
    setWebZoomFactor((value) => clampWebEmbedZoom(value + delta))
  }
  const resetWebZoom = () => {
    setWebZoomFactor(1)
  }
  const webZoomPercentLabel = createMemo(() => `${Math.round(webZoomFactor() * 100)}%`)
  const [deferredInitialUrl, setDeferredInitialUrl] = createSignal("")
  let initializedUrlApplied = false
  createEffect(() => {
    const initial = props.initialUrl?.trim()
    if (!initial || initializedUrlApplied) return
    if (shouldDeferInitialBrowserNavigation({ isLive: isLive(), active: panelActive() })) {
      setDeferredInitialUrl(initial)
      return
    }
    initializedUrlApplied = true
    setDeferredInitialUrl("")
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
    | { kind: "empty" }
  const stageView = createMemo<BrowserPreviewStageView>(() => {
    if (isLive() && !evidence.evidencePicker.selected()) {
      return {
        kind: resolveLiveDockStage({
          hasState: Boolean(live.state()),
          opening: live.opening() || Boolean(live.connectedSessionID() && !live.state() && !live.error()),
          hasError: Boolean(live.error()),
          bucket: targetBucket(),
        }),
      }
    }
    if (!evidence.evidencePicker.selected() && canRetryTarget()) return { kind: "target-failed" }
    if (targetLoading()) return { kind: "target-loading" }
    if (currentLatestEvidenceLoading()) return { kind: "evidence-loading" }
    const evidenceError = currentLatestEvidenceError()
    if (evidenceError) return { kind: "evidence-load-failed", error: evidenceError }
    const displayedEvidence = evidenceForDisplay()
    if (evidence.evidencePicker.selected() && displayedEvidence) return { kind: "evidence", evidence: displayedEvidence }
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
    if (displayedEvidence) return { kind: "evidence", evidence: displayedEvidence }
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

  let lastReopenRevision = browserTabReopenRevision(props.tabID)
  createEffect(() => {
    const rev = browserTabReopenRevision(props.tabID)
    if (rev === lastReopenRevision) return
    lastReopenRevision = rev
    const shouldReprobe = untrack(() =>
      shouldReprobeBrowserTabOnReopen({
        webEmbedHostMode: webEmbedHostMode(),
        isLive: isLive(),
        probe: acceptedWebProbe(),
      }),
    )
    if (!shouldReprobe) return
    embedFrameLoadCount = 0
    setEmbedFrameDiverged(false)
    setWebPreviewNonce((value) => value + 1)
  })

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
      embedFrameLoadCount = 0
      setEmbedFrameDiverged(false)
      setWebPreviewNonce((value) => value + 1)
      return
    }
    if (action === "back" || action === "forward") {
      const stepped = stepBrowserHistory(webHistory(), action === "back" ? -1 : 1)
      if (!stepped.url) return
      const previousUrl = activeWebPreviewUrl()
      embedFrameLoadCount = 0
      batch(() => {
        setEmbedFrameDiverged(false)
        setWebHistory(stepped.state)
        setAddressFeedback(undefined)
        setAddressDraft(stepped.url!)
        setAddressDirty(false)
        if (stepped.url === previousUrl) setWebPreviewNonce((value) => value + 1)
      })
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
        if (dock.disposed || manualNavigationRequest()?.id !== request.id) return
        setAddressDraft(request.url)
        setAddressDirty(false)
        settleNavigation(request.id, true)
      })
      .catch((error) => {
        if (dock.disposed || manualNavigationRequest()?.id !== request.id) return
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
    const url = displayedAddress() || deferredInitialUrl()
    props.onCurrentUrlChange?.(url)
    if (addressDirty()) return
    if (addressDraft() !== url) setAddressDraft(url)
  })

  createEffect(() => {
    if (isLive()) {
      const title = pageTitle() || browserPreviewTabTitle(undefined, displayedAddress() || deferredInitialUrl())
      props.onPageTitleChange?.(live.ready() && !live.frame() ? `${t("browser_preview.live.connected")} · ${title}` : title)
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
  createEffect(() => {
    if (addressNavigationReady() && addressFeedback()?.key === "not_connected") {
      setAddressFeedback(undefined)
    }
  })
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
    if (addressNavigationAvailable()) {
      requestAddressNavigation(raw)
      return
    }
    setAddressFeedback({ key: "not_connected" })
  }

  function requestAddressNavigation(input: string): void {
    const url = readAddressInput(input)
    if (!url) return
    setDeferredInitialUrl("")
    evidence.evidencePicker.selectEvidence()
    // Protect the submitted address before switching away from an empty
    // page. The live receipt will replace it with the final redirected URL.
    setAddressDirty(isLive())
    setAddressDraft(url)
    if (isLive() && webEmbedHostMode() && typeof window !== "undefined" &&
        isSameOriginBrowserEmbedTarget(url, window.location.origin)) {
      settleNavigation()
      setAddressFeedback({ key: "use_external" })
      return
    }
    setAddressFeedback(undefined)
    if (isLive() && !liveEnabled()) {
      settleNavigation()
      return
    }
    if (url !== "about:blank") setRecentUrls(recordRecentBrowserUrl(url))
    if (isLive()) {
      settleNavigation()
      setLastLiveUrl(url)
      const sequence = ++dock.liveNavigationSequence
      const native = (targetMode() === "extension" || targetMode() === "remote_debugging") && resolvedSize().widthPx === null
      void live.navigate(url, native ? undefined : requestedViewport()).then(() => {
        if (!dock.disposed && sequence === dock.liveNavigationSequence && isLive() && addressDraft() === url && !live.error()) {
          setAddressDirty(false)
        }
      })
      return
    }
    if (webEmbedHostMode()) {
      const previousUrl = activeWebPreviewUrl()
      embedFrameLoadCount = 0
      batch(() => {
        setEmbedFrameDiverged(false)
        setWebHistory((current) => pushBrowserHistory(current, url))
        if (url === previousUrl) setWebPreviewNonce((value) => value + 1)
      })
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
    dock.disposed = true
    dock.liveNavigationSequence += 1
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

  return {
    addressDraft, setAddressDraft, addressDirty, setAddressDirty, addressSubmitting, addressExternalOpening,
    setAddressFeedback, addressFeedback, targetMode, dockMode, modeMenuOpen, nativeBrowserName, extension,
    extensionReady, isRealBrowser, realTabs, realSetupMethod, viewportBarOpen, setViewportBarOpen,
    live, bookmarks, bookmarked, updateBookmarks, resolvedSize, ...controls, webZoomFactor, activePorts,
    quickUrlEntries, adjustWebZoom, resetWebZoom, webZoomPercentLabel, webCardUrlCopy,
    stageKind, canNavigateBack, canNavigateForward, navigatePreview, embedFrameDiverged, handleWebEmbedIframeLoad,
    pageTitle, displayedAddress,
    chromeUrlCopy, addressNavigationSupported, addressExternalOpenSupported, addressActionBusy,
    addressInputSupported, addressNavigationReady, addressInputAvailable,
    addressNavigationAvailable, addressExternalOpenAvailable, readAddressInput, requestAddressNavigation: submitAddress,
    openExternalUrl, openAddressInDefaultBrowser,
  }
}
