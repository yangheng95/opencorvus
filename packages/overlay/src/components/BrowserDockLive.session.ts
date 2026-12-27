import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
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
import { feedbackText, type LocalizedFeedback } from "../utils/i18n"
import { randomUUID } from "../utils/random-id"
import { createBrowserDevTools } from "./BrowserDevToolsDrawer"
import { createBrowserSessions, createBrowserLiveStream, type LiveTarget } from "../services/browser-live-stream"

type Connection = LiveTarget & { ownedLiveSession: boolean; mode: BrowserTargetMode }
type Viewport = BrowserTabs["viewport"]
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
  // another tab with the same URL, retires every queued input operation.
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
