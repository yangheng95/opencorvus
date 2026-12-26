// ── ConnectionBanner ──
// Floating banner that separately surfaces sustained backend and Server-Sent
// Events (SSE) failures instead of describing every outage as stream setup.
//
// Hide rules: initial stream setup is ordinary loading and never a warning.
// Only an established stream that dropped enters `reconnecting`, and that
// state must outlive one full scheduled reconnect before the banner appears.

import { Show, createMemo, createEffect, onCleanup } from "solid-js"
import { messageStore } from "../store/messages"
import { appStore } from "../store/app"
import { openConfigDialog } from "../services/config-dialog-control"
import { retryBackendConnection } from "../services/connection"
import { STREAM_RECONNECT_DELAY_MS } from "../services/host-transport"
import { retrySelectedStream } from "../services/sse"
import { t } from "../utils/i18n"
import { useDisclosure } from "../solid/disclosure"
import { Button } from "./ui/Button"
import { connectionPresentation, type ConnectionProblemKind } from "../utils/connection-presentation"

const OFFLINE_GRACE_MS = STREAM_RECONNECT_DELAY_MS + 2000

export function ConnectionBanner() {
  const presentation = createMemo(() => connectionPresentation(appStore.connectionStatus, messageStore.sseStatus))
  const problem = createMemo(() => {
    const current = presentation().problem
    return current ? { kind: current.kind, text: t(current.messageKey) } : undefined
  })

  const banner = useDisclosure()
  let timer: ReturnType<typeof setTimeout> | undefined
  let problemKind: ConnectionProblemKind | undefined
  let notice: HTMLDivElement | undefined
  let focusReturnTarget: HTMLElement | undefined

  function rememberFocusOrigin(event: FocusEvent & { currentTarget: HTMLDivElement }): void {
    const { currentTarget: panel, relatedTarget: previous } = event
    if (previous instanceof Node && panel.contains(previous)) return
    focusReturnTarget = previous instanceof HTMLElement && previous !== panel.ownerDocument.body ? previous : undefined
  }

  function closeNotice(): void {
    const panel = notice
    const document = panel?.ownerDocument
    const hadFocus = panel?.contains(document?.activeElement ?? null)
    const target = focusReturnTarget
    focusReturnTarget = undefined
    banner.close()
    if (!document || !hadFocus || !target?.isConnected) return
    if (document.activeElement !== document.body && !panel?.contains(document.activeElement)) return
    if (
      target.closest('[hidden], [inert], [aria-hidden="true"]') ||
      target.matches(':disabled, [aria-disabled="true"]') ||
      !target.getClientRects().length
    ) return
    target.focus({ preventScroll: true })
  }

  createEffect(() => {
    const current = problem()
    if (!current) {
      if (timer) clearTimeout(timer)
      timer = undefined
      problemKind = undefined
      closeNotice()
      return
    }
    if (current.kind !== problemKind) {
      if (timer) clearTimeout(timer)
      timer = undefined
      problemKind = current.kind
      // An already visible notice follows recovery without disappearing and
      // starting another grace period for the same connection interruption.
    }
    if (banner.open() || timer) return
    timer = setTimeout(() => {
      timer = undefined
      banner.openIt()
    }, OFFLINE_GRACE_MS)
  })

  createEffect(() => {
    const root = document.documentElement
    if (!banner.open()) {
      root.style.removeProperty("--ui-conn-banner-clearance")
      return
    }
    const syncClearance = () => {
      if (!notice?.isConnected) return
      const height = Math.ceil(notice.getBoundingClientRect().height)
      if (height > 0) root.style.setProperty("--ui-conn-banner-clearance", `${height}px`)
    }
    syncClearance()
    const observer = typeof ResizeObserver === "function" && notice
      ? new ResizeObserver(syncClearance)
      : undefined
    if (observer && notice) observer.observe(notice)
    onCleanup(() => {
      observer?.disconnect()
      root.style.removeProperty("--ui-conn-banner-clearance")
    })
  })

  onCleanup(() => {
    if (timer) clearTimeout(timer)
    document.documentElement.style.removeProperty("--ui-conn-banner-clearance")
  })

  const retry = () => {
    const kind = problem()?.kind
    if (kind === "stream") retrySelectedStream()
    else if (kind) void retryBackendConnection()
  }

  return (
    <Show when={banner.open()}>
      <div
        ref={notice}
        class="conn-banner"
        role="status"
        aria-live="polite"
        onFocusIn={rememberFocusOrigin}
        data-status={presentation().status}
        data-problem={problem()?.kind}
      >
        <span class="conn-banner__dot" aria-hidden="true" />
        <span class="conn-banner__text">{problem()?.text}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          onClick={() => void openConfigDialog("network").catch(() => {})}
          title={t("titlebar.connection_diagnostics")}
          data-ui="connection-banner-setup"
          data-testid="connection-banner-setup"
        >
          {t("titlebar.setup")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          onClick={retry}
          data-ui="connection-banner-retry"
        >
          {t("connection.banner_retry")}
        </Button>
      </div>
    </Show>
  )
}
