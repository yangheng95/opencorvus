import { disposeCommandMenuSurface } from "./services/command-menu-surface"
// ── Entry Point ──
// Self-sufficient Solid.js entry point.
// Mounts all Solid components and initialises the application.
// Self-sufficient — no external script dependencies.

import "@fontsource-variable/geist/index.css"
import "@fontsource-variable/noto-sans-sc/index.css"
import "@fontsource-variable/jetbrains-mono/index.css"
import "katex/dist/katex.min.css"
import { runModuleTeardown, disposers } from "./app/lifetime"
import { installDockResize } from "./app/layout"
import { insert } from "solid-js/web"
import { runMainAsync, reportOverlayRuntimeError } from "./app/diagnostics"
import { setSettingsHydrated } from "./app/composer-runtime"
import { createRoot } from "solid-js"
import { settingsStore, loadSettings } from "./store/settings"
import { type StartupLifecycle } from "./services/startup-copy"
import { loadAllLocales, setLocale } from "./utils/i18n"
import { applyTheme, applyZoom } from "./services/theme"
import { startComposerDraftStorage } from "./services/composer-draft"
import { OverlayRoot } from "./app/OverlayRoot"
import { showOverlayWindow } from "./services/window"
import { installExpertSquadInstallHandoffBridge } from "./services/expert-squad-install-handoff"
import { installClipboardApiKeyPrompt } from "./services/clipboard-api-key-prompt"
import { installShortcuts } from "./app/shortcuts"
import { startDesktopUpdateMonitor, stopDesktopUpdateMonitor } from "./services/desktop-update"
import { initApp } from "./services/init"
import {
  restoreClientLocation,
  focusInitialRestoredTaskWorkspace,
  installWorkspaceHistoryNavigation,
} from "./app/navigation"
import { waitForLogDrain } from "./utils/log"

import { installHostBindings, installWorkspaceBindings, firstPaintedFrame } from "./app/bindings"

import.meta.hot?.dispose(runModuleTeardown)

installHostBindings()

const startup = (window as Window & { __opencorvusStartup?: StartupLifecycle }).__opencorvusStartup

if (!startup) throw new Error("Overlay startup lifecycle contract is missing from index.html")

startup.localize(settingsStore.locale)

await loadSettings()

startup.localize(settingsStore.locale)

// Prepare the saved presentation before constructing any Solid surface.
await loadAllLocales()

await setLocale(settingsStore.locale)

applyTheme(settingsStore.theme)

delete document.documentElement.dataset.startupHydrating

applyZoom(settingsStore.zoom)

const overlayAppHost = document.getElementById("overlayAppHost")

if (!overlayAppHost) throw new Error("Overlay application host is missing from index.html")

const startupGeneration = await startup.ready

const startupSurface = overlayAppHost.firstElementChild

if (!startupSurface) throw new Error("Overlay startup surface is missing before application mount")

try {
  disposers.push(startComposerDraftStorage())
  disposers.push(installWorkspaceHistoryNavigation())
  overlayAppHost.replaceChildren()
  // Register ownership before constructing components: render() cannot return
  // its disposer when the initial component tree throws.
  createRoot((dispose) => {
    disposers.push(() => {
      dispose()
      overlayAppHost.replaceChildren()
    })
    insert(overlayAppHost, <OverlayRoot />)
  })
} catch (error) {
  try {
    runModuleTeardown()
  } catch (cleanupError) {
    console.error("[overlay-startup] failed to clean up the initial mount", cleanupError)
  }
  overlayAppHost.replaceChildren(startupSurface)
  throw error
}

startup.mounted(startupGeneration)

await firstPaintedFrame()

await showOverlayWindow()

disposers.push(disposeCommandMenuSurface, installExpertSquadInstallHandoffBridge())

const clipboardApiKeyPrompt = installClipboardApiKeyPrompt()

disposers.push(() => clipboardApiKeyPrompt.dispose())

installDockResize()

installShortcuts()

installWorkspaceBindings()

// ── Init ──
runMainAsync("initApp", async () => {
  startDesktopUpdateMonitor()
  disposers.push(stopDesktopUpdateMonitor)
  try {
    await initApp({
      restoreClientLocation,
      onSettingsLoaded: () => {
        setSettingsHydrated(true)
      },
      onConnected: async () => {
        await focusInitialRestoredTaskWorkspace()
        void clipboardApiKeyPrompt.checkNow()
      },
    })
  } catch (error) {
    reportOverlayRuntimeError("initApp", error)
  } finally {
    try {
      await waitForLogDrain()
    } catch (error) {
      console.error("[initApp] failed to drain overlay logs", error)
    }
  }
})
