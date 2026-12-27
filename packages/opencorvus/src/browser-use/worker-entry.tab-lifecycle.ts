import { awaitWithAbort } from "../util/abort"
import type { Page, CDPSession } from "playwright-core"
import type { ManagedSession, ExtensionSession, ManagedTab } from "./worker-entry.model"
import { sessionsById, ownerSessions } from "./worker-entry.registry"
import { BrowserUseError, BROWSER_RPC_TIMEOUT_MS } from "./protocol"
import { logStderr, writeMessage } from "./worker-entry.wire"
import { stopScreencast, tabViewport } from "./worker-entry.cast"
import { randomUUID } from "node:crypto"
import { invalidateSnapshot } from "./worker-entry.snap"
import { releaseOwnedBrowserResources, releaseViewport } from "./execution"

const identities = new WeakMap<Page, ReturnType<typeof readRealIdentity>>()

export async function extensionCommand(session: ManagedSession, method: "OpenCorvus.attachTab", tabId: number): Promise<{ targetId: string; tabId: number }>
export async function extensionCommand(session: ManagedSession, method: "OpenCorvus.detachTab", tabId: number): Promise<void>
export async function extensionCommand(
  session: ManagedSession,
  method: "OpenCorvus.attachTab" | "OpenCorvus.detachTab",
  tabId: number,
): Promise<{ targetId: string; tabId: number } | void> {
  const channel = await session.browser.newBrowserCDPSession() as ExtensionSession
  try {
    if (method === "OpenCorvus.attachTab") return await channel.send(method, { tabId })
    await channel.send(method, { tabId })
  } finally {
    await channel.detach().catch(() => {})
  }
}

// The relay holds the physical permit across all driver calls in one
// mutation. Closing the virtual client retires both waiters and holders.
export async function withMutation<T>(
  session: ManagedSession,
  tabId: number | undefined,
  signal: AbortSignal,
  run: () => Promise<T>,
) {
  signal.throwIfAborted()
  if (session.mode !== "extension" || tabId === undefined) return run()
  const channel = await session.browser.newBrowserCDPSession() as ExtensionSession
  const id = randomUUID()
  try {
    await awaitWithAbort(channel.send("OpenCorvus.beginMutation", { tabId, id }), signal)
    signal.throwIfAborted()
    return await run()
  } finally {
    try {
      if (session.browser.isConnected()) await channel.send("OpenCorvus.endMutation", { id })
    } finally {
      await channel.detach().catch(logStderr)
    }
  }
}

export function runPageOperation<T>(
  session: ManagedSession,
  tab: ManagedTab,
  signal: AbortSignal,
  mutation: boolean,
  run: () => Promise<T>,
) {
  return tab.operations.run(async () => {
    signal.throwIfAborted()
    requireTab(session, tab.tabId)
    const execute = async () => {
      requireTab(session, tab.tabId)
      signal.throwIfAborted()
      const retired = Promise.withResolvers<never>()
      let settlement: Promise<void> | undefined
      // Preserve cooperative cancellation receipts. A request already past
      // the host deadline gets one turn to report its completed prefix.
      // A stuck evaluation loses its owned page or its borrowed connection,
      // never the user's physical tab. Keep the permit until retirement.
      let timer: ReturnType<typeof setTimeout> | undefined
      const cancel = () => {
        timer = setTimeout(
          () => {
            settlement = (async () => {
              if (tab.ownsPage) {
                await tab.page.close()
                retireTab(session, tab, "operation_cancelled")
              } else {
                await closeSession(session, "operation_cancelled")
              }
              retired.reject(signal.reason)
            })().catch(async (error) => {
              // A failed page close cannot make the page reusable. Fence the
              // session and keep the cleanup handle available to its owner.
              try {
                await closeSession(session, "retirement_failed")
                retired.reject(signal.reason)
              } catch (cleanup) {
                retired.reject(new AggregateError([signal.reason, error, cleanup], "Page retirement failed"))
              }
            })
          },
          signal.reason instanceof BrowserUseError && signal.reason.code === "BROWSER_OPERATION_TIMEOUT"
            ? 0
            : BROWSER_RPC_TIMEOUT_MS,
        )
      }
      signal.addEventListener("abort", cancel, { once: true })
      try {
        return await Promise.race([run(), retired.promise])
      } catch (error) {
        if (settlement && signal.aborted && !(error instanceof AggregateError)) throw signal.reason
        throw error
      } finally {
        signal.removeEventListener("abort", cancel)
        clearTimeout(timer)
        await settlement
      }
    }
    return mutation ? withMutation(session, tab.browserTabId, signal, execute) : execute()
  }, signal)
}

