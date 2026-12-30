import { createContext, createEffect, createMemo, createSignal, For, type JSX, onCleanup, Show, useContext } from "solid-js"
import { createBrowserLiveStream, createBrowserSessions, ownsBrowserTarget, type LiveTarget } from "../services/browser-live-stream"
import { consumeNewAgentBrowserSessions, createAgentBrowserSessionTracker } from "../utils/browser-dock"
import { Popover } from "./ui/Popover"
import { Icon } from "./ui/Icon"
import {
  returnBrowserControl,
  takeOverBrowser,
  type BrowserOwnership,
} from "../services/browser"
import { formatNumber, t } from "../utils/i18n"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { formatErrorDetails } from "../utils/error-details"
import { Feedback } from "./ui/Feedback"

export interface BrowserLiveViewProps {
  sessionID: string
  browserSessionID: string
  mode?: string
  url?: string
}

const BrowserSessions = createContext<ReturnType<typeof createBrowserSessions>>()

export function BrowserSessionScope(props: {
  sessionID: string
  onAgentSessionOpened?: (browserSessionID: string) => void
  children: JSX.Element
}) {
  const sessions = createBrowserSessions(() => props.sessionID)
  const tracker = createAgentBrowserSessionTracker()
  createEffect(() => {
    const scope = sessions.scope()
    const scopeKey = scope ? JSON.stringify([scope.authority.revision, scope.directory, scope.id]) : ""
    const opened = consumeNewAgentBrowserSessions(
      tracker,
      scopeKey,
      sessions.items(),
      sessions.loading() || Boolean(sessions.error()),
    )
    if (opened.length > 0) props.onAgentSessionOpened?.(opened[opened.length - 1]!)
  })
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
  const [operation, setOperation] = createSignal<"takeover" | "return">()
  const [operationError, setOperationError] = createSignal<{ kind: "takeover" | "return"; error: unknown }>()
  const [liveEnabled, setLiveEnabled] = createSignal(false)
  const target = createMemo(() => {
    const key = sessions().scope()
    if (key && props.browserSessionID) return {
      sessionID: key.id, browserSessionID: props.browserSessionID, authority: key.authority, directory: key.directory,
    }
  })
  const live = createBrowserLiveStream(() => liveEnabled() && sessionActive() ? target() : undefined, {
    ready: (value) => sessions().update(value),
    close(_, failed) {
      if (!failed) {
        setLiveEnabled(false)
        void refetch()
      }
    },
  })
  const latestFrame = live.frame
  const streamState = () => live.error() ? "error" : latestFrame() ? "streaming" : live.ready() ? "connected" : "connecting"
  let operationID = 0
  function retireOperation() {
    operationID++
    setOperation()
    setOperationError()
  }
  createEffect(() => {
    target()
    retireOperation()
  })
  onCleanup(retireOperation)

  async function run(kind: "takeover" | "return", action: (target: LiveTarget) => Promise<BrowserOwnership>) {
    const origin = sessions()
    const owner = target()
    if (!owner || operation()) return
    const id = ++operationID
    const current = () => operationID === id && origin === sessions() && ownsBrowserTarget(owner, target())
    setOperation(kind)
    setOperationError()
    try {
      const updated = await action(owner)
      if (current() && updated.sessionId === owner.browserSessionID) origin.update(updated)
    } catch (error) {
      if (current()) setOperationError({ kind, error })
    } finally {
      if (current()) setOperation()
    }
  }

  const currentMode = () => ownership()?.mode ?? props.mode ?? "isolated"
  const currentUrl = () => latestFrame()?.url || ownership()?.url || props.url || ""
  const currentTitle = () => latestFrame()?.title || ownership()?.title || ""
  const modeLabel = () => {
    switch (currentMode()) {
      case "remote_debugging":
        return t("automation.browser.mode.remote_debugging")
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
          disabled={!sessionActive()}
          aria-disabled={sessions().loading() || undefined}
          onClick={() => {
            if (!sessions().loading()) setLiveEnabled((prev) => !prev)
          }}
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
                aria-disabled={Boolean(operation()) || sessions().loading() || undefined}
                aria-busy={operation() === "takeover" || undefined}
                onClick={() => {
                  if (!operation() && !sessions().loading()) void run("takeover", takeOverBrowser)
                }}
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
              aria-disabled={Boolean(operation()) || sessions().loading() || undefined}
              aria-busy={operation() === "return" || undefined}
              onClick={() => {
                if (!operation() && !sessions().loading()) void run("return", returnBrowserControl)
              }}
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
          aria-disabled={sessions().loading() || undefined}
          aria-busy={sessions().loading() || undefined}
          onClick={() => {
            if (sessions().loading()) return
            setOperationError()
            void refetch()
          }}
        >
          {t("common.refresh")}
        </Button>
      </div>

      <Show when={sessionActive() && liveEnabled()}>
        <div class="browser-live-surface__viewport" data-state={streamState()}>
          <Show
            when={latestFrame()}
            fallback={
              <Show
                when={live.error()}
                fallback={
                  <div class="browser-live-surface__placeholder" role="status">
                    {t(live.ready() ? "browser_preview.live.connected" : "browser.live.connecting")}
                  </div>
                }
              >
                {(error) => (
                  <Feedback tone="error" details={formatErrorDetails(error())}>
                    {t("browser.live.stream_failed", { error: t("side_chat.retry") })}
                  </Feedback>
                )}
              </Show>
            }
          >
            {(frame) => (
              <>
                <img
                  class="browser-live-surface__frame"
                  src={`data:${frame().mimeType};base64,${frame().dataBase64}`}
                  alt={t("browser.live.frame_alt", { url: frame().url || props.browserSessionID })}
                />
                <Show when={frame().width > 0 && frame().height > 0}>
                  <div class="browser-live-surface__resolution">
                    {formatNumber(frame().width)}×{formatNumber(frame().height)}
                  </div>
                </Show>
              </>
            )}
          </Show>
        </div>
      </Show>

      <Show when={operationError()}>
        {(issue) => (
          <Feedback
            tone="error"
            details={formatErrorDetails(issue().error)}
            title={t(issue().kind === "takeover" ? "browser.live.takeover" : "browser.live.return")}
          >
            {t("tool.native.batch_failed")}
          </Feedback>
        )}
      </Show>
      <Show when={sessions().error()}>
        {(error) => <Feedback tone="error" details={formatErrorDetails(error())}>{t("browser.live.retry")}</Feedback>}
      </Show>
      <Show when={ownership()?.freshObservationRequired}>
        <div class="computer-control-surface__notice">{t("browser.live.fresh_observation")}</div>
      </Show>
    </section>
  )
}
