import { createContext, createEffect, createMemo, createResource, createSignal, For, type JSX, onCleanup, Show, useContext } from "solid-js"
import { captureApiAuthority } from "../services/api-state"
import { Popover } from "./ui/Popover"
import { Icon } from "./ui/Icon"
import {
  listBrowserSessions,
  openBrowserScreencastStream,
  returnBrowserControl,
  takeOverBrowser,
  type BrowserOwnership,
  type BrowserScreencastFrame,
} from "../services/browser"
import { listenCompletedConversationTools } from "../services/subagent-conversation"
import { listenNativeControlChanges } from "../services/native-control-events"
import { t } from "../utils/i18n"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface BrowserLiveViewProps {
  sessionID: string
  browserSessionID: string
  mode?: string
  url?: string
}

export function createBrowserSessions(sessionID: () => string, directory?: () => string) {
  const scope = createMemo(() => {
    const id = sessionID()
    return id ? { id, authority: captureApiAuthority(), directory: directory?.() } : undefined
  })
  const [sessions, { refetch, mutate }] = createResource(scope, async (key) => ({
    key,
    items: (await listBrowserSessions(key.id, key.authority, key.directory)).filter((item) => item.ownerSessionID === key.id),
  }))
  const items = createMemo(() => {
    const result = sessions.error ? undefined : sessions()
    return result && result.key === scope() ? result.items : []
  })
  createEffect(() => {
    const key = scope()
    if (!key) return
    onCleanup(listenCompletedConversationTools(
      key.id, ["browser_session", "browser_act", "browser_observe", "browser_eval"], refetch,
    ))
  })
  function update(state: BrowserOwnership) {
    mutate((current) => current && current.key === scope() && current.key.id === state.ownerSessionID
      ? { ...current, items: current.items.map((item) => item.sessionId === state.sessionId ? state : item) }
      : current)
  }
  return { scope, items, refetch, update, loading: () => sessions.loading, error: () => sessions.error }
}

const BrowserSessions = createContext<ReturnType<typeof createBrowserSessions>>()

export function BrowserSessionScope(props: { sessionID: string; children: JSX.Element }) {
  const sessions = createBrowserSessions(() => props.sessionID)
  return <BrowserSessions.Provider value={sessions}>{props.children}</BrowserSessions.Provider>
}

