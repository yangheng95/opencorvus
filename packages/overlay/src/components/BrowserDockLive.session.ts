import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { ProjectDirectoryRequiredError } from "../services/api-state"
import { createConversationSession } from "../services/conversation-session"
import { requestWorkspaceSelection } from "../services/workspace"
import {
  attachBrowserTab, captureBrowserScreenshot, closeBrowserSession, closeBrowserTab, createBrowserTab, evalBrowserExpression,
  listBrowserSessions, listBrowserTabs, openBrowserSession, returnBrowserControl, selectBrowserTab, sendBrowserInput,
  setBrowserViewport, takeOverBrowser, type BrowserOperatorInputAction,
  type BrowserScreenshot, type BrowserTabs,
} from "../services/browser"
import { formatBrowserScreenshotForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import { browserDockOpenInput, browserDockScopeTransition, browserLiveFailureSummaryKey } from "../utils/browser-dock"
import { feedbackText, type LocalizedFeedback } from "../utils/i18n"
import { createBrowserDevTools } from "./BrowserDevToolsDrawer"
import type { BrowserPreviewPanelProps } from "./BrowserPreviewPanel.contract"
import { createBrowserSessions, createBrowserLiveStream, type LiveTarget } from "../services/browser-live-stream"

type Connection = LiveTarget & { ownedLiveSession: boolean; mode: BrowserTargetMode }
type Viewport = BrowserTabs["viewport"]
export type BrowserTargetMode = "isolated" | "extension" | "remote_debugging"
export type BrowserLiveFailureKind = "reload" | "navigate" | "connection" | "action"
type LiveFailure = {
  kind: BrowserLiveFailureKind | "mission-draft"
  url?: string
  summary: string | LocalizedFeedback
  detail?: string
}

type OpenRequest = { mode: BrowserTargetMode; url?: string; viewport?: Viewport; browserTabId?: number }
type OpenScope = Parameters<typeof browserDockScopeTransition>[0]

function browserFailureDetail(cause: unknown): string {
  if (cause instanceof ApiError) {
    return cause.requestID ? `${cause.summary}\nx-opencorvus-request-id: ${cause.requestID}` : cause.summary
  }
  return cause instanceof Error ? cause.message : String(cause)
}

export function admitBrowserOpen(request: OpenRequest, origin: OpenScope, generation: number) {
  const snapshot = { ...request, viewport: request.viewport && { ...request.viewport } }
  let sessionID = origin.sessionID
  return {
    get sessionID() { return sessionID },
    bindSession(id: string) { sessionID = id },
    input: () => browserDockOpenInput({ ...snapshot, sessionID }),
    retry(scope: OpenScope, currentGeneration: number) {
      if (generation !== currentGeneration || !isApiAuthorityCurrent(origin.authority)) return
      if (browserDockScopeTransition(origin, scope, sessionID, undefined) === "keep") return snapshot
    },
  }
}

export function createDockBrowser(props: {
  active: () => boolean
  conversationDraft: BrowserPreviewPanelProps["conversationDraft"]
  sessionID: () => string | undefined
  directory: () => string
  targetMode: () => BrowserTargetMode
  onExtensionActivity?: () => void
}) {
  const scope = createMemo(() => ({
    sessionID: props.sessionID() ?? "", directory: props.directory().trim(), authority: captureApiAuthority(),
  }))
  const sessions = createBrowserSessions(() => props.active() && props.directory() ? props.sessionID() || "" : "", props.directory)
  const [connection, setConnection] = createSignal<Connection>()
  const [state, setState] = createSignal<BrowserTabs>()
  const [capture, setCapture] = createSignal<BrowserScreenshot>()
  const [failure, setFailure] = createSignal<LiveFailure | undefined>()
  const failureSummary = () => {
    const currentFailure = failure()
    return currentFailure ? feedbackText(currentFailure.summary) : ""
  }
  const failureDetail = () => failure()?.detail
  const failureKind = () => failure()?.kind
  const error = () => {
    const currentFailure = failure()
    if (!currentFailure) return ""
    return currentFailure.detail || feedbackText(currentFailure.summary)
  }
  const setError = (value: string | LocalizedFeedback, kind: BrowserLiveFailureKind = "connection", url?: string) => {
    if (!value) {
      setFailure(undefined)
      return
    }
    if (typeof value === "string") {
      setFailure({ kind, url, summary: { key: "browser_preview.live.error" }, detail: value })
      return
    }
    setFailure({ kind, url, summary: value })
  }
  const [openingMode, setOpeningMode] = createSignal<BrowserTargetMode>()
  const opening = () => openingMode() !== undefined
  const activeMode = () => connection()?.mode ?? openingMode()
  const [switchingOwnership, setSwitchingOwnership] = createSignal(false)
  const [retry, setRetry] = createSignal(0)
  const [frameNavigation, setFrameNavigation] = createSignal<number | undefined>()
  const current = createMemo(() => state()?.tabs.find((item) => item.active))
  const agent = createMemo(() => {
    if (opening()) return
    const activeID = connection()?.browserSessionID
    const candidates = sessions.items().filter((item) => item.ownership === "agent" && item.sessionId !== activeID)
    return candidates.find((item) => item.mode === props.targetMode()) ?? candidates[0]
  })
  let generation = 0
  let tail = Promise.resolve()
  let openAbort: AbortController | undefined
  let openIntent: ReturnType<typeof admitBrowserOpen> | undefined
  function disconnect(close = true) {
    generation++
    openIntent = undefined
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
      setFailure(undefined)
      setFrameNavigation(undefined)
    })
    // Preserve the queue across generations. An in-flight open must close
    // its late receipt, and a current lease must detach before the next open.
    if (close && old?.ownedLiveSession) {
      const id = generation
      tail = tail.then(async () => {
        try {
          await closeBrowserSession(old)
        } catch (cause) {
          if (generation === id && inProject(old)) report(cause, "connection")
        } finally {
          if (generation === id && inProject(old)) afterClose?.()
        }
      })
    } else if (old && inProject(old)) afterClose?.()
  }
  createEffect(on(scope, (next, previous) => {
    if (previous && browserDockScopeTransition(previous, next, openIntent?.sessionID, connection()) === "disconnect") disconnect()
  }))
  onCleanup(disconnect)

  function report(cause: unknown, kind: BrowserLiveFailureKind = "connection", url?: string) {
    if (cause instanceof ProjectDirectoryRequiredError) {
      setFailure({ kind, url, summary: { key: "browser_preview.live.project_required" } })
      return
    }
    const detail = browserFailureDetail(cause)
    setFailure({ kind, url, summary: { key: browserLiveFailureSummaryKey(kind) }, detail })
  }

  // Keep transport ordering even when a wheel burst, a key chord and a tab
  // switch arrive before the first fetch resolves. Retired work cannot write.
  function inProject(owner: Pick<LiveTarget, "directory" | "authority">) {
    return isApiAuthorityCurrent(owner.authority) && owner.directory === props.directory().trim()
  }
  function enqueue(
    work: (valid: () => boolean) => Promise<void>,
    failureContext?: { kind: BrowserLiveFailureKind; url?: string },
  ) {
    const id = generation
    const owner = untrack(scope)
    const valid = () => generation === id && inProject(owner)
    tail = tail.then(async () => {
      if (!valid()) return
      try {
        await work(valid)
      } catch (cause) {
        if (valid()) report(cause, failureContext?.kind ?? "connection", failureContext?.url)
      }
    })
    return tail
  }

  function update(next: BrowserTabs, options?: { clearFailure?: boolean }) {
    batch(() => {
      setState(next)
      if (options?.clearFailure !== false) setFailure(undefined)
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
      // Passive background tab sync (stream frame / session list refresh) must preserve any active
      // navigation, reload, or operator-action error; explicit user tab actions settle the banner.
      update(result, { clearFailure: Boolean(operation) })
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
    return open({ mode: props.targetMode(), url, viewport, browserTabId })
  }

  function retryOpen() {
    if (connection()) return recover()
    const request = openIntent?.retry(scope(), generation)
    if (request && !opening()) return open(request)
    return Promise.resolve()
  }

  function open(request: OpenRequest) {
    const origin = scope()
    const intent = admitBrowserOpen(request, origin, generation)
    openIntent = intent
    const { mode: targetMode, url } = request
    if (!origin.directory.trim()) {
      setError({ key: "browser_preview.live.project_required" }, "connection")
      return Promise.resolve()
    }
    setOpeningMode(targetMode)
    setFailure(undefined)
    return enqueue(async (valid) => {
      const controller = new AbortController()
      openAbort = controller
      try {
        let sessionID = origin.sessionID
        if (!sessionID) {
          const draft = props.conversationDraft()
          if (!draft) {
            setFailure({ kind: "mission-draft", url, summary: { key: "browser_preview.live.mission_draft" } })
            return
          }
          const admission = await requestWorkspaceSelection("project-launch")
          if (!valid() || admission.kind === "unchanged") return
          sessionID = await createConversationSession({
            authority: origin.authority,
            selectionEpoch: admission.epoch,
            directory: origin.directory,
            ...draft,
            signal: controller.signal,
            onSessionCreated: (createdID) => {
              if (valid()) intent.bindSession(createdID)
            },
          })
          if (!valid()) return
        }
        intent.bindSession(sessionID)
        const openInput = intent.input()
        const result = await openBrowserSession(openInput, origin.authority, origin.directory, controller.signal)
        const target = { ...origin, sessionID, browserSessionID: result.sessionId, ownedLiveSession: true, mode: targetMode }
        if (!valid()) {
          await closeBrowserSession(target)
          return
        }
        batch(() => {
          openIntent = undefined
          update(result)
          setConnection(target)
        })
      } finally {
        if (openAbort === controller) openAbort = undefined
        if (valid()) setOpeningMode(undefined)
        if (valid() && targetMode === "extension") props.onExtensionActivity?.()
      }
    }, { kind: "connection", url })
  }

  function openRealBrowser(options: { url?: string; browserTabId?: number; viewport?: Viewport } = {}) {
    if (props.targetMode() === "extension" || props.targetMode() === "remote_debugging") {
      if (connection() || opening()) {
        if (options.browserTabId === undefined) return navigate(options.url, options.viewport)
        disconnect()
      }
      return open({ ...options, mode: options.browserTabId === undefined ? props.targetMode() : "extension" })
    }
  }

  function attachRealTab(browserTabId: number) {
    return tabs((target) => attachBrowserTab(target, { browserTabId }))
  }

  function input(action: BrowserOperatorInputAction, tabId = state()?.tabId, owner?: ReturnType<typeof frameDocument>) {
    const navigation = action.kind === "navigate" || action.kind === "back" ||
      action.kind === "forward" || action.kind === "reload"
    if (navigation) retireFrame()
    const failureContext: { kind: BrowserLiveFailureKind; url?: string } =
      action.kind === "reload"
        ? { kind: "reload" }
        : action.kind === "navigate"
          ? { kind: "navigate", url: action.url }
          : { kind: "action" }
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
          active.canGoBack === canGoBack && active.canGoForward === canGoForward) {
        if (navigation) setFailure(undefined)
        return
      }
      update({ ...active, canGoBack, canGoForward, ownership,
        tabs: active.tabs.map((tab) => tab.active ? { ...tab, url, title } : tab) })
    }, failureContext)
  }

  function changeViewport(viewport: Viewport | { reset: true }) {
    const tabId = state()?.tabId
    return enqueue(async (valid) => {
      const target = connection()
      const active = state()
      if (!target || !active || active.tabId !== tabId) return
      const result = await setBrowserViewport(target, { tabId, ...viewport })
      // Viewport receipts adjust dimensions only; preserve any active navigation or reload failure.
      if (valid()) update({ ...active, viewport: result.viewport, ownership: result.ownership }, { clearFailure: false })
    }, { kind: "action" })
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
    navigation: frameNavigation,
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
            complete(browserFailureDetail(cause), false)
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
  const { frame, ready } = createBrowserLiveStream(() => {
    retry()
    const target = connection()
    return props.active() && target && inProject(target) ? target : undefined
  }, {
    ready(ownership) {
      if (failure()?.kind === "connection") setFailure(undefined)
      sessions.update(ownership)
    },
    frame(next) {
      const target = connection()
      if (!target) return
      if (next.tabId === state()?.tabId && next.url === current()?.url) {
        setFrameNavigation(next.navigation)
      }
      if (refreshing === target) return
      if (failure()?.kind === "connection") setFailure(undefined)
      if (next.tabId === state()?.tabId && next.url === current()?.url && next.title === current()?.title &&
          next.width === state()?.viewport.width && next.height === state()?.viewport.height) return
      refreshing = target
      void tabs().finally(() => { if (refreshing === target) refreshing = undefined })
    },
    error: (cause) => report(cause, "connection"),
    timeout() {
      const target = connection()
      if (!target) return
      if (!failure()) {
        setFailure({ kind: "connection", summary: { key: "browser.live.unavailable" } })
      }
    },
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
  const frameDocument = createMemo<{ target: Connection; tabId: string; url: string; navigation?: number } | undefined>(previous => {
    const target = connection()
    const image = frame()
    if (navigating() || !target || !image || image === retiredFrame() || image.sessionId !== target.browserSessionID ||
        image.tabId !== state()?.tabId || image.url !== current()?.url || !props.active()) return
    if (
      previous?.target === target &&
      previous.tabId === image.tabId &&
      previous.url === image.url &&
      previous.navigation === image.navigation
    ) return previous
    return { target, tabId: image.tabId, url: image.url, navigation: image.navigation }
  })

  const reconnect = () => {
    setFailure(undefined)
    void tabs()
    setRetry((value) => value + 1)
  }

  const recover = () => {
    const currentFailure = untrack(failure)
    if (currentFailure?.kind === "reload") {
      return input({ kind: "reload" })
    }
    if (currentFailure?.kind === "navigate" && currentFailure.url) {
      return input({ kind: "navigate", url: currentFailure.url })
    }
    reconnect()
    return Promise.resolve()
  }

  return {
    activeMode, state, current, ready, frame, frameDocument, agent, opening, switchingOwnership, error, failureSummary,
    failureDetail, failureKind, capture, attach, navigate, retryOpen, openRealBrowser, attachRealTab,
    disconnect, input, ownership, screenshot, devtools,
    refreshRealTabs: props.onExtensionActivity,
    resize: (viewport: Viewport) => changeViewport(viewport),
    resetViewport: () => changeViewport({ reset: true }),
    owned: () => connection()?.ownedLiveSession === true,
    connectedSessionID: () => connection()?.browserSessionID,
    belongsToConversation: () => Boolean(props.sessionID() && connection()?.sessionID === props.sessionID()),
    clearCapture: () => setCapture(undefined),
    sendCapture: (shot: BrowserScreenshot) => {
      if (sendContextToChat(formatBrowserScreenshotForChat(shot))) setCapture(undefined)
      else setError({ key: "browser_preview.live.chat_unavailable" }, "action")
    },
    reconnect,
    recover,
    select: (id: string) => tabs((target) => selectBrowserTab(target, id)),
    closeTab: (id: string, onFinalClose?: () => void) => tabs(target => closeBrowserTab(target, id), onFinalClose),
    newTab: () => tabs((target) => createBrowserTab(target)),
  }
}
