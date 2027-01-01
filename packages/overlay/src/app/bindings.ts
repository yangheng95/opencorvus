import { runModuleTeardown, disposers, moduleTeardown, listenerOpts } from "./lifetime"
import {
  renderPaneLayoutOnFrame,
  syncScrollbarGuttersOnFrame,
  iconHtmlName,
  iconHtmlClassName,
  renderRsiDockHandleSemanticsOnFrame,
  renderRightDockHandleSemanticsOnFrame,
  applyWindowResizeOnFrame,
} from "./layout"
import { installIconHtmlRenderer, hydrateIconPlaceholders } from "../utils/icon-html"
import { insert } from "solid-js/web"
import { Icon } from "../components/ui/Icon"
import { installNativeContextMenuSuppression } from "../utils/context-menu"
import { getHostTransport } from "../services/host-transport-runtime"
import { runMainAsync, reportOverlayRuntimeError } from "./diagnostics"
import { installNativeWindowCloseLifecycle } from "../services/native-window-lifecycle"
import { setLogOpen, composerIntent, setComposerIntent, setPrimaryCenterPanel } from "./composer-runtime"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { handleWorkLedgerStreamEvent } from "./work-ledger-stream"
import { createEffect, untrack, createRoot, onCleanup, on } from "solid-js"
import { activeDirectory } from "../services/workspace"
import { launcherComposerIntent } from "../services/project-composer-preferences"
import { settingsStore } from "../store/settings"
import { boardStore } from "../store/board"
import { registerReviewPanelPresenter } from "../services/review-focus"
import {
  presentRightDockPanel,
  showRightDockForExplicitAction,
  scheduleRightDockReveal,
  closeRightDockTab,
  cancelPendingDockReveal,
} from "./dock"
import { registerRightDockArtifactPresenter } from "../services/right-dock-artifact"
import { openRightDockTab } from "../store/right-dock"
import { installContentDelegation } from "./content-delegation"
import { applyTheme, installSystemThemeListener } from "../services/theme"
import { hasUnsavedFileChanges } from "../services/file-workbench"
import { hasUnsavedPageChanges, trackUnsavedExitGuard } from "../services/unsaved-exit-guard"
import { hasUnsavedInboxEdits } from "../store/session-inbox"
import { appStore } from "../store/app"
import { captureApiAuthority } from "../services/api"
import { scanLocalProviders } from "../services/provider-discovery"
import { scanExternalMcp } from "../services/external-mcp-discovery"

