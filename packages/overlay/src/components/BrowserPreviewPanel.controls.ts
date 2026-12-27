import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import type { BrowserDockMode } from "../utils/browser-dock"
import {
  clampCustomBrowserViewport, resolveWebEmbedViewportSize, type WebEmbedViewportPresetID,
} from "../utils/browser-viewport"
import type { createDockState } from "./BrowserPreviewPanel.dock"

export function resolveBrowserPreviewViewport(
  resolvedSize: { widthPx: number | null; heightPx: number | null },
  stageSize?: { width: number; height: number },
) {
  return clampCustomBrowserViewport(
    resolvedSize.widthPx ?? stageSize?.width ?? 1280,
    resolvedSize.heightPx ?? stageSize?.height ?? 800,
  )
}

export function resolveEmbeddedResponsiveViewport(
  stageSize: { width: number; height: number } | undefined,
  zoom = 1,
) {
  const factor = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const width = stageSize?.width ?? 1280
  const height = stageSize?.height ?? 800
  return {
    width: Math.max(1, Math.round(width / factor)),
    height: Math.max(1, Math.round(height / factor)),
  }
}

export function createBrowserControls(
  dock: ReturnType<typeof createDockState>,
  address: {
    displayedAddress: () => string
    requestAddressNavigation: (url: string) => void
    readAddressInput: (raw: string) => string | undefined
    focus: () => void
  },
  webZoomFactor?: () => number,
) {
  const {
    isLive, targetMode, panelActive, live, setAddressFeedback, setAddressDirty, setBrowserEngine, setRealSetupMethod,
    setPreferredRealTransport, targetBucket, setChosenBucket, setChosenEngine, setLastLiveUrl, lastLiveUrl,
  } = dock
  const { displayedAddress, requestAddressNavigation, readAddressInput } = address
  const [viewportPreset, setViewportPreset] = createSignal<WebEmbedViewportPresetID | "custom">("responsive")
  const [customViewport, setCustomViewport] = createSignal<{ width: number; height: number } | undefined>()
  const [viewportRotated, setViewportRotated] = createSignal(false)
  const resolvedSize = createMemo(() => resolveWebEmbedViewportSize(viewportPreset(), viewportRotated(), customViewport()))
  const [stageElement, setStageElement] = createSignal<HTMLDivElement | undefined>()
  const [stageSize, setStageSize] = createSignal<{ width: number; height: number } | undefined>()
  createEffect(() => {
    const element = stageElement()
    if (!element) {
      setStageSize(undefined)
      return
    }
    const measure = () => {
      const width = Math.round(element.clientWidth)
      const height = Math.round(element.clientHeight)
      if (width <= 0 || height <= 0) return
      setStageSize((current) =>
        current && current.width === width && current.height === height ? current : { width, height },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    onCleanup(() => observer.disconnect())
  })
  function requestedViewport() {
    return resolveBrowserPreviewViewport(resolvedSize(), stageSize())
  }
  // Fit the canvas after the live tabs, control strip and optional capture
  // have taken their space. Observing another owner's browser is read-only.
  const fitTab = createMemo(() => isLive() && targetMode() === "isolated" && panelActive() && live.owned() &&
    viewportPreset() === "responsive" && live.state()?.ownership === "human" && live.state()?.tabId)
  createEffect(() => {
    if (!fitTab()) return
    const measured = stageSize()
    if (!measured) return
    const size = resolveBrowserPreviewViewport(resolvedSize(), measured)
    const timer = setTimeout(() => {
      const viewport = live.state()?.viewport
      if (viewport && (viewport.width !== size.width || viewport.height !== size.height)) void live.resize(size)
    }, 100)
    onCleanup(() => clearTimeout(timer))
  })
  const shownViewport = () => {
    const custom = viewportPreset() === "custom" ? customViewport() : undefined
    if (custom) return custom
    if (isLive() && live.state()) return live.state()!.viewport
    if (!isLive() && resolvedSize().widthPx === null) {
      return resolveEmbeddedResponsiveViewport(stageSize(), webZoomFactor?.() ?? 1)
    }
    return requestedViewport()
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
    else address.focus()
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
      else address.focus()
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
    else address.focus()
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
  const selectViewportPreset = (next: WebEmbedViewportPresetID) => {
    setCustomViewport(undefined)
    setViewportPreset(next)
    if (next === "responsive") setViewportRotated(false)
    if (!isLive()) return
    if (next === "responsive" && (targetMode() === "extension" || targetMode() === "remote_debugging")) void live.resetViewport()
    else if (next !== "responsive" || !live.owned()) void live.resize(requestedViewport())
  }
  const refs = {
    get stageElement() { return stageElement() },
    set stageElement(value: HTMLDivElement | undefined) { setStageElement(value) },
  }

  return {
    requestedViewport, viewportPreset, viewportRotated, resolvedSize, shownViewport, commitDimension,
    rotateViewport, selectViewportPreset, switchEngine, selectDockMode, attachAgent, connectRealBrowser,
    connectNativeRemoteBrowser, cancelLiveConnection, retryLiveConnection, fallbackToIsolated,
    fallbackToExtensionSetup, dismissLiveError, refs,
  }
}