// The page event, popup event and explicit attach can see the same Page.
// Resolve its immutable Chromium identity once, without guessing by URL.
export function realIdentity(page: Page) {
  const identity = identities.get(page)
  if (identity) return identity
  const pending = readRealIdentity(page)
  identities.set(page, pending)
  return pending
}

async function readRealIdentity(page: Page) {
  const channel = await page.context().newCDPSession(page)
  try {
    const { targetInfo } = await channel.send("Target.getTargetInfo")
    const tabId = Number(targetInfo.embedderData?.tabId)
    if (!Number.isInteger(tabId)) throw new Error("Missing real browser tab identity")
    const openerTabId = Number(targetInfo.embedderData?.openerTabId) || undefined
    return { targetId: targetInfo.targetId, tabId, openerTabId }
  } finally {
    await channel.detach().catch(() => {})
  }
}

export function retireTab(session: ManagedSession, tab: ManagedTab, reason: string) {
  if (session.tabs.get(tab.tabId) !== tab) return
  invalidateSnapshot(tab)
  tab.navigation++
  removeListeners(tab)
  if (reason === "renderer_crashed") {
    if (session.tabs.size === 1) {
      void closeSession(session, reason).catch(logStderr)
      return
    }
    // Transfer ownership before remove() can synchronously select another
    // tab or initiate session teardown. Keep failed releases for closeSession.
    const retiring = (session.pendingRetirements ??= new Map())
    const release = Promise.resolve().then(() => releaseTab(session, tab)).then(() => {
      retiring.delete(tab)
    })
    retiring.set(tab, release)
    void release.catch((error) => {
      logStderr(String(error))
      return closeSession(session, "crash_cleanup_failed")
    }).catch(logStderr)
  }
  if (session.tabs.remove(tab) === "empty") void closeSession(session, reason).catch(logStderr)
}

export function removeListeners(tab: ManagedTab) {
  for (const remove of tab.listeners.splice(0)) remove()
}

export function requireSession(ownerKey: string, sessionId: string, closing = false): ManagedSession {
  const session = sessionsById.get(sessionId)
  if (!session || session.ownerKey !== ownerKey || (session.cleanup && !closing)) {
    throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", `Browser session ${JSON.stringify(sessionId)} not found.`, {
      sessionId,
    })
  }
  session.lastActiveAt = Date.now()
  return session
}

export function requireTab(session: ManagedSession, tabId?: string): ManagedTab {
  const resolvedId = tabId ?? session.tabs.activeId
  const tab = resolvedId ? session.tabs.get(resolvedId) : undefined
  if (!tab || tab.page.isClosed?.()) {
    throw new BrowserUseError("BROWSER_TAB_NOT_FOUND", `Browser tab ${JSON.stringify(resolvedId)} is not available.`, {
      sessionId: session.sessionId,
      tabId: resolvedId,
    })
  }
  return tab
}

export function closeSession(session: ManagedSession, reason: string): Promise<void> {
  if (sessionsById.get(session.sessionId) !== session) return Promise.resolve()
  const cleanup = (session.cleanup ??= { reason, tabs: new Set(session.tabs.detachAll()) })
  if (cleanup.pending) return cleanup.pending
  cleanup.pending = Promise.resolve()
    .then(async () => {
      const failures: unknown[] = []
      session.disconnect?.()
      await stopScreencast(session).catch((error) => failures.push(error))
      const retiring = session.pendingRetirements
      for (const [tab, release] of retiring ?? []) {
        try {
          await release.catch(() => releaseTab(session, tab))
          retiring?.delete(tab)
        } catch (error) {
          failures.push(error)
        }
      }
      for (const tab of cleanup.tabs) {
        invalidateSnapshot(tab)
        removeListeners(tab)
        try {
          if (!tab.page.isClosed() && session.browser.isConnected()) await releaseTab(session, tab)
          cleanup.tabs.delete(tab)
        } catch (error) {
          failures.push(error)
        }
      }
      // Keep the transport usable for retrying failed tab releases.
      if (failures.length) throw new AggregateError(failures, "Browser tab cleanup failed")
      await releaseOwnedBrowserResources(session)
      sessionsById.delete(session.sessionId)
      const bucket = ownerSessions.get(session.ownerKey)
      bucket?.delete(session.sessionId)
      if (bucket?.size === 0) ownerSessions.delete(session.ownerKey)
      writeMessage({
        type: "event",
        event: "session.closed",
        payload: { ownerKey: session.ownerKey, sessionId: session.sessionId, reason: cleanup.reason },
      })
    })
    .finally(() => {
      cleanup.pending = undefined
    })
  return cleanup.pending
}

