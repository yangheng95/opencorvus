import { createEffect, createResource, createSignal, onCleanup, Show } from "solid-js"
import {
  listBrowserSessions,
  openBrowserScreencastStream,
  returnBrowserControl,
  takeOverBrowser,
  type BrowserOwnership,
  type BrowserScreencastFrame,
} from "../services/browser"
import { listenCompletedConversationTools } from "../services/subagent-conversation"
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

export function BrowserLiveViewSurface(props: BrowserLiveViewProps) {
  const fetchOwnership = async (key: { sessionID: string; browserSessionID: string }): Promise<BrowserOwnership | null> => {
    const sessions = await listBrowserSessions(key.sessionID)
    return sessions.find((item) => item.sessionId === key.browserSessionID) ?? null
  }

  const [ownership, { mutate, refetch }] = createResource(
    () => ({ sessionID: props.sessionID, browserSessionID: props.browserSessionID }),
    fetchOwnership,
  )
  const [operation, setOperation] = createSignal<"takeover" | "return">()
  const [operationError, setOperationError] = createSignal("")
  const [liveEnabled, setLiveEnabled] = createSignal(false)
  const [streamState, setStreamState] = createSignal<"idle" | "connecting" | "streaming" | "error">("idle")
  const [streamError, setStreamError] = createSignal("")
  const [latestFrame, setLatestFrame] = createSignal<BrowserScreencastFrame | null>(null)

  onCleanup(
    listenCompletedConversationTools(() => props.sessionID, (tool) => {
      if (tool !== "browser_session" && tool !== "browser_act" && tool !== "browser_observe" && tool !== "browser_eval") return
      if (ownership.error || ownership() !== null) void refetch()
    }),
  )

  createEffect(() => {
    const enabled = liveEnabled()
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
    const handle = openBrowserScreencastStream(id, {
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
    setOperation(kind)
    setOperationError("")
    try {
      const updated = await action()
      mutate(updated)
    } catch (error) {
      setOperationError(errorMessage(error))
    } finally {
      setOperation()
    }
  }

  const currentMode = () => ownership()?.mode ?? props.mode ?? "isolated"
  const currentUrl = () => latestFrame()?.url || ownership()?.url || props.url || ""
  const currentTitle = () => latestFrame()?.title || ownership()?.title || ""
  const sessionActive = () => ownership() !== null
  const modeLabel = () => {
    switch (currentMode()) {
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
            {ownership.loading
              ? t("browser.live.loading")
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
          disabled={!sessionActive() || ownership.loading}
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
                disabled={Boolean(operation()) || ownership.loading}
                onClick={() => run("takeover", () => takeOverBrowser(props.browserSessionID))}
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
              disabled={Boolean(operation()) || ownership.loading}
              onClick={() => run("return", () => returnBrowserControl(props.browserSessionID))}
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
          disabled={ownership.loading}
          onClick={() => void refetch()}
        >
          {t("common.refresh")}
        </Button>
      </div>

      <Show when={liveEnabled()}>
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

      <Show when={ownership.error || operationError()}>
        <div class="computer-control-surface__error" role="status">
          {operationError() || errorMessage(ownership.error)}
        </div>
      </Show>
      <Show when={ownership()?.freshObservationRequired}>
        <div class="computer-control-surface__notice">{t("browser.live.fresh_observation")}</div>
      </Show>
    </section>
  )
}
