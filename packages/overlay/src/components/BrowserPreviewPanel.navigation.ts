import { t } from "../utils/i18n"
import { onCleanup } from "solid-js"
import { closeCommandMenuSurface, openCommandMenuSurface } from "../services/command-menu-surface"
import { resolveBrowserPreviewUrlActions, sendContextToChat } from "../services/right-dock-chat-bridge"
import { normalizeBookmarkUrl } from "../utils/browser-bookmarks"
import { WEB_EMBED_ZOOM_MAX, WEB_EMBED_ZOOM_MIN, WEB_EMBED_ZOOM_STEP } from "../utils/browser-viewport"
import {
  type BrowserPreviewRenderedEvidence, BROWSER_PREVIEW_ZOOM_MIN, BROWSER_PREVIEW_ZOOM_MAX,
  BROWSER_PREVIEW_ZOOM_STEP, type BrowserPreviewPanelProps,
} from "./BrowserPreviewPanel.contract"
import { browserPreviewErrorMessage } from "./BrowserPreviewPanel.format"
import type { createBrowserEvidence } from "./BrowserPreviewPanel.evidence"
import type { createBrowserNativeLease } from "./BrowserPreviewPanel.native-lease"
import { createBrowserCore, type createBrowserNavigationState } from "./BrowserPreviewPanel.core"