export async function closeOwner(ownerKey: string) {
  const ids = [...(ownerSessions.get(ownerKey) ?? [])]
  const results = await Promise.allSettled(
    ids.map(async (id) => {
      const session = sessionsById.get(id)
      if (session) await closeSession(session, "owner_disposed")
    }),
  )
  const failed = results.flatMap((result, index) =>
    result.status === "rejected" ? [{ sessionId: ids[index], reason: String(result.reason) }] : [],
  )
  if (failed.length) throw new BrowserUseError("BROWSER_WORKER_ERROR", "Browser cleanup incomplete", { failed })
  return { disposed_sessions: ids.length }
}

export async function releaseTab(session: ManagedSession, tab: ManagedTab) {
  await releaseViewport(tab.page)
  if (tab.ownsPage) await tab.page.close()
  else if (tab.browserTabId) await extensionCommand(session, "OpenCorvus.detachTab", tab.browserTabId)
}

export async function navigationHistory(session: ManagedSession, tab: ManagedTab, signal: AbortSignal) {
  const cast = session.screencast
  const shared = cast?.tab === tab ? cast.cdp : undefined
  let channel: CDPSession | undefined
  try {
    channel = shared ?? (await (tab.page as Page).context().newCDPSession(tab.page))
    signal.throwIfAborted()
    const { currentIndex, entries } = await awaitWithAbort(channel!.send("Page.getNavigationHistory"), signal)
    return { can_go_back: currentIndex > 0, can_go_forward: currentIndex + 1 < entries.length }
  } catch (error) {
    signal.throwIfAborted()
    throw new BrowserUseError("BROWSER_ACTION_FAILED", "Browser navigation history unavailable.", {
      capability: "navigation_history",
      reason: String(error),
    })
  } finally {
    if (!shared) await channel?.detach().catch(() => {})
  }
}

// Background renderers may be suspended. Target metadata comes from Chromium
// and is keyed by the page session, independent of URL collisions or tab order.
async function backgroundTitle(tab: ManagedTab, signal: AbortSignal) {
  const cached = tab.heading?.navigation === tab.navigation ? tab.heading.title : ""
  const channel = await tab.page.context().newCDPSession(tab.page).catch(() => undefined)
  if (!channel) return cached
  try {
    signal.throwIfAborted()
    const info = await awaitWithAbort(channel.send("Target.getTargetInfo"), signal)
    return info.targetInfo?.title ?? cached
  } catch {
    signal.throwIfAborted()
    return cached
  } finally {
    await channel.detach().catch(() => {})
  }
}

export async function tabList(session: ManagedSession, signal: AbortSignal) {
  return session.tabs.readCurrent(signal, async (selection_revision) => {
    const selected = requireTab(session)
    const pages = [...session.tabs.values()]
    const [tabs, viewport, history] = await Promise.all([
      Promise.all(
        pages.map(async (tab) => ({
          tab_id: tab.tabId,
          ...(tab.browserTabId && { browser_tab_id: tab.browserTabId }),
          ...(tab.openerTabId ? { opener_tab_id: tab.openerTabId } : {}),
          active: tab === selected,
          url: String(tab.page.url()),
          title: tab === selected ? await awaitWithAbort(tab.page.title(), signal) : await backgroundTitle(tab, signal),
          has_snapshot: Boolean(tab.latestSnapshotId),
        })),
      ),
      tabViewport(selected),
      navigationHistory(session, selected, signal),
    ])
    signal.throwIfAborted()
    const active = tabs.find((tab) => tab.active)!
    return {
      session_id: session.sessionId,
      mode: session.mode,
      active_tab_id: selected.tabId,
      selection_revision,
      tabs,
      viewport,
      url: active.url,
      title: active.title,
      ...history,
    }
  })
}
