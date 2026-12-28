import { createEffect, createMemo, createResource, createSignal, onCleanup } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api-state"
import { listBrowserSessions, openBrowserScreencastStream, type BrowserOwnership,
  type BrowserScreencastFrame, type BrowserTarget } from "./browser"
import { activeProjectDirectory } from "./project-directory"
import { listenCompletedConversationTools } from "./subagent-conversation"
import { listenNativeControlChanges } from "./native-control-events"

export function createBrowserSessions(sessionID: () => string, directory: () => string = activeProjectDirectory) {
  const scope = createMemo(() => {
    const id = sessionID()
    if (!id) return
    const dir = directory().trim()
    return dir ? { id, authority: captureApiAuthority(), directory: dir } : undefined
  })
  const [sessions, { refetch, mutate }] = createResource(scope, async (key) => {
    try {
      const items = await listBrowserSessions(key.id, key.authority, key.directory)
      return { key, items: items.filter(item => item.ownerSessionID === key.id), error: undefined }
    } catch (error) {
      return { key, items: [], error }
    }
  })
  const result = createMemo(() => {
    const data = sessions()
    return data?.key === scope() ? data : undefined
  })
  const items = createMemo(() => result()?.items ?? [])
  createEffect(() => {
    const key = scope()
    if (!key) return
    onCleanup(listenNativeControlChanges({ sessionID: key.id, authority: key.authority, directory: key.directory }, { kind: "browser", refresh: refetch }))
    onCleanup(listenCompletedConversationTools(
      key.id, ["browser_session", "browser_act", "browser_observe", "browser_eval"], refetch,
    ))
  })
  function update(state: BrowserOwnership) {
    mutate((current) => current && current.key === scope() && current.key.id === state.ownerSessionID
      ? { ...current, items: current.items.map((item) => item.sessionId === state.sessionId ? state : item) }
      : current)
  }
  return { scope, items, refetch, update, loading: () => sessions.loading, error: () => result()?.error }
}

export type LiveTarget = BrowserTarget & { authority: ApiAuthority; directory: string }

export function ownsBrowserTarget(target: LiveTarget, current: LiveTarget | undefined) {
  return !!current && isApiAuthorityCurrent(target.authority) && current.authority.revision === target.authority.revision &&
    current.directory === target.directory && current.sessionID === target.sessionID &&
    current.browserSessionID === target.browserSessionID
}

export function readBrowserLiveStream(
  target: LiveTarget,
  current: () => LiveTarget | undefined,
  handlers: {
    ready: (ownership: BrowserOwnership) => void
    frame: (value: BrowserScreencastFrame) => void
    error: (error: Error) => void
    close: (failed: boolean) => void
  },
) {
  let disposed = false
  let failed = false
  const owns = () => !disposed && ownsBrowserTarget(target, current())
  if (!owns()) return () => {}
  const stream = openBrowserScreencastStream(target, {
    onReady(ownership) {
      if (owns()) handlers.ready(ownership)
    },
    onFrame(frame) {
      if (!owns() || frame.sessionId !== target.browserSessionID) return
      failed = false
      handlers.frame(frame)
    },
    onError(error) {
      if (!owns()) return
      failed = true
      handlers.error(error)
    },
    onClose() {
      if (!owns()) return
      disposed = true
      handlers.close(failed)
    },
  })
  return () => {
    disposed = true
    stream.close("consumer-dispose")
  }
}

export const BROWSER_LIVE_FIRST_FRAME_TIMEOUT_MS = 15_000

export function createBrowserLiveStream(
  source: () => LiveTarget | undefined,
  events: {
    ready?: (ownership: BrowserOwnership) => void
    frame?: (frame: BrowserScreencastFrame, target: LiveTarget) => void
    error?: (cause: Error) => void
    timeout?: (target: LiveTarget) => void
    close: (target: LiveTarget, failed: boolean) => void
  },
  options?: { firstFrameTimeoutMs?: number },
) {
  const [ready, setReady] = createSignal<BrowserOwnership>()
  const [frame, setFrame] = createSignal<BrowserScreencastFrame>()
  const [error, setError] = createSignal<Error>()
  createEffect(() => {
    const target = source()
    setReady(undefined)
    setFrame(undefined)
    setError(undefined)
    if (!target || !isApiAuthorityCurrent(target.authority)) return
    let settled = false
    const timeoutMs = options?.firstFrameTimeoutMs ?? BROWSER_LIVE_FIRST_FRAME_TIMEOUT_MS
    let firstFrameTimer: ReturnType<typeof setTimeout> | undefined
    const clearTimer = () => {
      if (firstFrameTimer !== undefined) {
        clearTimeout(firstFrameTimer)
        firstFrameTimer = undefined
      }
    }
    if (timeoutMs > 0) {
      firstFrameTimer = setTimeout(() => {
        firstFrameTimer = undefined
        if (settled || !ownsBrowserTarget(target, source())) return
        settled = true
        dispose()
        setReady(undefined)
        setError(new Error("Timed out waiting for the first browser frame"))
        events.timeout?.(target)
      }, timeoutMs)
    }
    const dispose = readBrowserLiveStream(target, source, {
      ready(ownership) {
        setReady(ownership)
        events.ready?.(ownership)
      },
      frame(next) {
        settled = true
        clearTimer()
        setError(undefined)
        setFrame(next)
        events.frame?.(next, target)
      },
      error(cause) {
        settled = true
        clearTimer()
        setReady(undefined)
        setFrame(undefined)
        setError(cause)
        events.error?.(cause)
      },
      close(failed) {
        settled = true
        clearTimer()
        setReady(undefined)
        setFrame(undefined)
        events.close(target, failed)
      },
    })
    onCleanup(() => {
      settled = true
      clearTimer()
      dispose()
      setReady(undefined)
      setFrame(undefined)
    })
  })
  return { ready, frame, error }
}
