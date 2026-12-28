import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { activeProjectDirectory } from "../services/project-directory"
import { workLedgerProject } from "../services/work-ledger"
import { pending } from "./settings/rsi-presentation"
import { openRsiDock } from "../services/rsi-dock-control"
import {
  acknowledgeGap, groupedEvents, pinned, rsiInbox, rsiGatewayInstance, rsiRevision, rsiSyncError,
} from "../services/rsi-event-inbox"
import { fetchRsiOverview } from "../services/rsi-genome"
import {
  activeProactiveOpportunity, syncLiveProactiveOverview, overviewOwner, refreshOverviewState,
} from "../services/rsi-proactive-bubbles"
import { appStore } from "../store/app"
import { dialogStore } from "../store/dialog"
import { messageStore } from "../store/messages"
import {
  rsiDockExpanded, rsiDockOpen, rsiDockScope, setRsiOverviewState, rsiOverviewRevision, refreshRsiOverview,
} from "../store/rsi-dock"
import { connectionPresentation } from "../utils/connection-presentation"
import { localeTag, t } from "../utils/i18n"
import { RsiGatewayConversationModal } from "./RsiGatewayConversationModal"
import { RsiInfoIcon } from "./settings/RsiInfoIcon"
import { Button } from "./ui/Button"
import { ProactiveBubbleCard, EvolutionBubbleCard, restoreBubbleDismissFocus } from "./RsiBubbleCards"