export function BrowserSessionMenu() {
  const sessions = useContext(BrowserSessions)!
  const ids = createMemo(() => sessions.items().map((item) => item.sessionId))
  return (
    <Show when={ids().length ? sessions.scope() : undefined} keyed>
      {(key) => (
        <Popover.Root placement="bottom-end" gutter={8} fitViewport
          onOpenChange={(open) => { if (open) void sessions.refetch() }}>
          <Popover.Trigger as={Button} variant="ghost" size="sm" tone="neutral" type="button"
            aria-label={t("browser.live.controls")} title={t("browser.live.controls")}>
            <Icon name="web-search" size="medium" />
            {t("browser.live.browser")}
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content class="browser-session-menu" aria-label={t("browser.live.controls")}>
              <For each={ids()}>
                {(id) => <BrowserLiveViewSurface sessionID={key.id} browserSessionID={id} />}
              </For>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </Show>
  )
}

export function BrowserLiveViewSurface(props: BrowserLiveViewProps) {
  const shared = useContext(BrowserSessions)
  // Nested conversations have their own browser identities.
  const local = createBrowserSessions(() => shared?.scope()?.id === props.sessionID ? "" : props.sessionID)
  const sessions = () => shared?.scope()?.id === props.sessionID ? shared : local
  const ownership = createMemo(() => sessions().items().find((item) => item.sessionId === props.browserSessionID))
  const refetch = () => sessions().refetch()
  const sessionActive = createMemo(() => Boolean(ownership()))
  createEffect(() => {
    if (!sessionActive()) return
    onCleanup(listenNativeControlChanges(props.sessionID, { kind: "browser", refresh: sessions().refetch }))
  })
  const [operation, setOperation] = createSignal<"takeover" | "return">()
  const [operationError, setOperationError] = createSignal("")
  const [liveEnabled, setLiveEnabled] = createSignal(false)
  const [streamState, setStreamState] = createSignal<"idle" | "connecting" | "streaming" | "error">("idle")
  const [streamError, setStreamError] = createSignal("")
  const [latestFrame, setLatestFrame] = createSignal<BrowserScreencastFrame | null>(null)

  createEffect(() => {
    const enabled = liveEnabled() && sessionActive()
    const id = props.browserSessionID
    setLatestFrame(null)
    if (!enabled || !id) {
      setStreamState("idle")
      return
    }
    setStreamState("connecting")
    setStreamError("")
    let disposed = false
    let failed = false
    const handle = openBrowserScreencastStream({ sessionID: props.sessionID, browserSessionID: id }, {
      onFrame: (frame) => {
        if (disposed) return
        setStreamState("streaming")
        setLatestFrame(frame)
      },
      onError: (err) => {
        if (disposed) return
        failed = true
        setLatestFrame(null)
        setStreamState("error")
        setStreamError(errorMessage(err))
      },
      onClose: () => {
        if (disposed || failed) return
        setLiveEnabled(false)
        void refetch()
      },
    })
    onCleanup(() => {
      disposed = true
      handle.close("consumer-dispose")
    })
  })

  async function run(kind: "takeover" | "return", action: () => Promise<BrowserOwnership>) {
    const origin = sessions()
    const key = origin.scope()
    setOperation(kind)
    setOperationError("")
    try {
      const updated = await action()
      if (key === origin.scope()) origin.update(updated)
    } catch (error) {
      setOperationError(errorMessage(error))
    } finally {
      setOperation()
    }
  }

  const currentMode = () => ownership()?.mode ?? props.mode ?? "isolated"
  const currentUrl = () => latestFrame()?.url || ownership()?.url || props.url || ""
  const currentTitle = () => latestFrame()?.title || ownership()?.title || ""
  const modeLabel = () => {
    switch (currentMode()) {
      case "extension":
        return t("automation.browser.mode.extension")
      case "attached_chrome":
        return t("automation.browser.mode.attached_chrome")
      case "cdp_endpoint":
        return t("automation.browser.mode.cdp_endpoint")
      default:
        return t("automation.browser.mode.isolated")
    }
  }

  return (
    <section class="browser-live-surface" data-ui="browser-live-surface">
      <div class="browser-live-surface__header">
        <div class="browser-live-surface__identity">
          <div>
            <span>{t("browser.live.session")}</span>
            <strong>{props.browserSessionID}</strong>
          </div>
          <div>
            <span>{t("browser.live.mode")}</span>
            <strong>{modeLabel()}</strong>
          </div>
        </div>
        <div class="browser-live-surface__badges">
          <Badge tone={ownership()?.ownership === "human" ? "warn" : sessionActive() ? "accent" : "muted"}>
            {sessions().loading()
              ? t("browser.live.loading")
              : sessions().error()
                ? t("browser.live.unavailable")
                : !sessionActive()
                  ? t("browser.live.closed")
                  : ownership()?.ownership === "human"
                    ? t("browser.live.human_owned")
                    : t("browser.live.agent_owned")}
          </Badge>
        </div>
      </div>

      <Show when={currentUrl() || currentTitle()}>
        <div class="browser-live-surface__page">
          <Show when={currentTitle()}>
            <div class="browser-live-surface__page-title">{currentTitle()}</div>
          </Show>
          <Show when={currentUrl()}>
            <div class="browser-live-surface__page-url">{currentUrl()}</div>
          </Show>
        </div>
      </Show>

      <div class="browser-live-surface__actions">
        <Button
          type="button"
          variant={liveEnabled() ? "outline" : "solid"}
          size="sm"
          tone="neutral"
          disabled={!sessionActive() || sessions().loading()}
          onClick={() => setLiveEnabled((prev) => !prev)}
        >
          {liveEnabled() ? t("browser.live.stop_stream") : t("browser.live.start_stream")}
        </Button>

        <Show when={sessionActive()}>
          <Show
            when={ownership()?.ownership === "human"}
            fallback={
              <Button
                type="button"
                variant="solid"
                size="sm"
                tone="accent"
                disabled={Boolean(operation()) || sessions().loading()}
                onClick={() => run("takeover", () => takeOverBrowser(props))}
              >
                {operation() === "takeover" ? t("browser.live.switching") : t("browser.live.takeover")}
              </Button>
            }
          >
            <Button
              type="button"
              variant="solid"
              size="sm"
              tone="accent"
              disabled={Boolean(operation()) || sessions().loading()}
              onClick={() => run("return", () => returnBrowserControl(props))}
            >
              {operation() === "return" ? t("browser.live.switching") : t("browser.live.return")}
            </Button>
          </Show>
        </Show>

        <Button
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          disabled={sessions().loading()}
          onClick={() => void refetch()}
        >
          {t("common.refresh")}
        </Button>
      </div>

      <Show when={sessionActive() && liveEnabled()}>
        <div class="browser-live-surface__viewport" data-state={streamState()}>
          <Show
            when={latestFrame()}
            fallback={
              <div class="browser-live-surface__placeholder">
                {streamState() === "error"
                  ? t("browser.live.stream_failed", { error: streamError() })
                  : t("browser.live.connecting")}
              </div>
            }
          >
            {(frame) => (
              <>
                <img
                  class="browser-live-surface__frame"
                  src={`data:image/${frame().format};base64,${frame().dataBase64}`}
                  alt={t("browser.live.frame_alt", { url: frame().url || props.browserSessionID })}
                />
                <Show when={frame().width > 0 && frame().height > 0}>
                  <div class="browser-live-surface__resolution">
                    {frame().width}×{frame().height}
                  </div>
                </Show>
              </>
            )}
          </Show>
        </div>
      </Show>

      <Show when={sessions().error() || operationError()}>
        <div class="computer-control-surface__error" role="status">
          {operationError() || t("browser.live.retry")}
        </div>
      </Show>
      <Show when={ownership()?.freshObservationRequired}>
        <div class="computer-control-surface__notice">{t("browser.live.fresh_observation")}</div>
      </Show>
    </section>
  )
}
