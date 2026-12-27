import { Key } from "@solid-primitives/keyed"
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { ProjectDirectoryRequiredError } from "../services/api-state"
import {
  attachBrowserTab, captureBrowserScreenshot, closeBrowserSession, closeBrowserTab, createBrowserTab, evalBrowserExpression,
  listBrowserSessions, listBrowserTabs, openBrowserSession, returnBrowserControl, selectBrowserTab, sendBrowserInput,
  setBrowserViewport, takeOverBrowser, type BrowserOperatorInputAction,
  type BrowserScreenshot, type BrowserTabs,
} from "../services/browser"
import { formatBrowserScreenshotForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import { browserDockOpenInput, browserDockScopeTransition } from "../utils/browser-dock"
import type { BrowserExtensionTabItem } from "../utils/browser-extension"
import { mapLiveCanvasPointToViewport, mapViewportRectToCanvas } from "../utils/browser-viewport"
import { feedbackText, type LocalizedFeedback, localeTag, t } from "../utils/i18n"
import { isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import { randomUUID } from "../utils/random-id"
import { createBrowserDevTools } from "./BrowserDevToolsDrawer"
import { BrowserExtensionTabContent } from "./BrowserExtensionCard"
import { createBrowserSessions, createBrowserLiveStream, type LiveTarget } from "../services/browser-live-stream"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon } from "./ui/Icon"

type Connection = LiveTarget & { ownedLiveSession: boolean; mode: BrowserTargetMode }
type Viewport = BrowserTabs["viewport"]
type Dock = ReturnType<typeof createDockBrowser>
export type BrowserTargetMode = "isolated" | "extension" | "remote_debugging"

export function createDockBrowser(props: {
  active: () => boolean
  sessionID: () => string | undefined
  directory: () => string
  targetMode: () => BrowserTargetMode
  onExtensionActivity?: () => void
}) {
  const standalone = "dock_" + randomUUID()
  const scope = createMemo(() => ({
    sessionID: props.sessionID() || standalone, directory: props.directory().trim(), authority: captureApiAuthority(),
  }))
  const sessions = createBrowserSessions(() => props.active() && props.directory() ? props.sessionID() || "" : "", props.directory)
  const [connection, setConnection] = createSignal<Connection>()
  const [state, setState] = createSignal<BrowserTabs>()
  const [capture, setCapture] = createSignal<BrowserScreenshot>()
  const [failure, setError] = createSignal<string | LocalizedFeedback>("")
  const error = () => feedbackText(failure())
  const [openingMode, setOpeningMode] = createSignal<BrowserTargetMode>()
  const opening = () => openingMode() !== undefined
  const activeMode = () => connection()?.mode ?? openingMode()
  const [switchingOwnership, setSwitchingOwnership] = createSignal(false)
  const [retry, setRetry] = createSignal(0)
  const current = createMemo(() => state()?.tabs.find((item) => item.active))
  const agent = createMemo(() => {
    if (connection() || opening()) return
    const candidates = sessions.items().filter((item) => item.ownership === "agent")
    return candidates.find((item) => item.mode === props.targetMode()) ?? candidates[0]
  })
  let generation = 0
  let tail = Promise.resolve()
  let openAbort: AbortController | undefined
  function disconnect(close = true) {
    generation++
    openAbort?.abort()
    openAbort = undefined
    const old = untrack(connection)
    const afterClose = old?.mode === "extension" ? props.onExtensionActivity : undefined
    batch(() => {
      setConnection(undefined)
      setOpeningMode(undefined)
      setSwitchingOwnership(false)
      setState(undefined)
      setCapture(undefined)
      setError("")
    })
    // Preserve the queue across generations. An in-flight open must close
    // its late receipt, and a current lease must detach before the next open.
    if (close && old?.ownedLiveSession) {
      const id = generation
      tail = tail.then(async () => {
        try {
          await closeBrowserSession(old)
        } catch (cause) {
          if (generation === id && inProject(old)) report(cause)
        } finally {
          if (generation === id && inProject(old)) afterClose?.()
        }
      })
    } else if (old && inProject(old)) afterClose?.()
  }
  createEffect(on(scope, (next, previous) => {
    if (previous && browserDockScopeTransition(previous, next, standalone, connection()) === "disconnect") disconnect()
  }))
  onCleanup(disconnect)

  function report(cause: unknown) {
    if (cause instanceof ProjectDirectoryRequiredError) {
      setError({ key: "browser_preview.live.project_required" })
      return
    }
    setError(cause instanceof Error ? cause.message : String(cause))
  }

  // Keep transport ordering even when a wheel burst, a key chord and a tab
  // switch arrive before the first fetch resolves. Retired work cannot write.
  function inProject(owner: Pick<LiveTarget, "directory" | "authority">) {
    return isApiAuthorityCurrent(owner.authority) && owner.directory === props.directory().trim()
  }
  function enqueue(work: (valid: () => boolean) => Promise<void>) {
    const id = generation
    const owner = untrack(scope)
    const valid = () => generation === id && inProject(owner)
    tail = tail.then(async () => {
      if (!valid()) return
      try {
        await work(valid)
      } catch (cause) {
        if (valid()) report(cause)
      }
    })
    return tail
  }

  function update(next: BrowserTabs) {
    batch(() => {
      setState(next)
      setError("")
    })
  }

  // Stream-driven reads only refresh this session. Tab actions also update the shared extension monitor.
  function tabs(operation?: (target: Connection) => Promise<BrowserTabs | { closed: true }>, onFinalClose?: () => void) {
    return enqueue(async (valid) => {
      const target = connection()
      if (!target) return
      const result = await (operation ?? listBrowserTabs)(target)
      if (!valid()) return
      if ("closed" in result) {
        disconnect(false)
        onFinalClose?.()
        return
      }
      update(result)
      if (operation && target.mode === "extension") props.onExtensionActivity?.()
    })
  }

  function attach(browserSessionID: string, mode: BrowserTargetMode) {
    disconnect()
    setConnection({ ...scope(), browserSessionID, mode, ownedLiveSession: false })
    void tabs()
  }

  function navigate(url: string | undefined, viewport?: Viewport, browserTabId?: number) {
    if (connection() || opening()) return url ? input({ kind: "navigate", url }) : Promise.resolve()
    const origin = scope()
    if (!origin.directory.trim()) {
      setError({ key: "browser_preview.live.project_required" })
      return Promise.resolve()
    }
    const targetMode = props.targetMode()
    setOpeningMode(targetMode)
    setError("")
    return enqueue(async (valid) => {
      const controller = new AbortController()
      openAbort = controller
      try {
        const input = browserDockOpenInput({ sessionID: origin.sessionID, mode: targetMode, url, viewport, browserTabId })
        const result = await openBrowserSession(input, origin.authority, origin.directory, controller.signal)
        const target = { ...origin, browserSessionID: result.sessionId, ownedLiveSession: true, mode: targetMode }
        if (!valid()) {
          await closeBrowserSession(target)
          return
        }
        batch(() => {
          update(result)
          setConnection(target)
        })
      } finally {
        if (openAbort === controller) openAbort = undefined
        if (valid()) setOpeningMode(undefined)
        if (valid() && targetMode === "extension") props.onExtensionActivity?.()
      }
    })
  }

  function openRealBrowser(options: { url?: string; browserTabId?: number; viewport?: Viewport } = {}) {
    if (props.targetMode() === "extension" || props.targetMode() === "remote_debugging") {
      return navigate(options.url, options.viewport, options.browserTabId)
    }
  }

  function attachRealTab(browserTabId: number) {
    return tabs((target) => attachBrowserTab(target, { browserTabId }))
  }

  function input(action: BrowserOperatorInputAction, tabId = state()?.tabId, owner?: ReturnType<typeof frameDocument>) {
    const navigation = action.kind === "navigate" || action.kind === "back" ||
      action.kind === "forward" || action.kind === "reload"
    if (navigation) retireFrame()
    return enqueue(async (valid) => {
      const target = connection()
      const active = state()
      if (!target || !active || (tabId && active.tabId !== tabId) || (owner && owner !== frameDocument())) return
      if (action.kind === "move" && active.ownership === "agent") return
      if (navigation) setNavigating(true)
      const result = await sendBrowserInput(target, action, active.tabId).finally(() => {
        if (navigation) setNavigating(false)
      })
      if (!valid() || state()?.tabId !== result.tabId) return
      const { canGoBack, canGoForward, ownership, url, title } = result
      if (current()?.url === url && current()?.title === title && active.ownership === ownership &&
          active.canGoBack === canGoBack && active.canGoForward === canGoForward) return
      update({ ...active, canGoBack, canGoForward, ownership,
        tabs: active.tabs.map((tab) => tab.active ? { ...tab, url, title } : tab) })
    })
  }

  function changeViewport(viewport: Viewport | { reset: true }) {
    const tabId = state()?.tabId
    return enqueue(async (valid) => {
      const target = connection()
      const active = state()
      if (!target || !active || active.tabId !== tabId) return
      const result = await setBrowserViewport(target, { tabId, ...viewport })
      if (valid()) update({ ...active, viewport: result.viewport, ownership: result.ownership })
    })
  }

  function ownership() {
    if (switchingOwnership()) return Promise.resolve()
    setSwitchingOwnership(true)
    return enqueue(async (valid) => {
      const target = connection()
      const active = state()
      if (!target || !active) return
      const result = await (active.ownership === "human" ? returnBrowserControl : takeOverBrowser)(target)
      if (valid()) {
        sessions.update(result)
        update({ ...active, ownership: result.ownership })
      }
    }).finally(() => {
      setSwitchingOwnership(false)
    })
  }

  function screenshot() {
    return enqueue(async (valid) => {
      const target = connection()
      if (!target) return
      const result = await captureBrowserScreenshot(target, { tabId: state()?.tabId })
      if (valid()) setCapture(result)
    })
  }

  const devtools = createBrowserDevTools({
    target: connection,
    active: () => props.active(),
    tabId: () => state()?.tabId,
    url: () => current()?.url,
    evaluate: (expression, complete) => {
      const tabId = state()?.tabId
      return enqueue(async (valid) => {
        const target = connection()
        if (!target || !tabId || state()?.tabId !== tabId) return
        try {
          const result = await evalBrowserExpression(target, { tabId, expression })
          const active = state()
          if (!valid() || !active || active.tabId !== result.tabId) return
          update({ ...active, ownership: result.ownership })
          complete("valuePreview" in result ? result.valuePreview : result.error, result.ok)
        } catch (cause) {
          if (valid()) {
            complete(cause instanceof Error ? cause.message : String(cause), false)
            void tabs()
          }
        }
      })
    },
  })

  createEffect(() => {
    const items = sessions.items()
    const target = untrack(connection)
    if (!target || !sessions.scope() || sessions.loading() || sessions.error()) return
    if (items.some((item) => item.sessionId === target.browserSessionID)) void tabs()
    else if (!target.ownedLiveSession) disconnect(false)
  })

  let refreshing: Connection | undefined
  const { frame } = createBrowserLiveStream(() => {
    retry()
    const target = connection()
    return props.active() && target && inProject(target) ? target : undefined
  }, {
    frame(next) {
      const target = connection()
      if (!target || refreshing === target) return
      if (next.tabId === state()?.tabId && next.url === current()?.url && next.title === current()?.title &&
          next.width === state()?.viewport.width && next.height === state()?.viewport.height) return
      refreshing = target
      void tabs().finally(() => { if (refreshing === target) refreshing = undefined })
    },
    error: report,
    close(_, failed) {
      const target = connection()
      if (!target) return
      if (!failed) setError({ key: "browser.live.closed" })
      if (target.mode === "extension") {
        props.onExtensionActivity?.()
        // A quick pause/resume can fall between two relay snapshots. A
        // stream ending alone does not distinguish that from a network drop.
        if (target.ownedLiveSession) void enqueue(async (valid) => {
          const items = await listBrowserSessions(target.sessionID, target.authority, target.directory)
          if (valid() && !items.some((item) => item.sessionId === target.browserSessionID)) disconnect(false)
        })
      }
      if (!target.ownedLiveSession) void sessions.refetch()
    },
  })

  // Frames of the same document share an occurrence. Leaving it, even for
  // another tab with the same URL, retires every queued pointer operation.
  const [retiredFrame, setRetiredFrame] = createSignal<ReturnType<typeof frame>>()
  const [navigating, setNavigating] = createSignal(false)
  function retireFrame() {
    setRetiredFrame(frame())
  }
  const frameDocument = createMemo<{ target: Connection; tabId: string; url: string } | undefined>(previous => {
    const target = connection()
    const image = frame()
    if (navigating() || !target || !image || image === retiredFrame() || image.sessionId !== target.browserSessionID ||
        image.tabId !== state()?.tabId || image.url !== current()?.url || !props.active()) return
    if (previous?.target === target && previous.tabId === image.tabId && previous.url === image.url) return previous
    return { target, tabId: image.tabId, url: image.url }
  })

  return {
    activeMode, state, current, frame, frameDocument, agent, opening, switchingOwnership, error, capture, attach, navigate, openRealBrowser, attachRealTab,
    disconnect, input, ownership, screenshot, devtools,
    refreshRealTabs: props.onExtensionActivity,
    resize: (viewport: Viewport) => changeViewport(viewport),
    resetViewport: () => changeViewport({ reset: true }),
    owned: () => connection()?.ownedLiveSession === true,
    belongsToConversation: () => Boolean(props.sessionID() && connection()?.sessionID === props.sessionID()),
    clearCapture: () => setCapture(undefined),
    sendCapture: (shot: BrowserScreenshot) => {
      if (sendContextToChat(formatBrowserScreenshotForChat(shot))) setCapture(undefined)
      else setError({ key: "browser_preview.live.chat_unavailable" })
    },
    reconnect: () => {
      setError("")
      void tabs()
      setRetry((value) => value + 1)
    },
    select: (id: string) => tabs((target) => selectBrowserTab(target, id)),
    closeTab: (id: string, onFinalClose?: () => void) => tabs(target => closeBrowserTab(target, id), onFinalClose),
    newTab: () => tabs((target) => createBrowserTab(target)),
  }
}

function modifiers(event: MouseEvent | KeyboardEvent) {
  return (["Alt", "Control", "Meta", "Shift"] as const).filter((key) => event.getModifierState(key))
}

export function BrowserLiveCanvas(props: { live: Dock }) {
  const live = props.live
  const tools = live.devtools
  let image: HTMLImageElement | undefined
  const [imageRect, setImageRect] = createSignal<DOMRectReadOnly>()
  const hasFrame = createMemo(() => Boolean(live.frame()))
  createEffect(() => {
    if (!hasFrame() || !image) return
    const observer = new ResizeObserver(([entry]) => setImageRect(entry.contentRect))
    observer.observe(image)
    onCleanup(() => observer.disconnect())
  })
  const highlight = createMemo(() => {
    const frame = live.frame()
    const bounds = imageRect()
    const element = tools.element()
    if (!bounds || !element || !frame || frame.tabId !== live.state()?.tabId || frame.url !== live.current()?.url ||
        !tools.open() || tools.tab() !== "elements") return
    const box = mapViewportRectToCanvas({ rect: element.rect, imageRect: bounds, viewportWidth: frame.width, viewportHeight: frame.height })
    if (box.width > 0 && box.height > 0) return { ...box, selector: element.selector }
  })
  let pendingClick: Extract<BrowserOperatorInputAction, { kind: "click" }> | undefined
  let clickTimer: ReturnType<typeof setTimeout> | undefined
  let wheelTimer: ReturnType<typeof setTimeout> | undefined
  let wheel: Extract<BrowserOperatorInputAction, { kind: "wheel" }> | undefined
  let move: { x: number; y: number } | undefined
  let moving = false
  let down: { x: number; y: number } | undefined
  let dragging = false
  let pointerEpoch = 0
  type DocumentOwner = ReturnType<typeof live.frameDocument>
  let displayed: DocumentOwner
  let loadedFrame: ReturnType<typeof live.frame>
  let press: DocumentOwner
  let pointerOwner: DocumentOwner
  function sendPointer(action: BrowserOperatorInputAction) {
    const owner = pointerOwner
    if (owner && owner === live.frameDocument()) return live.input(action, owner.tabId, owner)
  }
  function clearPointer() {
    pointerEpoch++
    clearTimeout(clickTimer)
    clearTimeout(wheelTimer)
    pendingClick = clickTimer = wheelTimer = wheel = move = down = undefined
    pointerOwner = press = undefined
    dragging = moving = false
  }
  createEffect(() => {
    live.frameDocument()
    tools.inspectMode()
    onCleanup(clearPointer)
  })

  function point(event: MouseEvent) {
    const frame = live.frame()
    const owner = live.frameDocument()
    if (!image || !frame || !owner || (owner !== displayed && frame !== loadedFrame)) return
    displayed = pointerOwner = owner
    return mapLiveCanvasPointToViewport({
      clientX: event.clientX, clientY: event.clientY, imageRect: image.getBoundingClientRect(),
      viewportWidth: frame.width, viewportHeight: frame.height,
    })
  }
  function flushClick() {
    clearTimeout(clickTimer)
    if (pendingClick) void sendPointer(pendingClick)
    pendingClick = undefined
  }
  function click(event: MouseEvent) {
    const at = point(event)
    if (!at) return
    if (tools.inspectMode()) {
      void tools.inspect(at)
      return
    }
    if (event.detail === 2 && pendingClick) {
      clearTimeout(clickTimer)
      pendingClick = undefined
      void sendPointer({ kind: "dblclick", ...at })
      return
    }
    flushClick()
    pendingClick = { kind: "click", ...at, modifiers: modifiers(event) }
    clickTimer = setTimeout(flushClick, 240)
  }
  async function flushWheel() {
    const epoch = pointerEpoch
    const action = wheel
    wheel = undefined
    if (action) await sendPointer(action)
    if (pointerEpoch !== epoch) return
    wheelTimer = wheel ? setTimeout(flushWheel, 50) : undefined
  }
  function scroll(event: WheelEvent) {
    event.preventDefault()
    if (tools.inspectMode()) return
    const at = point(event)
    if (!at) return
    flushClick()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? live.frame()!.height : 1
    wheel = { ...at, kind: "wheel", deltaX: (wheel?.deltaX ?? 0) + event.deltaX * unit,
      deltaY: (wheel?.deltaY ?? 0) + event.deltaY * unit }
    wheelTimer ??= setTimeout(flushWheel, 50)
  }
  function keydown(event: KeyboardEvent) {
    if (event.key === "Tab" || isImeKeyboardEvent(event) || ["Control", "Meta", "Shift", "Alt", "Dead", "Process"].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    if (tools.inspectMode()) {
      if (isPlainEscapeKey(event)) tools.togglePicker()
      return
    }
    flushClick()
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== " ") {
      void live.input({ kind: "type", text: event.key })
    } else {
      void live.input({ kind: "key", key: event.key === " " ? "Space" : event.key, modifiers: modifiers(event) })
    }
  }
  async function sendMove() {
    const epoch = pointerEpoch
    moving = true
    try {
      while (move && pointerEpoch === epoch) {
        const at = move
        move = undefined
        await sendPointer({ kind: "move", ...at })
      }
    } finally {
      if (epoch === pointerEpoch) moving = false
    }
  }
  return (
    <div class="browser-live-canvas" data-ui="browser-live-canvas" tabIndex={0}
      data-inspecting={tools.inspectMode()}
      role="application" aria-label={t("browser_preview.live.canvas")}
      on:wheel={scroll} on:keydown={keydown}
      onPointerDown={(event) => {
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        const at = point(event)
        press = at ? pointerOwner : undefined
        if (!at || tools.inspectMode()) return
        if (event.button === 0) {
          down = at
          dragging = false
          event.currentTarget.setPointerCapture(event.pointerId)
        }
      }}
      onPointerMove={(event) => {
        if (tools.inspectMode()) return
        const at = point(event)
        if (!at || pendingClick) return
        if (down && !dragging && Math.hypot(at.x - down.x, at.y - down.y) > 4) {
          dragging = true
          void sendPointer({ kind: "mousedown", ...down })
        }
        if (!dragging && (down || live.state()?.ownership !== "human")) return
        move = at
        if (!moving) void sendMove()
      }}
      onPointerUp={(event) => {
        if (tools.inspectMode()) return
        const at = point(event)
        down = move = undefined
        if (at && dragging) void sendPointer({ kind: "mouseup", ...at })
        else if (at && event.button === 1 && press === pointerOwner) void sendPointer({ kind: "click", button: "middle", ...at })
      }}
      onPointerCancel={() => {
        if (dragging && down) void sendPointer({ kind: "mouseup", ...down })
        clearPointer()
      }}
      onClick={(event) => {
        if (!dragging && press && press === live.frameDocument()) click(event)
        press = undefined
        dragging = false
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        if (tools.inspectMode()) return
        const at = point(event)
        if (at) void sendPointer({ kind: "click", button: "right", ...at })
      }}
    >
      <Show when={live.frame()} fallback={<span>{t(live.error() ? "browser.live.unavailable" : "browser.live.connecting")}</span>}>
        {(frame) => <img ref={image} data-ui="browser-live-frame" draggable={false}
          onLoad={() => {
            loadedFrame = frame()
            displayed = live.frameDocument()
          }}
          alt={t("browser.live.frame_alt", { url: frame().url })}
          src={`data:${frame().mimeType};base64,${frame().dataBase64}`} />}
      </Show>
      <Show when={highlight()}>{(box) => (
        <div class="browser-inspect-box" data-ui="browser-live-inspect-highlight" aria-hidden="true"
          style={{ left: `${box().left}px`, top: `${box().top}px`, width: `${box().width}px`, height: `${box().height}px` }}>
          <span data-inside={box().top < 24}>{box().selector}</span>
        </div>
      )}</Show>
    </div>
  )
}

export function BrowserLiveChrome(props: {
  live: Dock
  hasConversation: boolean
  isExtension?: boolean
  realTabs?: BrowserExtensionTabItem[]
  viewportBarOpen?: boolean
  onToggleViewportBar?: () => void
  onDisconnect?: () => void
  onFinalClose?: () => void
}) {
  const live = props.live
  const tools = live.devtools
  const status = () => live.error() ? "error" : live.frame() ? "connected" : "connecting"
  let tabsRowRef: HTMLDivElement | undefined
  const handleCloseTab = (tabId: string, origin: HTMLButtonElement) => {
    const ownedFocus =
      document.activeElement === origin ||
      Boolean(tabsRowRef?.contains(document.activeElement) && origin.closest('[data-ui="browser-live-tab"]')?.contains(document.activeElement))
    const finalClose = ownedFocus ? props.onFinalClose : undefined
    void live.closeTab(tabId, finalClose).then(() => {
      if (!ownedFocus) return
      queueMicrotask(() => {
        if (!tabsRowRef?.isConnected) return
        const active = document.activeElement
        if (active && active !== document.body && active !== document.documentElement) return
        const target =
          tabsRowRef.querySelector<HTMLButtonElement>('[data-ui="browser-live-tab"][data-active="true"] > button:first-child:not(:disabled)') ??
          tabsRowRef.querySelector<HTMLButtonElement>('[data-ui="browser-live-tab"] > button:first-child:not(:disabled)') ??
          tabsRowRef.querySelector<HTMLButtonElement>('[data-ui="browser-live-new-tab"]:not(:disabled)')
        target?.focus({ preventScroll: true })
      })
    })
  }
  return (
    <>
      <Show when={live.state()}>
        {(state) => (
          <>
            <div ref={tabsRowRef} class="browser-live-row browser-live-tabs" data-ui="browser-live-tabs">
              <Key each={state().tabs} by="tabId">
                {(tab) => (
                  <div class="browser-live-tab" data-ui="browser-live-tab" data-active={tab().active}>
                    <button type="button" title={tab().url} aria-pressed={tab().active} onClick={() => void live.select(tab().tabId)}>
                      {tab().title || (tab().url === "about:blank" ? t("right_dock.tab.new") : tab().url.replace(/^https?:\/\//, "").split("/")[0])}
                    </button>
                    <button type="button" data-ui="browser-live-tab-close"
                      title={t("browser_preview.live.close_tab", { title: tab().title || tab().url })}
                      aria-label={t("browser_preview.live.close_tab", { title: tab().title || tab().url })}
                      onClick={(event) => handleCloseTab(tab().tabId, event.currentTarget)}><Icon name="close" size="compact" /></button>
                  </div>
                )}
              </Key>
              <Button type="button" tone="neutral" variant="ghost" size="icon" data-ui="browser-live-new-tab"
                title={t("right_dock.tab.new")} aria-label={t("right_dock.tab.new")} onClick={() => void live.newTab()}>
                <Icon name="plus" size="compact" />
              </Button>
              <Show when={props.isExtension}>
                <DropdownMenu.Root placement="bottom-end" gutter={6} fitViewport
                  onOpenChange={(open) => { if (open) live.refreshRealTabs?.() }}>
                  <DropdownMenu.Trigger as={Button} type="button" tone="neutral" variant="ghost" size="icon"
                    data-ui="browser-live-attach-tab-trigger" aria-haspopup="menu"
                    title={t("browser_extension.attach_tab")} aria-label={t("browser_extension.attach_tab")}>
                    <Icon name="channel-link" size="compact" />
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content class="browser-live-attach-menu" data-ui="browser-live-attach-tab-menu"
                      aria-label={t("browser_extension.attach_tab")}>
                      <Key each={props.realTabs ?? []} by="id" fallback={
                        <span class="browser-live-attach-empty" role="status">{t("browser_extension.attach_tab_empty")}</span>
                      }>
                        {(tab) => (
                          <DropdownMenu.Item data-ui="browser-live-attach-tab-option" data-browser-tab-id={tab().id}
                            textValue={tab().title} onSelect={() => void live.attachRealTab(tab().id)}>
                            <BrowserExtensionTabContent tab={tab()} />
                          </DropdownMenu.Item>
                        )}
                      </Key>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </Show>
            </div>
            <div class="browser-live-row browser-live-status" data-state={status()}>
              <span role="status">{t(`browser_preview.live.${status()}`)}</span>
              <span class="browser-preview-viewport-bar__badge">{t(state().ownership === "agent" ? "browser_preview.live.agent" : "browser_preview.live.human")}</span>
              <Show when={props.hasConversation}>
                <Button
                  type="button"
                  tone="neutral"
                  size="sm"
                  variant="ghost"
                  data-ui="browser-live-ownership-toggle"
                  aria-disabled={live.switchingOwnership() || undefined}
                  aria-busy={live.switchingOwnership() || undefined}
                  onClick={() => {
                    if (!live.switchingOwnership()) void live.ownership()
                  }}
                >
                  {t(state().ownership === "agent" ? "browser.live.takeover" : "browser.live.return")}
                </Button>
              </Show>
              <Button type="button" tone="neutral" size="icon" variant="ghost" data-ui="browser-live-inspect-toggle"
                aria-pressed={tools.inspectMode()} title={t("browser_devtools.pick")} aria-label={t("browser_devtools.pick")}
                onClick={tools.togglePicker}><Icon name="inspect" size="compact" /></Button>
              <Button type="button" tone="neutral" size="mini" variant="ghost" data-ui="browser-preview-devtools-toggle"
                aria-pressed={tools.open()} aria-label={t("browser_devtools.toggle")} title={t("browser_devtools.toggle")}
                onClick={tools.toggle}>
                <Icon name="terminal" size="compact" />{t("browser_devtools.title")}
                <Show when={tools.issues().totalErrors > 0}>
                  <span class="browser-devtools-badge" data-ui="browser-devtools-error-badge"
                    aria-label={t("browser_devtools.errors_count", { count: tools.issues().totalErrors.toLocaleString(localeTag()) })}>
                    {tools.issues().totalErrors.toLocaleString(localeTag())}
                  </span>
                </Show>
              </Button>
              <Show
                when={props.onToggleViewportBar}
                fallback={
                  <span class="browser-preview-viewport-bar__badge">
                    {state().viewport.width.toLocaleString(localeTag())} × {state().viewport.height.toLocaleString(localeTag())}
                  </span>
                }
              >
                {(toggleViewportBar) => (
                  <Button
                    type="button"
                    tone="neutral"
                    size="mini"
                    variant="ghost"
                    class="browser-live-viewport-btn"
                    data-ui="browser-live-viewport-toggle"
                    aria-pressed={props.viewportBarOpen}
                    title={t("browser_preview.viewport.toggle")}
                    onClick={() => toggleViewportBar()()}
                  >
                    {state().viewport.width.toLocaleString(localeTag())} × {state().viewport.height.toLocaleString(localeTag())}
                  </Button>
                )}
              </Show>
              <Show when={props.onDisconnect}>
                {(disconnect) => (
                  <Button
                    type="button"
                    tone="neutral"
                    size="icon"
                    variant="ghost"
                    data-ui="browser-live-disconnect-btn"
                    title={t("browser_extension.disconnect")}
                    aria-label={t("browser_extension.disconnect")}
                    onClick={() => disconnect()()}
                  >
                    <Icon name="close" size="compact" />
                  </Button>
                )}
              </Show>
            </div>
          </>
        )}
      </Show>
      <Show when={live.state() && live.error()}>
        {(error) => <div class="browser-live-row browser-live-feedback" role="alert">
          <span>{t("browser_preview.live.failure", { error: error() })}</span>
          <Button type="button" tone="neutral" size="sm" variant="outline" onClick={live.reconnect}>{t("common.retry")}</Button>
        </div>}
      </Show>
      <Show when={live.capture()}>
        {(shot) => <div class="browser-live-row browser-live-shot" data-ui="browser-preview-screenshot-bar">
          <img alt={shot().filename} src={`data:image/png;base64,${shot().dataBase64}`} />
          <Button type="button" tone="neutral" variant="outline" size="sm" onClick={() => live.sendCapture(shot())}>
            {t("browser_preview.live.send")}
          </Button>
          <a class="browser-live-shot__link" download={shot().filename} href={`data:image/png;base64,${shot().dataBase64}`}>
            {t("browser_preview.live.download")}
          </a>
          <Button type="button" tone="neutral" variant="ghost" size="icon" title={t("common.dismiss")} aria-label={t("common.dismiss")} onClick={live.clearCapture}>
            <Icon name="close" size="compact" />
          </Button>
        </div>}
      </Show>
    </>
  )
}
