import { batch, createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js"
import { captureApiAuthority } from "../services/api"
import {
  captureBrowserScreenshot, closeBrowserSession, closeBrowserTab, createBrowserTab, listBrowserTabs,
  openBrowserScreencastStream, openBrowserSession, returnBrowserControl, selectBrowserTab, sendBrowserInput,
  setBrowserViewport, takeOverBrowser, type BrowserOperatorInputAction, type BrowserScreencastFrame,
  type BrowserScreenshot, type BrowserTabs, type BrowserTarget,
} from "../services/browser"
import { listenNativeControlChanges } from "../services/native-control-events"
import { formatBrowserScreenshotForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import { mapLiveCanvasPointToViewport } from "../utils/browser-viewport"
import { t } from "../utils/i18n"
import { randomUUID } from "../utils/random-id"
import { createBrowserSessions } from "./BrowserLiveViewSurface"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

type Connection = BrowserTarget & { ownedLiveSession: boolean }
type Viewport = BrowserTabs["viewport"]
type Dock = ReturnType<typeof createDockBrowser>

export function createDockBrowser(props: {
  active: () => boolean
  sessionID: () => string | undefined
  directory: () => string
  enabled: () => boolean
}) {
  const standalone = "dock_" + randomUUID()
  const scope = createMemo(() => ({
    sessionID: props.sessionID() || standalone, directory: props.directory(), authority: captureApiAuthority(),
  }))
  const sessions = createBrowserSessions(() => props.active() && props.directory() ? props.sessionID() || "" : "")
  const [connection, setConnection] = createSignal<Connection>()
  const [state, setState] = createSignal<BrowserTabs>()
  const [frame, setFrame] = createSignal<BrowserScreencastFrame>()
  const [capture, setCapture] = createSignal<BrowserScreenshot>()
  const [error, setError] = createSignal("")
  const [opening, setOpening] = createSignal(false)
  const [retry, setRetry] = createSignal(0)
  const current = createMemo(() => state()?.tabs.find((item) => item.active))
  const agent = createMemo(() => !connection() && !opening() && sessions.items().find((item) => item.ownership === "agent"))
  let generation = 0
  let tail = Promise.resolve()
  function disconnect(close = true) {
    generation++
    tail = Promise.resolve()
    const old = untrack(connection)
    batch(() => {
      setConnection(undefined)
      setOpening(false)
      setState(undefined)
      setFrame(undefined)
      setCapture(undefined)
      setError("")
    })
    if (close && old?.ownedLiveSession) void closeBrowserSession(old).catch(() => {})
  }
  createEffect(() => {
    scope()
    onCleanup(disconnect)
  })

  function report(cause: unknown) {
    setError(cause instanceof Error ? cause.message : String(cause))
  }

  // Keep transport ordering even when a wheel burst, a key chord and a tab
  // switch arrive before the first fetch resolves. Retired work cannot write.
  function enqueue(work: (valid: () => boolean) => Promise<void>) {
    const id = generation
    const valid = () => generation === id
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

  function tabs(operation: (target: Connection) => Promise<BrowserTabs | { closed: true }>) {
    return enqueue(async (valid) => {
      const target = connection()
      if (!target) return
      const result = await operation(target)
      if (!valid()) return
      if ("closed" in result) disconnect(false)
      else update(result)
    })
  }

  function attach(browserSessionID: string) {
    disconnect()
    setConnection({ ...scope(), browserSessionID, ownedLiveSession: false })
    void tabs(listBrowserTabs)
  }

  function navigate(url: string | undefined, viewport: Viewport) {
    if (connection() || opening()) return url ? input({ kind: "navigate", url }) : Promise.resolve()
    const origin = scope()
    setOpening(true)
    setError("")
    return enqueue(async (valid) => {
      try {
        const result = await openBrowserSession({ sessionID: origin.sessionID, headless: true, url, viewport }, origin.authority, origin.directory)
        const target = { ...origin, browserSessionID: result.sessionId, ownedLiveSession: true }
        if (!valid()) {
          await closeBrowserSession(target)
          return
        }
        batch(() => {
          update(result)
          setConnection(target)
        })
      } finally {
        if (valid()) setOpening(false)
      }
    })
  }

  function input(action: BrowserOperatorInputAction, tabId = state()?.tabId) {
    return enqueue(async (valid) => {
      const target = connection()
      const active = state()
      if (!target || !active || (tabId && active.tabId !== tabId)) return
      if (action.kind === "move" && active.ownership === "agent") return
      const result = await sendBrowserInput(target, action, active.tabId)
      if (!valid() || state()?.tabId !== result.tabId) return
      const { canGoBack, canGoForward, ownership, url, title } = result
      if (current()?.url === url && current()?.title === title && active.ownership === ownership &&
          active.canGoBack === canGoBack && active.canGoForward === canGoForward) return
      update({ ...active, canGoBack, canGoForward, ownership,
        tabs: active.tabs.map((tab) => tab.active ? { ...tab, url, title } : tab) })
    })
  }

  function resize(viewport: Viewport) {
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
    return enqueue(async (valid) => {
      const target = connection()
      const active = state()
      if (!target || !active) return
      const result = await (active.ownership === "human" ? returnBrowserControl : takeOverBrowser)(target)
      if (valid()) {
        sessions.update(result)
        update({ ...active, ownership: result.ownership })
      }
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

  createEffect(() => {
    const key = sessions.scope()
    if (key) onCleanup(listenNativeControlChanges(key.id, { kind: "browser", refresh: sessions.refetch }))
  })
  createEffect(() => {
    const items = sessions.items()
    const target = untrack(connection)
    if (target && items.some((item) => item.sessionId === target.browserSessionID)) void tabs(listBrowserTabs)
  })

  createEffect(() => {
    const target = connection()
    if (!target || !props.active() || !props.enabled()) return
    retry()
    let listening = true
    let pending = false
    const refresh = () => {
      if (pending) return
      pending = true
      void tabs(listBrowserTabs).finally(() => { pending = false })
    }
    const stream = openBrowserScreencastStream(target, {
      onFrame(next) {
        if (!listening || next.sessionId !== target.browserSessionID) return
        setFrame(next)
        if (next.tabId !== state()?.tabId || next.url !== current()?.url || next.title !== current()?.title ||
            next.width !== state()?.viewport.width || next.height !== state()?.viewport.height) refresh()
      },
      onError(cause) { if (listening) report(cause) },
      onClose() {
        if (!listening) return
        setFrame(undefined)
        if (!error()) setError(t("browser.live.closed"))
      },
    })
    onCleanup(() => {
      listening = false
      stream.close("consumer-dispose")
      setFrame(undefined)
    })
  })

  return {
    state, current, frame, agent, opening, error, capture, attach, navigate, disconnect, input, resize, ownership, screenshot,
    owned: () => connection()?.ownedLiveSession === true,
    clearCapture: () => setCapture(undefined),
    sendCapture: (shot: BrowserScreenshot) => {
      if (sendContextToChat(formatBrowserScreenshotForChat(shot))) setCapture(undefined)
      else setError(t("browser_preview.live.chat_unavailable"))
    },
    reconnect: () => {
      setError("")
      void tabs(listBrowserTabs)
      setRetry((value) => value + 1)
    },
    select: (id: string) => tabs((target) => selectBrowserTab(target, id)),
    closeTab: (id: string) => tabs((target) => closeBrowserTab(target, id)),
    newTab: () => tabs((target) => createBrowserTab(target)),
  }
}

function modifiers(event: MouseEvent | KeyboardEvent) {
  return (["Alt", "Control", "Meta", "Shift"] as const).filter((key) => event.getModifierState(key))
}

export function BrowserLiveCanvas(props: { live: Dock }) {
  const live = props.live
  let image: HTMLImageElement | undefined
  let pendingClick: Extract<BrowserOperatorInputAction, { kind: "click" }> | undefined
  let clickTimer: ReturnType<typeof setTimeout> | undefined
  let wheelTimer: ReturnType<typeof setTimeout> | undefined
  let wheel: Extract<BrowserOperatorInputAction, { kind: "wheel" }> | undefined
  let move: { x: number; y: number } | undefined
  let moving = false
  let down: { x: number; y: number } | undefined
  let dragging = false
  function clearPointer() {
    clearTimeout(clickTimer)
    clearTimeout(wheelTimer)
    pendingClick = wheelTimer = wheel = move = down = undefined
    dragging = false
  }
  const activeTab = createMemo(() => live.state()?.tabId)
  createEffect(() => {
    activeTab()
    onCleanup(clearPointer)
  })

  function point(event: MouseEvent) {
    const frame = live.frame()
    if (!image || !frame || frame.tabId !== live.state()?.tabId) return
    return mapLiveCanvasPointToViewport({
      clientX: event.clientX, clientY: event.clientY, imageRect: image.getBoundingClientRect(),
      viewportWidth: frame.width, viewportHeight: frame.height,
    })
  }
  function flushClick() {
    clearTimeout(clickTimer)
    if (pendingClick) void live.input(pendingClick)
    pendingClick = undefined
  }
  function click(event: MouseEvent) {
    const at = point(event)
    if (!at) return
    if (event.detail === 2 && pendingClick) {
      clearTimeout(clickTimer)
      pendingClick = undefined
      void live.input({ kind: "dblclick", ...at })
      return
    }
    flushClick()
    pendingClick = { kind: "click", ...at, modifiers: modifiers(event) }
    clickTimer = setTimeout(flushClick, 240)
  }
  async function flushWheel() {
    const action = wheel
    wheel = undefined
    if (action) await live.input(action)
    wheelTimer = wheel ? setTimeout(flushWheel, 50) : undefined
  }
  function scroll(event: WheelEvent) {
    event.preventDefault()
    const at = point(event)
    if (!at) return
    flushClick()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? live.frame()!.height : 1
    wheel = { ...at, kind: "wheel", deltaX: (wheel?.deltaX ?? 0) + event.deltaX * unit,
      deltaY: (wheel?.deltaY ?? 0) + event.deltaY * unit }
    wheelTimer ??= setTimeout(flushWheel, 50)
  }
  function keydown(event: KeyboardEvent) {
    if (event.isComposing || ["Control", "Meta", "Shift", "Alt", "Dead", "Process"].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    flushClick()
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== " ") {
      void live.input({ kind: "type", text: event.key })
    } else {
      void live.input({ kind: "key", key: event.key === " " ? "Space" : event.key, modifiers: modifiers(event) })
    }
  }
  async function sendMove() {
    moving = true
    while (move) {
      const at = move
      move = undefined
      await live.input({ kind: "move", ...at })
    }
    moving = false
  }
  return (
    <div class="browser-live-canvas" data-ui="browser-live-canvas" tabIndex={0}
      role="application" aria-label={t("browser_preview.live.canvas")}
      on:wheel={scroll} on:keydown={keydown}
      onPointerDown={(event) => {
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        if (event.button === 0) {
          down = point(event)
          dragging = false
          event.currentTarget.setPointerCapture(event.pointerId)
        }
      }}
      onPointerMove={(event) => {
        const at = point(event)
        if (!at || pendingClick) return
        if (down && !dragging && Math.hypot(at.x - down.x, at.y - down.y) > 4) {
          dragging = true
          void live.input({ kind: "mousedown", ...down })
        }
        if (!dragging && (down || live.state()?.ownership !== "human")) return
        move = at
        if (!moving) void sendMove()
      }}
      onPointerUp={(event) => {
        const at = point(event)
        down = move = undefined
        if (at && dragging) void live.input({ kind: "mouseup", ...at })
        else if (at && event.button === 1) void live.input({ kind: "click", button: "middle", ...at })
      }}
      onPointerCancel={() => {
        if (dragging && down) void live.input({ kind: "mouseup", ...down })
        clearPointer()
      }}
      onClick={(event) => {
        if (!dragging) click(event)
        dragging = false
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        const at = point(event)
        if (at) void live.input({ kind: "click", button: "right", ...at })
      }}
    >
      <Show when={live.frame()} fallback={<span>{t(live.error() ? "browser.live.unavailable" : "browser.live.connecting")}</span>}>
        {(frame) => <img ref={image} data-ui="browser-live-frame" draggable={false}
          alt={t("browser.live.frame_alt", { url: frame().url })}
          src={`data:image/${frame().format};base64,${frame().dataBase64}`} />}
      </Show>
    </div>
  )
}

export function BrowserLiveChrome(props: { live: Dock; hasConversation: boolean }) {
  const live = props.live
  const status = () => live.error() ? "error" : live.frame() ? "connected" : "connecting"
  return (
    <>
      <Show when={live.state()}>
        {(state) => (
          <>
            <div class="browser-live-row browser-live-tabs" data-ui="browser-live-tabs">
              <For each={state().tabs}>
                {(tab) => (
                  <div class="browser-live-tab" data-ui="browser-live-tab" data-active={tab.active}>
                    <button type="button" title={tab.url} aria-pressed={tab.active} onClick={() => void live.select(tab.tabId)}>
                      {tab.title || (tab.url === "about:blank" ? t("right_dock.tab.new") : tab.url.replace(/^https?:\/\//, "").split("/")[0])}
                    </button>
                    <button type="button" data-ui="browser-live-tab-close" aria-label={t("browser_preview.live.close_tab", { title: tab.title || tab.url })}
                      onClick={() => void live.closeTab(tab.tabId)}><Icon name="close" size="compact" /></button>
                  </div>
                )}
              </For>
              <Button type="button" tone="neutral" variant="ghost" size="icon" data-ui="browser-live-new-tab"
                title={t("right_dock.tab.new")} aria-label={t("right_dock.tab.new")} onClick={() => void live.newTab()}>
                <Icon name="plus" size="compact" />
              </Button>
            </div>
            <div class="browser-live-row browser-live-status" data-state={status()}>
              <span role="status">{t(`browser_preview.live.${status()}`)}</span>
              <span class="browser-preview-viewport-bar__badge">{t(state().ownership === "agent" ? "browser_preview.live.agent" : "browser_preview.live.human")}</span>
              <Show when={props.hasConversation}>
                <Button type="button" tone="neutral" size="sm" variant="ghost" data-ui="browser-live-ownership-toggle" onClick={() => void live.ownership()}>
                  {t(state().ownership === "agent" ? "browser.live.takeover" : "browser.live.return")}
                </Button>
              </Show>
              <span class="browser-preview-viewport-bar__badge">{state().viewport.width} × {state().viewport.height}</span>
            </div>
          </>
        )}
      </Show>
      <Show when={live.error()}>
        {(error) => <div class="browser-live-row browser-live-feedback" role="alert">
          <span>{t("browser_preview.live.failure", { error: error() })}</span>
          <Show when={live.state()}>
            <Button type="button" tone="neutral" size="sm" variant="outline" onClick={live.reconnect}>{t("common.retry")}</Button>
          </Show>
        </div>}
      </Show>
      <Show when={live.capture()}>
        {(shot) => <div class="browser-live-row browser-live-shot" data-ui="browser-preview-screenshot-bar">
          <img alt={shot().filename} src={`data:image/png;base64,${shot().dataBase64}`} />
          <Button type="button" tone="neutral" variant="solid" size="sm" onClick={() => live.sendCapture(shot())}>
            {t("browser_preview.live.send")}
          </Button>
          <a download={shot().filename} href={`data:image/png;base64,${shot().dataBase64}`}>{t("browser_preview.live.download")}</a>
          <Button type="button" tone="neutral" variant="ghost" size="icon" aria-label={t("common.dismiss")} onClick={live.clearCapture}>
            <Icon name="close" size="compact" />
          </Button>
        </div>}
      </Show>
    </>
  )
}