export function RsiEvolutionBubbleHost() {
  const connection = createMemo(() => connectionPresentation(appStore.connectionStatus, messageStore.sseStatus).status)
  const online = () => connection() === "online"

  // The dock, badges and suggestions all read this scope-owned observation.
  createEffect(() => {
    if (!online()) {
      setRsiOverviewState({ status: "retired" })
      return
    }
    const dir = activeProjectDirectory().trim()
    const registeredProjectID = dir ? workLedgerProject(dir)?.id : undefined
    const scope = !dir ? "global" : rsiDockOpen() ? rsiDockScope() : "project"
    const authority = captureApiAuthority()
    const gateway = rsiGatewayInstance()
    const owner = overviewOwner(scope, dir, authority.revision, gateway)
    rsiRevision()
    rsiOverviewRevision()
    const controller = new AbortController()
    let poll: ReturnType<typeof setTimeout> | undefined
    let identityRetryCount = 0
    onCleanup(() => { controller.abort(); clearTimeout(poll) })
    const current = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    setRsiOverviewState(previous => refreshOverviewState(previous, owner))
    const loadOverview = () => {
      void fetchRsiOverview({
        scope,
        directory: dir || undefined,
        projectID: scope === "project" ? registeredProjectID : undefined,
        authority,
        signal: controller.signal,
      })
        .then(overview => {
          if (!current()) return
          if (!(scope === "project" ? overview.project : overview.global) ||
            (gateway && gateway !== overview.gatewayInstanceID)) throw new Error("RSI overview scope changed")
          identityRetryCount = 0
          syncLiveProactiveOverview(overview, scope, dir, authority.revision)
          if (overview.operations.some(pending)) poll = setTimeout(refreshRsiOverview, 3000)
        })
        .catch(error => {
          if (!current()) return
          const body = error && typeof error === "object" && "body" in error
            ? (error as { body?: { code?: string; error?: { code?: string } } }).body
            : undefined
          const code = body?.error?.code ?? body?.code
          if (scope === "project" && code === "project_identity_required" && identityRetryCount < 6) {
            const delayMs = Math.min(4_000, 1_000 * Math.pow(2, identityRetryCount))
            identityRetryCount += 1
            poll = setTimeout(loadOverview, delayMs)
            return
          }
          setRsiOverviewState(previous => refreshOverviewState(previous, owner, { error }))
        })
    }
    loadOverview()
  })
  onCleanup(() => setRsiOverviewState({ status: "retired" }))

  const [snoozedStageIDs, setSnoozedStageIDs] = createSignal<ReadonlySet<string>>(new Set())
  createEffect(() => {
    captureApiAuthority().revision
    setSnoozedStageIDs(new Set<string>())
  })
  const snoozeStage = (auditID: string) =>
    setSnoozedStageIDs((previous) => {
      const next = new Set(previous)
      next.add(auditID)
      return next
    })
  const critical = createMemo(() =>
    rsiInbox().items.filter((event) => pinned(event) && !(event.kind === "stage" && snoozedStageIDs().has(event.auditID))),
  )
  const groups = createMemo(() => groupedEvents(rsiInbox().items).slice(0, 3))
  // Defer workspace evolution bubbles while Settings or the RSI dock is open so
  // fixed bottom-right cards never obstruct settings controls, modals, or dock views.
  const proactive = createMemo(() =>
    dialogStore.config.open || rsiDockOpen() ? undefined : activeProactiveOpportunity(),
  )
  // ConnectionBanner already surfaces global backend outages; only surface RSI
  // notification sync retries while the backend itself is online.
  const showSyncError = () => appStore.connectionStatus === "online" && rsiSyncError()
  const showBubbleStack = createMemo(
    () =>
      !dialogStore.config.open &&
      !rsiDockOpen() &&
      Boolean(rsiInbox().gap || showSyncError() || critical().length || groups().length || proactive()),
  )

  let gapDismissPendingFocus = false
  createEffect(() => {
    if (rsiInbox().gap) return
    if (!gapDismissPendingFocus) return
    gapDismissPendingFocus = false
    restoreBubbleDismissFocus()
  })

  return (
    <>
      <Show when={showBubbleStack()}>
        <section
          class="rsi-evolution-bubble-stack"
          aria-label={t("rsi.bubble.region_label")}
          data-expanded={String(rsiDockExpanded())}
        >
          <Show when={showSyncError()}>
            <div class="rsi-evolution-bubble">{t("rsi.event.retry")}</div>
          </Show>
          <Show when={rsiInbox().gap}>
            {(gap) => (
              <div class="rsi-evolution-bubble" data-ui="rsi-gap-bubble">
                <span class="rsi-bubble-sheen" aria-hidden="true" />
                <div class="rsi-evolution-bubble-head">
                  <div class="rsi-evolution-bubble-badges">
                    <RsiInfoIcon
                      label={t("rsi.info.bubble_details")}
                      entries={[
                        {
                          label: t("rsi.info.sequence"),
                          value: `${gap().from.toLocaleString(localeTag())}–${gap().to.toLocaleString(localeTag())}`,
                        },
                        ...gap().recovery.flatMap((r) => [
                          { label: t("rsi.info.scope"), value: r.deployment.scopeKey, mono: true },
                          { label: t("rsi.info.commit"), value: r.deployment.commitSha, mono: true },
                          { label: t("rsi.info.operation_id"), value: r.stagedOperationID ?? "", mono: true },
                        ]),
                      ]}
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    tone="neutral"
                    data-ui="rsi-gap-dismiss"
                    onClick={(event) => {
                      gapDismissPendingFocus = document.activeElement === event.currentTarget
                      acknowledgeGap()
                    }}
                  >
                    {t("common.close")}
                  </Button>
                </div>
                <strong class="rsi-evolution-bubble-title">{t("rsi.event.gap")}</strong>
                <div class="rsi-evolution-bubble-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="solid"
                    tone="accent"
                    onClick={() => {
                      acknowledgeGap()
                      void openRsiDock({ scope: "global", subTab: "generations" }).catch(() => {})
                    }}
                  >
                    {t("rsi.bubble.open_genome")}
                  </Button>
                </div>
              </div>
            )}
          </Show>
          <Show when={critical().length}>
            <aside class="rsi-pinned" aria-label={t("rsi.event.critical")}>
              <For each={critical()}>{(e) => <EvolutionBubbleCard items={[e]} onSnoozeStage={snoozeStage} />}</For>
            </aside>
          </Show>
          <For each={groups()}>{(items) => <EvolutionBubbleCard items={items} onSnoozeStage={snoozeStage} />}</For>
          <Show when={proactive()} keyed>
            {(opportunity) => <ProactiveBubbleCard opportunity={opportunity} />}
          </Show>
        </section>
      </Show>
      <RsiGatewayConversationModal />
    </>
  )
}
