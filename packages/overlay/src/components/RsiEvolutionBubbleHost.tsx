import { createEffect, createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { activeProjectDirectory } from "../services/project-directory"
import { allowsMotion } from "../utils/motion"
import { formatErrorDetails } from "../utils/error-details"
import { pending } from "./settings/rsi-presentation"
import { openRsiDock, rsiProjectDirectory, RsiProjectUnavailable } from "../services/rsi-dock-control"
import { openRsiGatewayConversation } from "../services/rsi-gateway-conversation"
import {
  acknowledgeGap,
  dismissRsiEvents,
  groupedEvents,
  pinned,
  rsiInbox,
  rsiGatewayInstance,
  rsiRevision,
  rsiSyncError,
  wakeInbox,
} from "../services/rsi-event-inbox"
import {
  cancelRsiOperation,
  fetchRsiGenerationDiff,
  fetchRsiOverview,
  promoteRsiCommit,
  rollbackRsiGenome,
  triggerRsiEvolution,
  type RsiEvent,
} from "../services/rsi-genome"
import {
  activeProactiveOpportunity,
  scopedOpportunities,
  dismissProactiveOpportunity,
  proactiveScenarioSpec,
  syncLiveProactiveOverview, overviewOwner, refreshOverviewState,
  type RsiProactiveMotif,
  type RsiProactiveOpportunity,
} from "../services/rsi-proactive-bubbles"
import { appStore } from "../store/app"
import { dialogStore } from "../store/dialog"
import { messageStore } from "../store/messages"
import { rsiDockExpanded, rsiDockOpen, rsiDockScope, setRsiOverviewState, rsiOverviewRevision, refreshRsiOverview } from "../store/rsi-dock"
import { connectionPresentation } from "../utils/connection-presentation"
import { localeTag, t } from "../utils/i18n"
import { RsiGatewayConversationModal } from "./RsiGatewayConversationModal"
import { restoredVersionTitle } from "./settings/rsi-control"
import RsiLineageView from "./settings/RsiLineageView"
import { RsiInfoIcon } from "./settings/RsiInfoIcon"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

function createBubbleDismissal() {
  let card: HTMLElement
  let disposed = false
  const [exiting, setExiting] = createSignal(false)
  onCleanup(() => { disposed = true })
  function dismiss(complete: () => void) {
    if (exiting()) return
    setExiting(true)
    queueMicrotask(async () => {
      if (disposed) return
      if (allowsMotion()) {
        // Cancellation (including a reduced-motion switch) also completes dismissal.
        await Promise.allSettled(card.getAnimations().map(animation => animation.finished))
      }
      if (!disposed) complete()
    })
  }
  return { exiting, dismiss, bind: (node: HTMLElement) => { card = node } }
}

type BubbleFailure = { key: string; diagnostic: string }
function bubbleFailure(error: unknown): BubbleFailure {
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

function ProactiveBubbleCard(props: { opportunity: RsiProactiveOpportunity }) {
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

function EvolutionBubbleCard(props: { items: RsiEvent[] }) {
  const [index, setIndex] = createSignal(props.items.length - 1)
  const item = () => props.items[index()]!
  const [busy, setBusy] = createSignal(false)
  const { exiting, dismiss, bind } = createBubbleDismissal()
  const [notice, setNotice] = createSignal<BubbleFailure>()
  const [history, setHistory] = createSignal(false)
  const [changesOpen, setChangesOpen] = createSignal(false)
  const [comparison, setComparison] = createSignal<{ commitSha: string; baseCommitSha: string }>()

  function animatedDismiss(events: RsiEvent[]) {
    dismiss(() => dismissRsiEvents(events))
  }

  let overviewRequest: AbortController | undefined
  let diffRequest: AbortController | undefined
  onCleanup(() => {
    overviewRequest?.abort()
    diffRequest?.abort()
  })

  const [overview, { refetch }] = createResource(
    () => {
      const event = item()
      if (!history() && event.kind !== "activate") {
        overviewRequest?.abort()
        overviewRequest = undefined
        return null
      }
      return { scope: event.scope, revision: rsiRevision() }
    },
    async (e) => {
      overviewRequest?.abort()
      const controller = new AbortController()
      overviewRequest = controller
      try {
        return await fetchRsiOverview({ ...e.scope, authority: captureApiAuthority(), signal: controller.signal })
      } catch (error) {
        if (controller.signal.aborted || ((error instanceof DOMException || error instanceof Error) && error.name === "AbortError")) {
          return undefined
        }
        throw error
      } finally {
        if (overviewRequest === controller) overviewRequest = undefined
      }
    },
  )
  const undoTarget = () => {
    const event = item()
    if (event.kind !== "activate" || !event.changedAssets.length || !event.deploymentAfter) return
    if (overview.loading || overview.error) return
    const pointer = event.scope.scope === "global" ? overview()?.global : overview()?.project
    if (pointer?.deployment.activationID === event.deploymentAfter.activationID) return event.deploymentBefore
  }
  const changePair = createMemo(() => {
    const event = item()
    const baseCommitSha = event.deploymentBefore?.commitSha
    const commitSha =
      event.kind === "stage" ? event.generationCommit : (event.deploymentAfter?.commitSha ?? event.generationCommit)
    return comparison() ?? (baseCommitSha && commitSha ? { baseCommitSha, commitSha } : null)
  })
  const [diff] = createResource(
    () => {
      const pair = changePair()
      if (!changesOpen() || !pair) {
        diffRequest?.abort()
        diffRequest = undefined
        return null
      }
      return { ...item().scope, ...pair, authority: captureApiAuthority() }
    },
    async (request) => {
      diffRequest?.abort()
      const controller = new AbortController()
      diffRequest = controller
      try {
        return await fetchRsiGenerationDiff({ ...request, signal: controller.signal })
      } catch (error) {
        if (controller.signal.aborted || ((error instanceof DOMException || error instanceof Error) && error.name === "AbortError")) {
          return undefined
        }
        throw error
      } finally {
        if (diffRequest === controller) diffRequest = undefined
      }
    },
  )
  const label = () =>
    item().reasonCode === "quote_overrun" ? t("rsi.operation.overrun") : t(`rsi.event.${item().kind}`)
  const title = () => {
    const event = item()
    if (event.kind === "supersede" || event.kind === "breaker" || event.reasonCode === "quote_overrun") return label()
    if (event.kind === "rollback" && event.deploymentAfter) return restoredVersionTitle(event.deploymentAfter.commitSha)
    return event.title
  }
  async function act(action: "approve" | "rollback" | "reject") {
    const e = item(),
      before = e.deploymentBefore
    if (!before || busy()) return
    setBusy(true)
    setNotice()
    try {
      const target = { ...e.scope, expected: before, authority: captureApiAuthority() }
      if (action === "rollback" && e.deploymentAfter)
        await rollbackRsiGenome({
          ...target,
          expected: e.deploymentAfter,
          targetActivationID: before.activationID,
          reason: t("rsi.lineage.reason", { id: e.deploymentAfter.activationID }),
        })
      if (action === "approve" && e.operationID && e.generationCommit)
        await promoteRsiCommit({ ...target, stagedOperationID: e.operationID, candidateCommit: e.generationCommit })
      if (action === "reject" && e.operationID) await cancelRsiOperation(e.operationID, target)
      wakeInbox()
      if (action === "rollback") animatedDismiss([e])
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setNotice({ key: "rsi.operation.refresh", diagnostic: formatErrorDetails(error) })
        setHistory(true)
        wakeInbox()
      } else setNotice(bubbleFailure(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <article ref={bind}
      class="rsi-evolution-bubble"
      data-action={item().kind}
      data-exiting={exiting() ? "true" : "false"}
      role="status"
    >
      <span class="rsi-bubble-sheen" aria-hidden="true" />
      <div class="rsi-evolution-bubble-head">
        <div class="rsi-evolution-bubble-badges">
          <Badge tone={pinned(item()) ? "warn" : "ok"}>{label()}</Badge>
          <Badge tone="neutral">
            {item().scope.scope === "project" ? t("rsi.scope.project_label") : t("rsi.scope.global_short")}
          </Badge>
          <RsiInfoIcon
            label={t("rsi.info.bubble_details")}
            heading={t("rsi.info.bubble_details")}
            entries={[
              ...(item().effectiveTier ? [{ label: t("rsi.info.tier"), value: `T${item().effectiveTier}` }] : []),
              { label: t("rsi.info.scope"), value: item().scope.projectID ?? t("rsi.scope.global_short"), mono: true },
              { label: t("rsi.info.operation_id"), value: item().operationID ?? "", mono: true },
              { label: t("rsi.info.reason_code"), value: item().reasonCode, mono: true },
              { label: t("rsi.info.correlation_id"), value: item().correlationID ?? "", mono: true },
              ...(changePair()
                ? [
                    {
                      label: t("rsi.info.commit_change"),
                      value: `${changePair()!.baseCommitSha.slice(0, 8)} → ${changePair()!.commitSha.slice(0, 8)}`,
                      mono: true,
                    },
                  ]
                : []),
              {
                label: t("rsi.info.assets"),
                value: t("rsi.event.assets", {
                  assets: new Set(
                    item().changedAssets.map((a) =>
                      a.kind === "micro_tool"
                        ? a.key.replace(/\.(ts|json)$/, "")
                        : a.kind === "skill" || a.kind === "expert_squad"
                          ? a.key.split("/").slice(0, 2).join("/")
                          : a.key,
                    ),
                  ).size.toLocaleString(localeTag()),
                  files: item().changedAssets.length.toLocaleString(localeTag()),
                }),
              },
            ]}
          />
        </div>
        <Show when={item().kind !== "stage"}>
          <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={() => animatedDismiss(props.items)}>
            {pinned(item()) ? t("rsi.event.ack") : t("common.close")}
          </Button>
        </Show>
      </div>
      <Show when={props.items.length > 1}>
        <details>
          <summary>{t("rsi.event.group", { count: props.items.length.toLocaleString(localeTag()) })}</summary>
          <For each={props.items}>
            {(event, i) => (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                tone="neutral"
                onClick={() => {
                  setIndex(i())
                  setComparison()
                  setNotice()
                  setChangesOpen(false)
                  setHistory(false)
                }}
              >
                {event.title}
              </Button>
            )}
          </For>
        </details>
      </Show>
      <strong class="rsi-evolution-bubble-title">{title()}</strong>
      <span class="rsi-genome-stat-meta">{new Date(item().createdAt).toLocaleString(localeTag())}</span>
      <Show when={item().versionNotes && ["activate", "stage"].includes(item().kind)}>
        <p class="rsi-evolution-bubble-notes-body">{item().versionNotes}</p>
      </Show>
      <Show when={changesOpen() && changePair()}>
        <div class="rsi-evolution-bubble-expand">
          <Show when={diff.loading}>
            <Feedback>{t("rsi.generation.diff_loading")}</Feedback>
          </Show>
          <Show when={diff.error}>
            <Feedback tone="error">{t("rsi.action_failed")}</Feedback>
          </Show>
          <Show when={!diff.error && !diff.loading && diff()}>
            {(result) => (
              <div class="rsi-evolution-bubble-preview">
                <pre class="rsi-genome-code-block">{result().diffText.trim() || t("rsi.generation.diff_empty")}</pre>
              </div>
            )}
          </Show>
        </div>
      </Show>
      <Show when={notice()}>
        <Feedback tone="warning" details={notice()?.diagnostic}>{t(notice()!.key)}</Feedback>
      </Show>
      <div class="rsi-evolution-bubble-actions">
        <Show when={item().correlationID}>
          {(id) => (
            <Button
              type="button"
              size="sm"
              variant="outline"
              tone="neutral"
              data-ui="rsi-bubble-open-conversation"
              onClick={() => {
                const { scope, projectID } = item().scope
                try {
                  openRsiGatewayConversation({
                    correlationID: id(), scope, projectID,
                    projectDirectory: scope === "project" ? rsiProjectDirectory(projectID) : undefined,
                  })
                } catch (error) {
                  setNotice(bubbleFailure(error))
                }
              }}
            >
              {t("rsi.chat.view")}
            </Button>
          )}
        </Show>
        <Show when={item().kind === "stage"}>
          <Button
            type="button"
            size="sm"
            variant="solid"
            tone="accent"
            disabled={!item().deploymentBefore || !item().generationCommit || !item().operationID}
            aria-disabled={busy() || undefined}
            aria-busy={busy() || undefined}
            onClick={() => {
              if (!busy()) void act("approve")
            }}
          >
            {t("rsi.staged.approve_promote")}
          </Button>
        </Show>
        <Show when={changePair()}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            tone="neutral"
            aria-expanded={changesOpen()}
            aria-busy={diff.loading || undefined}
            onClick={() => {
              setChangesOpen(!changesOpen())
              if (!changesOpen()) setComparison()
            }}
          >
            {changesOpen() ? t("rsi.bubble.hide_changes") : t("rsi.generation.view_diff")}
          </Button>
        </Show>
        <Show when={item().kind === "stage"}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            tone="neutral"
            disabled={!item().deploymentBefore || !item().operationID}
            aria-disabled={busy() || undefined}
            aria-busy={busy() || undefined}
            onClick={() => {
              if (!busy()) void act("reject")
            }}
          >
            {t("rsi.event.reject")}
          </Button>
        </Show>
        <Show when={undoTarget()}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            tone="neutral"
            aria-disabled={busy() || undefined}
            aria-busy={busy() || undefined}
            onClick={() => {
              if (!busy()) void act("rollback")
            }}
          >
            {t("rsi.bubble.rollback_prev")}
          </Button>
        </Show>
        <Show when={item().kind !== "stage"}>
          <Show when={item().deploymentAfter}>
            <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={() => setHistory(!history())}>
              {t("rsi.lineage.title")}
            </Button>
          </Show>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            tone="neutral"
            data-ui="rsi-bubble-open-dock"
            onClick={() => {
              const event = item()
              void openRsiDock({
                scope: event.scope.scope,
                projectID: event.scope.projectID ?? null,
                subTab: "generations",
              }).catch(error => {
                if (item() === event) setNotice(bubbleFailure(error))
              })
            }}
          >
            {t("rsi.bubble.open_genome")}
          </Button>
        </Show>
      </div>
      <Show when={history() && overview.error}>
        <Feedback tone="error">{t("rsi.action_failed")}</Feedback>
      </Show>
      <Show when={history() && !overview.error && !overview.loading && overview()}>
        {(data) => (
          <div class="rsi-bubble-lineage-drawer">
            <RsiLineageView
              pointer={item().scope.scope === "global" ? data().global : data().project!}
              lineage={data().lineage}
              focus={item().deploymentAfter?.activationID}
              compare={(commitSha, baseCommitSha) => {
                setComparison({ commitSha, baseCommitSha })
                setChangesOpen(true)
              }}
              refresh={() => void refetch()}
            />
          </div>
        )}
      </Show>
    </article>
  )
}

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
      void fetchRsiOverview({ scope, directory: dir || undefined, authority, signal: controller.signal })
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
          const code =
            error && typeof error === "object" && "body" in error
              ? (error as { body?: { error?: { code?: string } } }).body?.error?.code
              : undefined
          if (scope === "project" && code === "project_identity_required" && identityRetryCount < 4) {
            const delayMs = 1_500 * Math.pow(2, identityRetryCount)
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

  const critical = createMemo(() => rsiInbox().items.filter(pinned))
  const groups = createMemo(() => groupedEvents(rsiInbox().items).slice(0, 3))
  // Defer noncritical proactive suggestions while Settings is open so fixed
  // bottom-right cards never obstruct settings controls or discard active drafts.
  const proactive = createMemo(() => (dialogStore.config.open ? undefined : activeProactiveOpportunity()))
  // ConnectionBanner already surfaces global backend outages; only surface RSI
  // notification sync retries while the backend itself is online.
  const showSyncError = () => appStore.connectionStatus === "online" && rsiSyncError()

  return (
    <>
      <Show when={rsiInbox().gap || showSyncError() || critical().length || groups().length || proactive()}>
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
              <div class="rsi-evolution-bubble">
                <span class="rsi-bubble-sheen" aria-hidden="true" />
                <strong>{t("rsi.event.gap")}</strong>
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
            )}
          </Show>
          <Show when={critical().length}>
            <aside class="rsi-pinned" aria-label={t("rsi.event.critical")}>
              <For each={critical()}>{(e) => <EvolutionBubbleCard items={[e]} />}</For>
            </aside>
          </Show>
          <For each={groups()}>{(items) => <EvolutionBubbleCard items={items} />}</For>
          <Show when={proactive()} keyed>
            {(opportunity) => <ProactiveBubbleCard opportunity={opportunity} />}
          </Show>
        </section>
      </Show>
      <RsiGatewayConversationModal />
    </>
  )
}
