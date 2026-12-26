import { type BrowserPreviewPanelProps } from "./BrowserPreviewPanel.contract"
import type { createNativeTransitions } from "./BrowserPreviewPanel.commands"
import { createBrowserEvidence } from "./BrowserPreviewPanel.evidence"
import { createBrowserNativeLease } from "./BrowserPreviewPanel.native-lease"
import { createBrowserNavigation } from "./BrowserPreviewPanel.navigation"
import { createBrowserNavigationState } from "./BrowserPreviewPanel.core"

export function createBrowserPreviewPanelController(
  props: BrowserPreviewPanelProps,
  transitions: ReturnType<typeof createNativeTransitions>,
) {
  const intent = createBrowserNavigationState(props)
  const evidence = createBrowserEvidence(props, intent)
  const native = createBrowserNativeLease(props, transitions, evidence, intent)
  const capture = evidence.createEvidenceCapture(native.nativePreviewScope, native.nodeSelectionEnabled)
  const navigation = createBrowserNavigation(props, intent, evidence, native, capture.evidenceForDisplay)
  native.observeNativeSurface()

  const { browserMenuOpen, modeMenuOpen, browserMenuError, setBrowserMenuError } = intent
  const {
    panelActive, browserEngine, isLive, currentTarget, targetLoading, canRetryTarget, retryTarget, targetUrl,
    webEmbedHostMode, activeWebPreviewUrl, refetchWebProbe, acceptedWebProbe, currentLatestEvidenceError,
  } = evidence
  const {
    nativePreviewError, nativePreviewCleanupError, nativePreviewSyncing, nodeSelectionEnabled,
    nativePreviewScope, unsent, setUnsent, applyGuestNodeComment, nativePreviewNavigationReady,
    bindNativePreviewElement, clearNodeSelection,
  } = native
  const { evidenceForDisplay, currentCaptureImage, currentCaptureImageError } = capture
  const {
    addressDraft, setAddressDraft, addressDirty, setAddressDirty, addressSubmitting, addressExternalOpening,
    setAddressFeedback, addressFeedback, targetMode, dockMode, nativeBrowserName, extension, extensionReady,
    isRealBrowser, realTabs, realSetupMethod, viewportBarOpen, setViewportBarOpen,
    live, bookmarks, bookmarked, updateBookmarks, viewportPreset, viewportRotated, resolvedSize,
    shownViewport, commitDimension, rotateViewport, switchEngine, selectDockMode, attachAgent,
    connectRealBrowser, connectNativeRemoteBrowser, cancelLiveConnection, retryLiveConnection,
    fallbackToIsolated, fallbackToExtensionSetup, dismissLiveError, webZoomFactor, activePorts,
    quickUrlEntries, selectViewportPreset, adjustWebZoom, resetWebZoom, webZoomPercentLabel, webCardUrlCopy,
    stageKind, canNavigateBack, canNavigateForward, navigatePreview, embedFrameDiverged, handleWebEmbedIframeLoad,
    pageTitle, displayedAddress,
    chromeUrlCopy, addressNavigationSupported, addressExternalOpenSupported, addressActionBusy,
    addressInputSupported, addressNavigationReady, addressInputAvailable,
    addressNavigationAvailable, addressExternalOpenAvailable, readAddressInput, requestAddressNavigation,
    openExternalUrl, openAddressInDefaultBrowser, openModeMenu, openBrowserMenu,
  } = navigation

  return {
    browser: {
      nativePreviewError, nativePreviewCleanupError, nativePreviewSyncing, nodeSelectionEnabled, panelActive,
      browserEngine, isLive, currentTarget, targetLoading, canRetryTarget, retryTarget, targetUrl, addressDraft,
      setAddressDraft, addressDirty, setAddressDirty, addressSubmitting, addressExternalOpening, setAddressFeedback,
      addressFeedback, browserMenuOpen, modeMenuOpen, browserMenuError, setBrowserMenuError, targetMode, dockMode,
      nativeBrowserName, extension, extensionReady, isRealBrowser, realTabs, realSetupMethod, viewportBarOpen,
      setViewportBarOpen, live, bookmarks, bookmarked, updateBookmarks, viewportPreset, viewportRotated,
      resolvedSize, shownViewport, commitDimension, rotateViewport, switchEngine, selectDockMode, attachAgent,
      connectRealBrowser, connectNativeRemoteBrowser, cancelLiveConnection, retryLiveConnection,
      fallbackToIsolated, fallbackToExtensionSetup, dismissLiveError, webZoomFactor, activePorts, quickUrlEntries,
      selectViewportPreset, adjustWebZoom, resetWebZoom,
    },
    preview: {
      webZoomPercentLabel, webEmbedHostMode, activeWebPreviewUrl, refetchWebProbe, acceptedWebProbe, webCardUrlCopy,
      currentLatestEvidenceError, nativePreviewScope, evidenceForDisplay, stageKind, currentCaptureImage,
      currentCaptureImageError,
    },
    navigation: {
      unsent, setUnsent, applyGuestNodeComment, nativePreviewNavigationReady, bindNativePreviewElement,
      clearNodeSelection, canNavigateBack, canNavigateForward, navigatePreview, embedFrameDiverged,
      handleWebEmbedIframeLoad, pageTitle, displayedAddress,
      chromeUrlCopy, addressNavigationSupported, addressExternalOpenSupported, addressActionBusy,
      addressInputSupported, addressNavigationReady, addressInputAvailable,
      addressNavigationAvailable, addressExternalOpenAvailable, readAddressInput, requestAddressNavigation,
      openExternalUrl, openAddressInDefaultBrowser, openModeMenu, openBrowserMenu,
    },
    refs: {
      get panelElement() { return native.refs.panelElement },
      set panelElement(value: typeof native.refs.panelElement) { native.refs.panelElement = value },
      get addressInput() { return evidence.refs.addressInput },
      set addressInput(value: typeof evidence.refs.addressInput) { evidence.refs.addressInput = value },
      get retryFocus() { return evidence.refs.retryFocus },
      get stageElement() { return navigation.refs.stageElement },
      set stageElement(value: typeof navigation.refs.stageElement) { navigation.refs.stageElement = value },
    }
  }
}

export type BrowserPreviewPanelController = ReturnType<typeof createBrowserPreviewPanelController>
