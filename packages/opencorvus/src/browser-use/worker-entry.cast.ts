import type { ManagedSession, ManagedTab, Screencast } from "./worker-entry.model"
import { sessionsById } from "./worker-entry.registry"
import { writeMessage, logStderr } from "./worker-entry.wire"
import { configureTabViewport } from "./execution"
import { BrowserUseError } from "./protocol"

// The page may switch or close without a session RPC. An asynchronous
// title lookup must never publish an older selection or navigation.
function publishSelectedPage(session: ManagedSession, tab: ManagedTab): void {
  const revision = session.tabs.revision
  const navigation = tab.navigation
  const current = () =>
    sessionsById.get(session.sessionId) === session &&
    !session.cleanup &&
    session.tabs.revision === revision &&
    session.tabs.activeId === tab.tabId &&
    tab.navigation === navigation &&
    !tab.page.isClosed()
  if (!current()) return
  void tab.page
    .title()
    .then((title: string) => {
      if (!current()) return
      tab.heading = { navigation, title }
      writeMessage({
        type: "event",
        event: "session.active_tab",
        payload: { sessionId: session.sessionId, ownerKey: session.ownerKey, revision, title, url: tab.page.url() },
      })
    })
    .catch((error: unknown) => {
      if (current()) logStderr(`Selected page title unavailable: ${String(error)}`)
    })
}

function activateTab(session: ManagedSession, tab: ManagedTab): void {
  publishSelectedPage(session, tab)
  if (!session.screencast || session.screencast.tab === tab) return
  // A live view failure must not fail the tool action that selected the tab.
  const occurrence = session.screencast.occurrence
  void startScreencast(session, tab, occurrence).catch(() => {
    if (session.screencast && session.screencast.occurrence !== occurrence) return
    writeMessage({ type: "event", event: "screencast.closed", occurrence, payload: { sessionId: session.sessionId } })
  })
}

async function stopScreencast(session: ManagedSession, occurrence?: string): Promise<void> {
  const current = session.screencast
  if (!current || (occurrence !== undefined && current.occurrence !== occurrence)) return
  session.screencast = undefined
  clearTimeout(current.timer)
  if (current.cdp) {
    await current.cdp.send("Page.stopScreencast").catch(() => {})
    await current.cdp.detach().catch(() => {})
  }
}

async function startScreencast(session: ManagedSession, tab: ManagedTab, occurrence: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const stopped = stopScreencast(session)
  const cast: Screencast = { tab, occurrence }
  session.screencast = cast
  let stopping: Promise<void> | undefined
  const cancel = () => {
    if (session.screencast === cast) stopping = stopScreencast(session, occurrence)
  }
  signal?.addEventListener("abort", cancel, { once: true })
  try {
    await stopped
    signal?.throwIfAborted()
    if (session.screencast !== cast) return
    const cdp = await tab.page.context().newCDPSession(tab.page)
    if (session.screencast !== cast) {
      await cdp.detach().catch(() => {})
      return
    }
    cast.cdp = cdp
    if (tab.heading?.navigation !== tab.navigation) publishSelectedPage(session, tab)
    cdp.on("Target.targetInfoChanged", ({ targetInfo }) => {
      if (session.screencast !== cast || targetInfo.targetId !== tab.chromium?.page ||
          targetInfo.url !== tab.page.url()) return
      tab.heading = { navigation: tab.navigation, title: targetInfo.title }
    })
    const viewport = await tabViewport(tab)
    if (session.screencast !== cast) return
    type Frame = { data: string; metadata?: { deviceWidth?: number; deviceHeight?: number } }
    let latest: { frame: Frame; navigation: number } | undefined
    let lastSent = 0
    cast.onNavigate = () => {
      latest = undefined
      clearTimeout(cast.timer)
      cast.timer = undefined
    }
    // Coalesce bursts, but always publish the last change of a now-static page.
    // Drop any buffered frame captured before a main-frame navigation so pixels
    // are never tagged with the new document's URL and title.
    const flush = () => {
      cast.timer = undefined
      if (!latest || session.screencast !== cast) return
      const entry = latest
      latest = undefined
      if (entry.navigation !== tab.navigation) return
      const frame = entry.frame
      lastSent = Date.now()
      writeMessage({
        type: "event",
        event: "screencast.frame",
        occurrence,
        payload: {
          sessionId: session.sessionId,
          tabId: tab.tabId,
          mimeType: "image/jpeg",
          dataBase64: frame.data,
          width: frame.metadata?.deviceWidth ?? viewport.width,
          height: frame.metadata?.deviceHeight ?? viewport.height,
          url: tab.page.url(),
          title: tab.heading?.navigation === tab.navigation ? tab.heading.title : "",
          timestamp: lastSent,
          navigation: entry.navigation,
        },
      })
    }
    cdp.on("Page.screencastFrame", (frame: Frame & { sessionId: number }) => {
      void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {})
      if (session.screencast !== cast) return
      latest = { frame, navigation: tab.navigation }
      if (cast.timer) return
      const delay = lastSent + 75 - Date.now()
      if (delay > 0) cast.timer = setTimeout(flush, delay)
      else flush()
    })
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 75,
      everyNthFrame: 1,
      maxWidth: Math.min(Math.max(viewport.width, 320), 1920),
      maxHeight: Math.min(Math.max(viewport.height, 240), 1200),
    })
    // A static target may never generate a compositor update. Never replace
    // a newer frame or resurrect a cast retired during the capture.
    if (!lastSent && session.screencast === cast) {
      const stillNavigation = tab.navigation
      const still = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 75 })
      if (!lastSent && session.screencast === cast && tab.navigation === stillNavigation) {
        latest = { frame: still, navigation: stillNavigation }
        flush()
      }
    }
  } catch (error) {
    if (session.screencast !== cast) return
    await stopScreencast(session, occurrence)
    throw error
  } finally {
    signal?.removeEventListener("abort", cancel)
    if (stopping) await stopping
    signal?.throwIfAborted()
  }
}

async function tabViewport(tab: ManagedTab) {
  const viewport = await configureTabViewport(tab.page, { required: false })
  if (!viewport) throw new BrowserUseError("BROWSER_WORKER_ERROR", "Cannot read browser viewport.")
  tab.viewport = viewport
  return tab.viewport
}

export { publishSelectedPage, stopScreencast, tabViewport, startScreencast, activateTab }
