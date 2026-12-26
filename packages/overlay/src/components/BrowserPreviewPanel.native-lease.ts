import { createEffect, onCleanup } from "solid-js"
import {
  browserPreviewNativeCurrentPageAvailable, browserPreviewNativeSurfaceAvailable, getBrowserPreviewNativeCurrentPage,
  setBrowserPreviewNativeZoom, setNativeSelectionEnabled, takeNativeSelection,
} from "../services/browser-preview-native"
import { zoomIntent } from "../services/theme"
import { BROWSER_PREVIEW_ZOOM_STEP } from "./BrowserPreviewPanel.contract"
import { browserPreviewLogicalTargetKey, browserPreviewNativeOwner } from "./BrowserPreviewPanel.format"
import { createNativeSurfaceState } from "./BrowserPreviewPanel.native-state"

export function createBrowserNativeLease(...args: Parameters<typeof createNativeSurfaceState>) {
  const surface = createNativeSurfaceState(...args)
  const {
    panelActive, appliedTheme, setNativePreviewError, nativePreviewError, nativePreviewCleanupError,
    nativePreviewSyncing, geometry, nativePreviewMounted, nodeSelectionEnabled, startNodeSelection,
    zoomFactor, setZoomFactor, nativeCurrentPage, setNativeCurrentPage, currentNativeLease, viewports, effectiveZoom,
    zoomPercentLabel, nativePreviewScope, nativePreviewZoomActive, runNativeLeaseCommand,
    observeSettledNativeLeaseCommand, requestOwnerIsCurrent, unsent, setUnsent, applyGuestNodeComment,
    nativeSelectionPresentation, nativePreviewNavigationReady, nativeUrlNavigationReady, scheduleNativePreviewSync,
    bindNativePreviewElement, requestNativePreviewClose, exposeNativeOperationFailure, disableNativeSelection,
    clearNodeSelection, pushNativePreviewInteractionContext, adjustZoom, resetZoom, runNativePreviewNavigation,
    navigateNativePreview,
  } = surface

  // Register after the navigation owner has installed its mount resets.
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
        if (disposed || surface.activeNativeLease !== lease) return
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
              if (!nodeSelectionEnabled()) {
                // Enabling this lease acknowledges the guest request. A page
                // read alone (including a read with no chat target) cannot.
                if (page.annotationRequested) startNodeSelection()
                else if (!page.interactionReady) pushNativePreviewInteractionContext()
              }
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
        geometry.reset()
        setNativePreviewError("")
        // A newly mounted browser tab starts at 100% manual zoom.
        setZoomFactor(1)
      }
      if (!scope) {
        geometry.reset()
        return key
      }
      if (!browserPreviewNativeSurfaceAvailable()) {
        geometry.reset()
        setNativePreviewError({ key: "browser_preview.empty.native_unsupported" })
        return key
      }
      if (!surface.nativeSurfaceOccluded) scheduleNativePreviewSync()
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
      const panel = surface.panelElement
      const onKeyDown = (event: KeyboardEvent) => {
        if (!surface.panelElement?.contains(event.target as Node | null)) return
        const intent = zoomIntent(event)
        if (!intent) return
        event.preventDefault()
        if (intent === "reset") resetZoom()
        else adjustZoom(intent === "in" ? BROWSER_PREVIEW_ZOOM_STEP : -BROWSER_PREVIEW_ZOOM_STEP)
      }
      const onWheel = (event: WheelEvent) => {
        if (!surface.panelElement?.contains(event.target as Node | null)) return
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
          success: (_, owner) => {
            if (!cancelled && requestOwnerIsCurrent(lease, owner)) poll()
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
    get panelElement() { return surface.panelElement },
    set panelElement(value: typeof surface.panelElement) { surface.panelElement = value },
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