export function installHostBindings() {
  disposers.push(() => renderPaneLayoutOnFrame.cancel())

  disposers.push(() => syncScrollbarGuttersOnFrame.cancel())

  disposers.push(
    installIconHtmlRenderer(({ name, size, className }) => {
      const resolvedName = iconHtmlName(name)
      const host = document.createElement("span")
      insert(host, Icon({ name: resolvedName, size, class: iconHtmlClassName(resolvedName, className) }))
      return host.innerHTML
    }),
  )

  installNativeContextMenuSuppression(document, moduleTeardown.signal)

  hydrateIconPlaceholders(document)

  document.documentElement.dataset.platform = __OPENCORVUS_BUILD_PLATFORM__

  if (__OPENCORVUS_BUILD_PLATFORM__ === "darwin" && getHostTransport().kind === "tauri") {
    document.documentElement.dataset.nativeTitlebar = "macos"
  }

  runMainAsync("native-window.close-lifecycle", async () => {
    const dispose = await installNativeWindowCloseLifecycle()
    if (!dispose) return
    if (moduleTeardown.signal.aborted) {
      dispose()
      return
    }
    disposers.push(dispose)
  })

  window.addEventListener(
    "error",
    (event) => {
      reportOverlayRuntimeError("window.error", event.error ?? event.message)
    },
    listenerOpts,
  )

  window.addEventListener(
    "unhandledrejection",
    (event) => {
      reportOverlayRuntimeError("window.unhandledrejection", event.reason)
    },
    listenerOpts,
  )

  window.addEventListener("oc:open-logs", () => setLogOpen(true), listenerOpts)

  disposers.push(subscribeWorkLedgerChanges(handleWorkLedgerStreamEvent))

  disposers.push(
    createRoot((dispose) => {
      createEffect(() => {
        const directory = activeDirectory()
        const intent = launcherComposerIntent(settingsStore.serverUrl, directory)
        if (!boardStore.selectedSource) {
          const current = untrack(composerIntent)
          if (
            current.productPillar !== intent.productPillar ||
            current.conversationTarget !== intent.conversationTarget
          ) {
            setComposerIntent(intent)
          }
          setPrimaryCenterPanel(intent.conversationTarget === "mission" ? "mission" : "chat")
        }
      })

      return dispose
    }),
  )

  let artifactFocusGeneration = 0
  let artifactFocusFrame: number | undefined
  const cancelArtifactFocus = () => {
    artifactFocusGeneration += 1
    if (artifactFocusFrame !== undefined) {
      cancelAnimationFrame(artifactFocusFrame)
      artifactFocusFrame = undefined
    }
  }
  const findArtifactFocusTarget = (view: HTMLElement): HTMLElement | undefined => {
    const candidates = view.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    for (const candidate of candidates) {
      if (candidate.closest("[inert]")) continue
      if (candidate.getClientRects().length === 0) continue
      return candidate
    }
    return undefined
  }
  disposers.push(
    cancelArtifactFocus,
    registerReviewPanelPresenter(() => {
      presentRightDockPanel("diff")
    }),
    registerRightDockArtifactPresenter({
      openTab: (tabID, options) => {
        showRightDockForExplicitAction()
        openRightDockTab({ id: tabID, panel: "artifact" })
        scheduleRightDockReveal(tabID)
        cancelArtifactFocus()
        if (!options?.focus) return
        const origin = document.activeElement
        const generation = artifactFocusGeneration
        const attempt = (remaining: number) => {
          artifactFocusFrame = undefined
          if (generation !== artifactFocusGeneration) return
          const view = document.getElementById(`centerWorkbenchArtifact-${tabID}`)
          const active = document.activeElement
          const canClaim =
            !active ||
            active === document.body ||
            active === origin ||
            !active.isConnected ||
            Boolean(view?.contains(active))
          if (!canClaim) return
          if (view?.isConnected && view.dataset.active === "true") {
            const target = findArtifactFocusTarget(view)
            if (target) {
              target.focus({ preventScroll: true })
              return
            }
          }
          if (remaining > 0) {
            artifactFocusFrame = requestAnimationFrame(() => attempt(remaining - 1))
            return
          }
          if (view?.isConnected && view.dataset.active === "true") {
            if (!view.hasAttribute("tabindex")) view.tabIndex = -1
            view.focus({ preventScroll: true })
          }
        }
        artifactFocusFrame = requestAnimationFrame(() => attempt(45))
      },
      closeTab: (tabID) => {
        void closeRightDockTab(tabID)
      },
    }),
  )

  disposers.push(() => renderRsiDockHandleSemanticsOnFrame.cancel())

  disposers.push(() => renderRightDockHandleSemanticsOnFrame.cancel())

  disposers.push(cancelPendingDockReveal)

  installContentDelegation()
}

export function installWorkspaceBindings() {
  disposers.push(() => applyWindowResizeOnFrame.cancel())

  window.addEventListener("resize", applyWindowResizeOnFrame.schedule, listenerOpts)

  if (window.visualViewport)
    window.visualViewport.addEventListener("resize", applyWindowResizeOnFrame.schedule, listenerOpts)

  function confirmUnsavedPageExit(event: BeforeUnloadEvent): void {
    event.preventDefault()
    event.returnValue = ""
  }

  disposers.push(
    createRoot((dispose) => {
      trackUnsavedExitGuard("session:inbox", hasUnsavedInboxEdits)
      createEffect(() => {
        if (!hasUnsavedPageChanges(hasUnsavedFileChanges())) return
        window.addEventListener("beforeunload", confirmUnsavedPageExit)
        onCleanup(() => window.removeEventListener("beforeunload", confirmUnsavedPageExit))
      })
      createEffect(
        on(
          () => [
            appStore.connected,
            activeDirectory().trim(),
            captureApiAuthority().revision,
            settingsStore.directoryEpoch,
          ] as const,
          ([connected, directory]) => {
            if (!connected) return
            void scanLocalProviders({ directory })
            void scanExternalMcp({ directory })
          },
        ),
      )
      return dispose
    }),
  )

  window.addEventListener(
    "pagehide",
    (event) => {
      if (!event.persisted) runModuleTeardown()
    },
    listenerOpts,
  )

  disposers.push(installSystemThemeListener(() => applyTheme(settingsStore.theme)))
}

/**
 * Wait for the frame that paints the mounted application, but never longer
 * than one deadline. `requestAnimationFrame` is only guaranteed to fire while
 * the surface is compositing: a hidden window, a background tab, or a
 * non-displayed embedded pane starves it indefinitely. This await sits in
 * top-level module evaluation, so a starved frame suspends the module before
 * `initApp` is ever reached — the overlay renders its shell, never connects,
 * and reports itself Offline forever with no error to show for it. Showing one
 * frame early is a cosmetic concern; booting at all is not.
 */
export function firstPaintedFrame(): Promise<void> {
  const FRAME_DEADLINE_MS = 250
  return new Promise<void>((resolve) => {
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(settle, FRAME_DEADLINE_MS)
    requestAnimationFrame(settle)
  })
}
