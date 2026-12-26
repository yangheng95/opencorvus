import { reportError as reportDiagnostic, formatErrorDetails } from "../services/diagnostics"
import { feedbackText, formatPercent, t, type LocalizedFeedback } from "../utils/i18n"
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { type BrowserPreviewViewportID } from "../services/browser-preview"
import {
  browserPreviewNativeCurrentPageAvailable, browserPreviewNativeNavigationAvailable, browserPreviewNativeUrlNavigationAvailable,
  browserPreviewNativeSurfaceAvailable, BrowserPreviewNativeSyncError, closeBrowserPreviewNativeSurface,
  teardownBrowserPreview, getBrowserPreviewNativeCurrentPage, navigateBrowserPreviewNativeSurface,
  setBrowserPreviewNativeZoom, setNativeSelectionEnabled, syncBrowserPreviewNativeSurface,
  takeNativeSelection,
} from "../services/browser-preview-native"
import type {
  BrowserPreviewNativeNavigationAction, BrowserPreviewNativePage, BrowserPreviewNativeSelection,
  BrowserPreviewNativeSelectionLabels, BrowserPreviewNativeSelectionPalette,
  BrowserPreviewNativeSelectionPresentation,
} from "../services/host-transport"
import { registerNativeSurfaceOcclusionHooks } from "../services/native-surface-occlusion"
import { observeAppliedTheme, zoomIntent } from "../services/theme"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { documentChatTarget, sendContextToChat } from "../services/right-dock-chat-bridge"
import { currentBrowserHistoryUrl } from "../utils/browser-history"
import { randomUUID } from "../utils/random-id"
import {
  type BrowserPreviewNativeLease, clampBrowserPreviewZoom, type BrowserPreviewNativeScope,
  type BrowserPreviewNativeRequestOwner, DetachedBrowserPreviewNativeLeaseError, BROWSER_PREVIEW_ZOOM_STEP,
  type BrowserPreviewPanelProps,
} from "./BrowserPreviewPanel.contract"
import {
  browserPreviewErrorMessage, browserPreviewLogicalTargetKey, browserPreviewNativeElementBounds,
  browserPreviewNativeBoundsKey, browserPreviewNativeOwner,
} from "./BrowserPreviewPanel.format"
import { createNativeCommands, type createNativeTransitions } from "./BrowserPreviewPanel.commands"
import type { createBrowserEvidence } from "./BrowserPreviewPanel.evidence"