export function createBrowserNavigation(
  props: BrowserPreviewPanelProps,
  intent: ReturnType<typeof createBrowserNavigationState>,
  evidence: ReturnType<typeof createBrowserEvidence>,
  native: ReturnType<typeof createBrowserNativeLease>,
  evidenceForDisplay: () => BrowserPreviewRenderedEvidence | undefined,
) {
  const core = createBrowserCore(props, intent, evidence, native, evidenceForDisplay)
  const {
    setBrowserMenuError, browserMenuOpen, browserMenuOwner, setBrowserMenuOpen, modeMenuOpen,
    modeMenuOwner, setModeMenuOpen,
  } = intent
  const { isLive, activeWebPreviewUrl, webEmbedHostMode } = evidence
  const {
    nativePreviewZoomActive, zoomFactor, zoomPercentLabel, nodeSelectionEnabled, adjustZoom, resetZoom,
    clearNodeSelection, startNodeSelection,
  } = native
  const {
    addressDraft, dockMode, extensionReady, viewportBarOpen, setViewportBarOpen, live, disconnectLive, bookmarked,
    updateBookmarks, selectDockMode, webZoomFactor, adjustWebZoom, resetWebZoom, webZoomPercentLabel,
    stageKind, pageTitle, displayedAddress, chromeUrlCopy, addressExternalOpenAvailable,
    openAddressInDefaultBrowser, embedFrameDiverged,
  } = core
  let disposed = false
  let modeMenuGeneration = 0
  let browserMenuGeneration = 0

  async function openModeMenu(anchor: HTMLElement): Promise<void> {
    if (disposed) return
    if (modeMenuOpen()) {
      modeMenuGeneration += 1
      setModeMenuOpen(false)
      await closeCommandMenuSurface(modeMenuOwner)
      return
    }
    const generation = ++modeMenuGeneration
    const owns = () => !disposed && generation === modeMenuGeneration
    setBrowserMenuError("")
    setModeMenuOpen(true)
    const active = dockMode()
    const realReady = extensionReady()
    const realLabel = realReady
      ? `${t("browser_extension.real")} · ${t("browser_preview.mode.ready")}`
      : t("browser_extension.real")
    try {
      await openCommandMenuSurface({
        owner: modeMenuOwner,
        anchor,
        variant: "compact-list",
        groups: [
          {
            heading: t("browser_preview.mode.label"),
            items: [
              {
                id: "mode-embed",
                label: t(webEmbedHostMode() ? "browser_preview.mode.embed_short" : "browser_preview.engine.native"),
                description: t("browser_preview.mode.embed_desc"),
                icon: "web-search",
                checked: active === "embed",
                enabled: true,
              },
              {
                id: "mode-isolated",
                label: t("browser_extension.isolated"),
                description: t("browser_preview.mode.isolated_desc"),
                icon: "permission-workspace-auto",
                checked: active === "isolated",
                enabled: true,
              },
              {
                id: "mode-real",
                label: realLabel,
                description: t("browser_preview.mode.real_desc"),
                icon: "channel-link",
                checked: active === "real",
                enabled: true,
              },
            ],
          },
        ],
        onDismiss: () => {
          if (owns()) setModeMenuOpen(false)
        },
        onError: (error) => {
          if (owns()) setBrowserMenuError(browserPreviewErrorMessage(error))
        },
        onAction: (itemID) => {
          if (!owns()) return
          if (itemID === "mode-embed") selectDockMode("embed")
          else if (itemID === "mode-isolated") selectDockMode("isolated")
          else if (itemID === "mode-real") selectDockMode("real")
        },
      })
      if (!owns()) {
        void closeCommandMenuSurface(modeMenuOwner)
      }
    } catch (error) {
      if (!owns()) return
      setModeMenuOpen(false)
      setBrowserMenuError(browserPreviewErrorMessage(error))
    }
  }

  async function openBrowserMenu(anchor: HTMLElement): Promise<void> {
    if (disposed) return
    if (browserMenuOpen()) {
      browserMenuGeneration += 1
      setBrowserMenuOpen(false)
      await closeCommandMenuSurface(browserMenuOwner)
      return
    }
    const generation = ++browserMenuGeneration
    const owns = () => !disposed && generation === browserMenuGeneration
    const nativeActionsAvailable = nativePreviewZoomActive()
    const liveConnected = isLive() && Boolean(live.state())
    const viewportAvailable = stageKind() === "web-iframe" || liveConnected
    const webZoomAvailable = !isLive() && webEmbedHostMode() && stageKind() === "web-iframe"
    const zoomAvailable = nativeActionsAvailable || webZoomAvailable
    const currentZoom = nativeActionsAvailable ? zoomFactor() : webZoomFactor()
    const minZoom = nativeActionsAvailable ? BROWSER_PREVIEW_ZOOM_MIN : WEB_EMBED_ZOOM_MIN
    const maxZoom = nativeActionsAvailable ? BROWSER_PREVIEW_ZOOM_MAX : WEB_EMBED_ZOOM_MAX
    const zoomLabel = nativeActionsAvailable ? zoomPercentLabel() : webZoomPercentLabel()
    const currentUrl = displayedAddress() || addressDraft().trim()
    const isBookmarked = bookmarked()
    const urlActions = resolveBrowserPreviewUrlActions({
      url: currentUrl,
      bookmarkUrl: displayedAddress(),
      title: pageTitle(),
      embedFrameDiverged: !isLive() && webEmbedHostMode() && embedFrameDiverged(),
      bookmarked: isBookmarked,
    })
    const canBookmark = Boolean(normalizeBookmarkUrl(urlActions.bookmarkUrl))
    setBrowserMenuError("")
    setBrowserMenuOpen(true)
    try {
      await openCommandMenuSurface({
        owner: browserMenuOwner,
        anchor,
        groups: [
          ...(zoomAvailable
            ? [
                {
                  heading: t("browser_preview.zoom.label"),
                  layout: "toolbar" as const,
                  items: [
                    {
                      id: "zoom-out",
                      label: t("browser_preview.zoom.out_title"),
                      ariaLabel: t("browser_preview.zoom.out_title"),
                      icon: "zoom-out" as const,
                      iconOnly: true,
                      enabled: currentZoom > minZoom,
                    },
                    {
                      id: "zoom-reset",
                      label: zoomLabel,
                      ariaLabel: t("browser_preview.zoom.reset_title"),
                      enabled: true,
                    },
                    {
                      id: "zoom-in",
                      label: t("browser_preview.zoom.in_title"),
                      ariaLabel: t("browser_preview.zoom.in_title"),
                      icon: "zoom-in" as const,
                      iconOnly: true,
                      enabled: currentZoom < maxZoom,
                    },
                  ],
                },
              ]
            : []),
          {
            items: [
              {
                id: "bookmark",
                label: t(urlActions.bookmarkLabelKey),
                icon: "pin",
                checked: isBookmarked,
                enabled: canBookmark,
              },
              ...(liveConnected
                ? [
                    {
                      id: "screenshot",
                      label: t("browser_preview.live.capture"),
                      icon: "screenshots" as const,
                      enabled: true,
                    },
                  ]
                : []),
              {
                id: "copy-url",
                label: t(urlActions.copyLabelKey),
                icon: "copy",
                enabled: Boolean(currentUrl),
              },
              {
                id: "send-chat",
                label: t(urlActions.sendLabelKey),
                icon: "quotation",
                enabled: Boolean(currentUrl),
              },
              {
                id: "open-external",
                label: t(urlActions.openExternalLabelKey),
                ariaLabel: t(urlActions.openExternalLabelKey),
                icon: "open-external",
                enabled: addressExternalOpenAvailable() && Boolean(currentUrl),
              },
            ],
          },
          ...(viewportAvailable || nativeActionsAvailable || liveConnected
            ? [
                {
                  items: [
                    ...(viewportAvailable
                      ? [
                          {
                            id: "toggle-viewport",
                            label: t("browser_preview.viewport.toggle"),
                            icon: "runtime-environment" as const,
                            checked: viewportBarOpen(),
                            enabled: true,
                          },
                        ]
                      : []),
                    ...(liveConnected
                      ? [
                          {
                            id: "toggle-devtools",
                            label: t("browser_devtools.toggle"),
                            icon: "terminal" as const,
                            checked: live.devtools.open(),
                            enabled: true,
                          },
                          {
                            id: "disconnect-live",
                            label: t("browser_extension.disconnect"),
                            icon: "close" as const,
                            enabled: true,
                          },
                        ]
                      : []),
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
              ]
            : []),
        ],
        onDismiss: () => {
          if (owns()) setBrowserMenuOpen(false)
        },
        onError: (error) => {
          if (owns()) setBrowserMenuError(browserPreviewErrorMessage(error))
        },
        onAction: (itemID) => {
          if (!owns()) return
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
            bookmark: () => updateBookmarks(urlActions.bookmarkUrl, isBookmarked),
            screenshot: () => void live.screenshot(),
            "copy-url": () => void chromeUrlCopy.copy(),
            "send-chat": () => {
              const url = displayedAddress() || addressDraft().trim()
              if (!url) return
              const resolved = resolveBrowserPreviewUrlActions({
                url,
                title: pageTitle(),
                embedFrameDiverged: !isLive() && webEmbedHostMode() && embedFrameDiverged(),
              })
              if (resolved.chatText && !sendContextToChat(resolved.chatText)) {
                setBrowserMenuError({ key: "browser_preview.live.chat_unavailable" })
              }
            },
            "open-external": () => void openAddressInDefaultBrowser(),
            "toggle-viewport": () => setViewportBarOpen((open) => !open),
            "toggle-devtools": () => live.devtools.toggle(),
            "disconnect-live": () => disconnectLive(),
            "select-element": () => nodeSelectionEnabled() ? clearNodeSelection() : startNodeSelection(),
          }
          const action = actions[itemID]
          if (!action) throw new Error(`Unknown Browser menu action: ${itemID}`)
          action()
        },
      })
      if (!owns()) {
        void closeCommandMenuSurface(browserMenuOwner)
      }
    } catch (error) {
      if (!owns()) return
      setBrowserMenuOpen(false)
      setBrowserMenuError(browserPreviewErrorMessage(error))
    }
  }

  onCleanup(() => {
    disposed = true
    modeMenuGeneration += 1
    browserMenuGeneration += 1
    setBrowserMenuOpen(false)
    setModeMenuOpen(false)
    void closeCommandMenuSurface(browserMenuOwner)
    void closeCommandMenuSurface(modeMenuOwner)
  })

  return { ...core, openModeMenu, openBrowserMenu }
}
