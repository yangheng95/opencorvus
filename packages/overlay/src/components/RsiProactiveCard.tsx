import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { activeProjectDirectory } from "../services/project-directory"
import { allowsMotion } from "../utils/motion"
import { formatErrorDetails } from "../utils/error-details"
import { openRsiDock, RsiProjectUnavailable } from "../services/rsi-dock-control"
import { openRsiGatewayConversation } from "../services/rsi-gateway-conversation"
import { wakeInbox } from "../services/rsi-event-inbox"
import { fetchRsiOverview, triggerRsiEvolution } from "../services/rsi-genome"
import {
  activeProactiveOpportunity, scopedOpportunities, dismissProactiveOpportunity, proactiveScenarioSpec,
  type RsiProactiveMotif, type RsiProactiveOpportunity,
} from "../services/rsi-proactive-bubbles"
import { localeTag, t } from "../utils/i18n"
import { RsiInfoIcon } from "./settings/RsiInfoIcon"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

export function restoreBubbleDismissFocus() {
  queueMicrotask(() => {
    if (document.activeElement && document.activeElement !== document.body) return
    const next = document.querySelector<HTMLElement>(
      '.rsi-evolution-bubble-stack button:not([disabled]), .rsi-evolution-bubble-stack summary',
    )
    if (next?.isConnected && next.getClientRects().length) {
      next.focus({ preventScroll: true })
      return
    }
    for (const selector of ['[data-ui="chat-header-rsi-dock-toggle"]', '[data-ui="work-ledger-rsi"]']) {
      const toggle = document.querySelector<HTMLButtonElement>(selector)
      if (toggle?.isConnected && !toggle.disabled && !toggle.closest("[inert]") && toggle.getClientRects().length) {
        toggle.focus({ preventScroll: true })
        return
      }
    }
  })
}

export function createBubbleDismissal() {
  let card: HTMLElement | undefined
  let disposed = false
  let pendingFocusRestore = false
  const [exiting, setExiting] = createSignal(false)
  onCleanup(() => {
    disposed = true
    if (
      pendingFocusRestore &&
      (!document.activeElement || document.activeElement === document.body || card?.contains(document.activeElement))
    ) {
      pendingFocusRestore = false
      restoreBubbleDismissFocus()
    }
  })
  function dismiss(complete: () => void) {
    if (exiting()) return
    pendingFocusRestore = Boolean(card && document.activeElement && card.contains(document.activeElement))
    setExiting(true)
    queueMicrotask(async () => {
      if (disposed) return
      if (card && allowsMotion()) {
        // Cancellation (including a reduced-motion switch) also completes dismissal.
        await Promise.allSettled(card.getAnimations().map(animation => animation.finished))
      }
      if (!disposed) complete()
    })
  }
  return { exiting, dismiss, bind: (node: HTMLElement) => { card = node } }
}

export type BubbleFailure = { key: string; diagnostic: string }
export function bubbleFailure(error: unknown): BubbleFailure {
  return { key: error instanceof RsiProjectUnavailable ? "rsi.project_unavailable" : "rsi.action_failed",
    diagnostic: formatErrorDetails(error) }
}

function BubbleScenarioMotif(props: { motif: RsiProactiveMotif }) {
  return (
    <span class="rsi-bubble-motif" data-motif={props.motif} aria-hidden="true">
      <span class="rsi-bubble-motif__halo" />
      <Show when={props.motif === "orbit-crystal"}>
        <span class="rsi-bubble-motif__ring" />
        <Icon name="mission" size="compact" class="rsi-bubble-motif__glyph" />
      </Show>
      <Show when={props.motif === "squad-constellation"}>
        <span class="rsi-bubble-motif__node rsi-bubble-motif__node--a" />
        <span class="rsi-bubble-motif__node rsi-bubble-motif__node--b" />
        <span class="rsi-bubble-motif__node rsi-bubble-motif__node--c" />
        <Icon name="expert-squad" size="compact" class="rsi-bubble-motif__glyph" />
      </Show>
      <Show when={props.motif === "workflow-stream"}>
        <span class="rsi-bubble-motif__bars">
          <span class="rsi-bubble-motif__bar rsi-bubble-motif__bar--1" />
          <span class="rsi-bubble-motif__bar rsi-bubble-motif__bar--2" />
          <span class="rsi-bubble-motif__bar rsi-bubble-motif__bar--3" />
        </span>
      </Show>
      <Show when={props.motif === "prune-sweep"}>
        <span class="rsi-bubble-motif__ring" />
        <Icon name="rewind" size="compact" class="rsi-bubble-motif__glyph" />
      </Show>
    </span>
  )
}