export function createBrowserNativeLease(
  props: BrowserPreviewPanelProps,
  { runNativeLeaseTransition, awaitNativeTransitions }: ReturnType<typeof createNativeTransitions>,
  evidence: ReturnType<typeof createBrowserEvidence>,
  { viewportID, browserTabRequested, manualNavigationRequest, settleNavigation, setBrowserMenuError }: {
    viewportID: () => BrowserPreviewViewportID
    browserTabRequested: () => boolean
    settleNavigation: (id: number) => void
    manualNavigationRequest: () => { id: number; url: string } | undefined
    setBrowserMenuError: (error: LocalizedFeedback) => void
  },
) {
  const { currentTarget, isLive, panelActive, taskMount, targetUrl, previewActionPending } = evidence

  const mountGeneration = randomUUID()
  const mountedTabID = props.tabID
  let panelElement: HTMLElement | undefined
  const [appliedTheme, setAppliedTheme] = createSignal(document.documentElement.dataset.theme || "light")
  onCleanup(observeAppliedTheme(setAppliedTheme))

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
  const zoomPercentLabel = createMemo(() => formatPercent(zoomFactor() * 100, 0))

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
    const request = untrack(manualNavigationRequest)
    if (request && detached.scope.mountKey === "operator-browser-tab") settleNavigation(request.id)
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

  const surfaceReady = createMemo(() => {
    nativePreviewSyncing()
    const syncKey = currentNativePreviewSyncKey()
    return Boolean(
      syncKey &&
        lastNativePreviewSyncKey === syncKey &&
        !previewActionPending(),
    )
  })

  const nativePreviewNavigationReady = () => surfaceReady() && browserPreviewNativeNavigationAvailable()
  const nativeUrlNavigationReady = () => surfaceReady() && browserPreviewNativeUrlNavigationAvailable()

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
      // Release publishes combined failures above the native child bounds.
      // Only switch to the error stage once the child has actually closed.
      await releaseNativeLease(lease, { error })
      setNativePreviewError(browserPreviewErrorMessage(error))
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
      if (scope.manualRequestID !== undefined) settleNavigation(scope.manualRequestID)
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
    await awaitNativeTransitions()
    if (nativePanelDisposed || scope !== nativePreviewScope() || nativeSurfaceOccluded) return
    const transitionFailure = nativeLeaseTransitionFailure()
    if (transitionFailure !== undefined) {
      if (scope.manualRequestID !== undefined) settleNavigation(scope.manualRequestID)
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
        if (scope.manualRequestID !== undefined) settleNavigation(scope.manualRequestID)
        if (propagateFailure) throw error
        return
      }
      lease = undefined
    }
    if (nativePanelDisposed || scope !== nativePreviewScope() || nativeSurfaceOccluded) return
    const currentBounds = () => nativeSurfaceElement?.isConnected && !nativeSurfaceOccluded && scope === nativePreviewScope()
      ? browserPreviewNativeElementBounds(nativeSurfaceElement) : undefined
    const bounds = currentBounds()
    if (!bounds) {
      lastNativePreviewSyncKey = ""
      return
    }
    if (!lease) lease = createNativeLease(scope)
    let syncKey = `${lease.key}:${browserPreviewNativeBoundsKey(bounds)}`
    if (lastNativePreviewSyncKey === syncKey) return
    const sequence = ++nativePreviewSyncSequence
    setNativePreviewSyncing(true)
    setNativePreviewError("")
    const result = runNativeLeaseCommand(
      lease,
      "sync",
      async () => {
        const latest = currentBounds()
        if (!latest) return false
        syncKey = `${lease.key}:${browserPreviewNativeBoundsKey(latest)}`
        setNativeSurfaceWidth(latest.width)
        await syncBrowserPreviewNativeSurface({
          surfaceID: lease.scope.tabID,
          scopeKey: lease.key,
          mountGeneration,
          mountUrl: scope.mountUrl,
          bounds: latest,
        })
        return true
      },
      {
        success: (synced) => {
          if (!synced) return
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
    if (!surfaceReady()) return undefined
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
    if (!nativePreviewNavigationReady()) return
    runNativePreviewNavigation((lease) => navigateBrowserPreviewNativeSurface(browserPreviewNativeOwner(lease), action))
  }

  // The native browser-preview child webview is an operating-system-level
  // window that z-orders above host HTML dialogs and Settings. Register it
  // with the shared owner-aware occlusion lifecycle so every overlapping
  // surface keeps it hidden until the final owner closes.
  let nativePanelDisposed = false
  const unregisterNativeSurfaceHooks = registerNativeSurfaceOcclusionHooks({
    hide: async () => {
      nativeSurfaceOccluded = true
      const request = untrack(manualNavigationRequest)
      if (request) settleNavigation(request.id)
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

  onCleanup(() => {
    nativePanelDisposed = true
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
  })

  // Install the scope observer after the navigation owner has registered its mount resets.
  function observeNativeSurface() {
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
      const panel = panelElement
      const onKeyDown = (event: KeyboardEvent) => {
        if (!panelElement?.contains(event.target as Node | null)) return
        const intent = zoomIntent(event)
        if (!intent) return
        event.preventDefault()
        if (intent === "reset") resetZoom()
        else adjustZoom(intent === "in" ? BROWSER_PREVIEW_ZOOM_STEP : -BROWSER_PREVIEW_ZOOM_STEP)
      }
      const onWheel = (event: WheelEvent) => {
        if (!panelElement?.contains(event.target as Node | null)) return
        if (event.defaultPrevented || event.altKey || (!event.ctrlKey && !event.metaKey)) return
        event.preventDefault()
        adjustZoom(event.deltaY < 0 ? BROWSER_PREVIEW_ZOOM_STEP : -BROWSER_PREVIEW_ZOOM_STEP)
      }
      panel?.addEventListener("keydown", onKeyDown)
      window.addEventListener("wheel", onWheel, { passive: false })
      onCleanup(() => {
        panel?.removeEventListener("keydown", onKeyDown)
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
  }

  const refs = {
    get panelElement() { return panelElement },
    set panelElement(value: typeof panelElement) { panelElement = value },
  }

  return {
    setNativeCurrentPage, nativePreviewError, nativePreviewScope, viewports, nativePreviewNavigationReady, nativeUrlNavigationReady,
    navigateNativePreview, currentNativeLease, runNativePreviewNavigation, nativeCurrentPage,
    nativePreviewZoomActive, zoomFactor, zoomPercentLabel, nodeSelectionEnabled, adjustZoom, resetZoom,
    clearNodeSelection, startNodeSelection, setNativePreviewError, nativePreviewCleanupError,
    nativePreviewSyncing, unsent, setUnsent, applyGuestNodeComment, bindNativePreviewElement, refs,
    observeNativeSurface,
  }
}