export function ProactiveBubbleCard(props: { opportunity: RsiProactiveOpportunity }) {
  const { exiting, dismiss, bind } = createBubbleDismissal()
  const [busy, setBusy] = createSignal(false)
  const [errorText, setErrorText] = createSignal<BubbleFailure>()
  let disposed = false
  onCleanup(() => { disposed = true })

  const spec = createMemo(() => proactiveScenarioSpec(props.opportunity.id))

  function finishDismiss() {
    if (busy()) return
    dismiss(() => dismissProactiveOpportunity(props.opportunity))
  }

  async function navigateToOpportunity(opp: RsiProactiveOpportunity) {
    await openRsiDock({
      projectID: opp.projectID,
      scope: opp.scope,
      projectDirectory: opp.projectDirectory || undefined,
      subTab: proactiveScenarioSpec(opp.id).targetSubTab,
    })
    // Opening the RSI dock hides and unmounts ProactiveBubbleCard before this
    // promise resolves; acknowledge dismissal unconditionally so closing the
    // dock does not immediately resurface the same suggestion.
    dismissProactiveOpportunity(opp)
  }

  function openInDock() {
    if (busy()) return
    void navigateToOpportunity(props.opportunity).catch(error => {
      if (!disposed) setErrorText(bubbleFailure(error))
    })
  }

  async function runPrimaryAction() {
    const opp = props.opportunity
    if (busy()) return
    setBusy(true)
    setErrorText()
    try {
      const authority = captureApiAuthority()
      const overview = await fetchRsiOverview({
        scope: opp.scope,
        directory: opp.projectDirectory || activeProjectDirectory().trim() || undefined,
        projectID: opp.projectID,
        authority,
      })
      const pointer = opp.scope === "project" ? overview.project : overview.global
      const owns = () => !disposed && isApiAuthorityCurrent(authority) && activeProactiveOpportunity()?.signature === opp.signature
      if (!owns()) return
      const current = scopedOpportunities(overview, opp.scope, opp.projectDirectory, authority.revision)
      if (!pointer || !current.some(candidate => candidate.signature === opp.signature)) {
        await navigateToOpportunity(opp)
        return
      }
      const op = await triggerRsiEvolution({
        scope: pointer.scope,
        projectID: pointer.projectID,
        expected: pointer.deployment,
        authority,
        ...proactiveScenarioSpec(opp.id).request,
      })
      if (!owns()) return
      dismissProactiveOpportunity(opp)
      wakeInbox()
      openRsiGatewayConversation({
        correlationID: op.correlationID,
        scope: pointer.scope,
        projectID: pointer.projectID,
        projectDirectory: opp.projectDirectory || undefined,
      })
    } catch (error) {
      if (!disposed) setErrorText(bubbleFailure(error))
    } finally {
      if (!disposed) setBusy(false)
    }
  }

  const metrics = () => props.opportunity.metrics
  return (
    <article ref={bind}
      class="rsi-evolution-bubble rsi-proactive-bubble"
      data-ui="rsi-proactive-bubble"
      data-scenario={props.opportunity.id}
      data-exiting={exiting() ? "true" : "false"}
      role="status"
    >
      <span class="rsi-bubble-sheen" aria-hidden="true" />
      <div class="rsi-proactive-bubble__layout">
        <BubbleScenarioMotif motif={spec().motif} />
        <div class="rsi-proactive-bubble__content">
          <div class="rsi-evolution-bubble-head">
            <div class="rsi-evolution-bubble-badges">
              <Badge tone={spec().tone} size="sm">
                {t(spec().badgeKey)}
              </Badge>
              <Badge tone="neutral" size="sm">
                {props.opportunity.scope === "project" ? t("rsi.scope.project_short") : t("rsi.scope.global_short")}
              </Badge>
              <RsiInfoIcon
                label={t("rsi.info.overview_label")}
                heading={t(spec().titleKey)}
                entries={[
                  { label: t("rsi.gateway.runs"), value: metrics().occurrences.toLocaleString(localeTag()) },
                  { label: t("rsi.gateway.signals"), value: metrics().signals.toLocaleString(localeTag()) },
                  { label: t("rsi.info.issues"), value: metrics().frictionCount.toLocaleString(localeTag()) },
                  {
                    label: t("rsi.skill.lifecycle.prune_candidate"),
                    value: metrics().pruneCount.toLocaleString(localeTag()),
                  },
                ]}
              />
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              tone="neutral"
              aria-disabled={busy() || undefined}
              data-ui="rsi-proactive-dismiss"
              onClick={finishDismiss}
            >
              {t("rsi.proactive.dismiss")}
            </Button>
          </div>
          <strong class="rsi-evolution-bubble-title">{t(spec().titleKey)}</strong>
          <p class="rsi-evolution-bubble-notes-body">
            {props.opportunity.id === "prune_degraded_skill" && metrics().skillName
              ? t("rsi.proactive.prune_degraded_skill.named", { name: metrics().skillName })
              : t(spec().bodyKey)}
          </p>
          <Show when={errorText()}>
            <Feedback tone="error" details={errorText()?.diagnostic}>{t(errorText()!.key)}</Feedback>
          </Show>
          <div class="rsi-evolution-bubble-actions">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              tone="neutral"
              aria-disabled={busy() || undefined}
              data-ui="rsi-proactive-open-dock"
              onClick={openInDock}
            >
              {t(spec().secondaryActionKey)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="solid"
              tone="accent"
              aria-disabled={busy() || undefined}
              aria-busy={busy() || undefined}
              data-ui="rsi-proactive-primary-action"
              onClick={() => {
                if (!busy()) void runPrimaryAction()
              }}
            >
              {t(spec().primaryActionKey)}
            </Button>
          </div>
        </div>
      </div>
    </article>
  )
}
