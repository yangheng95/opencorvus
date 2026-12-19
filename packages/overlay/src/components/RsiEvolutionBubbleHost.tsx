import { parsePatch } from "diff"
import { createEffect, createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { activeProjectDirectory } from "../services/project-directory"
import { openRsiDock } from "../services/rsi-dock-control"
import {
  acknowledgeGap,
  dismissRsiEvents,
  groupedEvents,
  pinned,
  rsiInbox,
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
  dismissProactiveOpportunity,
  proactiveScenarioSpec,
  syncLiveProactiveOverview,
  type RsiProactiveMotif,
  type RsiProactiveOpportunity,
} from "../services/rsi-proactive-bubbles"
import { appStore } from "../store/app"
import { messageStore } from "../store/messages"
import { rsiDockExpanded, rsiDockOpen } from "../store/rsi-dock"
import { connectionPresentation } from "../utils/connection-presentation"
import { localeTag, t } from "../utils/i18n"
import RsiLineageView from "./settings/RsiLineageView"
import { RsiInfoIcon } from "./settings/RsiInfoIcon"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

const BUBBLE_EXIT_MS = 180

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
  const [exiting, setExiting] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [errorText, setErrorText] = createSignal("")
  let exitTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(exitTimer))

  const spec = createMemo(() => proactiveScenarioSpec(props.opportunity.id))

  function finishDismiss() {
    if (exiting()) return
    setExiting(true)
    exitTimer = setTimeout(() => {
      dismissProactiveOpportunity(props.opportunity)
    }, BUBBLE_EXIT_MS)
  }

  function openInDock() {
    const opp = props.opportunity
    const s = spec()
    dismissProactiveOpportunity(opp)
    void openRsiDock({
      scope: opp.scope,
      projectDirectory: opp.projectDirectory || activeProjectDirectory().trim() || undefined,
      subTab: s.targetSubTab,
    })
  }

  async function runPrimaryAction() {
    const opp = props.opportunity
    if (busy()) return
    setBusy(true)
    setErrorText("")
    try {
      const authority = captureApiAuthority()
      const overview = await fetchRsiOverview({
        scope: opp.scope,
        directory: opp.projectDirectory || activeProjectDirectory().trim() || undefined,
        projectID: opp.projectID,
        authority,
      })
      const pointer = opp.scope === "project" ? overview.project : overview.global
      if (!isApiAuthorityCurrent(authority) || activeProjectDirectory().trim() !== opp.projectDirectory) return
      if (!pointer || pointer.scopeKey !== opp.scopeKey) {
        openInDock()
        return
      }
      const base = {
        scope: pointer.scope,
        projectID: pointer.projectID,
        expected: pointer.deployment,
        authority,
      }
      if (opp.id === "crystallize_skill" && pointer.scope === "project") {
        await triggerRsiEvolution({ ...base, mode: "crystallize" })
      } else if (opp.id === "distill_expert_squad") {
        await triggerRsiEvolution({ ...base, mode: "curate", maxTier: 4, targetModules: ["expert_squad"] })
      } else if (opp.id === "optimize_workflow") {
        await triggerRsiEvolution({ ...base, mode: "curate", maxTier: 2, targetModules: ["prompt", "hook", "micro_tool"] })
      } else if (opp.id === "prune_degraded_skill") {
        await triggerRsiEvolution({ ...base, mode: "prune" })
      }
      wakeInbox()
      if (isApiAuthorityCurrent(authority) && activeProjectDirectory().trim() === opp.projectDirectory) openInDock()
    } catch {
      setErrorText(t("rsi.action_failed"))
    } finally {
      setBusy(false)
    }
  }

  const metricLine = createMemo(() => {
    const opp = props.opportunity
    if (opp.id === "prune_degraded_skill") {
      return t("rsi.proactive.metrics.prune", {
        count: opp.metrics.pruneCount.toLocaleString(localeTag()),
        name: opp.metrics.skillName ?? "skill",
      })
    }
    return t("rsi.proactive.metrics.window", {
      runs: opp.metrics.occurrences.toLocaleString(localeTag()),
      signals: opp.metrics.signals.toLocaleString(localeTag()),
      friction: opp.metrics.frictionCount.toLocaleString(localeTag()),
    })
  })

  return (
    <article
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
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              tone="neutral"
              data-ui="rsi-proactive-dismiss"
              onClick={finishDismiss}
            >
              {t("rsi.proactive.dismiss")}
            </Button>
          </div>
          <strong class="rsi-evolution-bubble-title">{t(spec().titleKey)}</strong>
          <p class="rsi-evolution-bubble-notes-body">{t(spec().bodyKey)}</p>
          <span class="rsi-genome-stat-meta">{metricLine()}</span>
          <Show when={errorText()}>
            <Feedback tone="error">{errorText()}</Feedback>
          </Show>
          <div class="rsi-evolution-bubble-actions">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              tone="neutral"
              disabled={busy()}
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
              disabled={busy()}
              data-ui="rsi-proactive-primary-action"
              onClick={() => void runPrimaryAction()}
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
  const [exiting, setExiting] = createSignal(false)
  const [notice, setNotice] = createSignal("")
  const [history, setHistory] = createSignal(false)
  const [full, setFull] = createSignal(false)
  const [comparison, setComparison] = createSignal<{ commitSha: string; baseCommitSha: string }>()
  let exitTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(exitTimer))

  function animatedDismiss(events: RsiEvent[]) {
    if (exiting()) return
    setExiting(true)
    exitTimer = setTimeout(() => {
      dismissRsiEvents(events)
    }, BUBBLE_EXIT_MS)
  }

  const [overview, { refetch }] = createResource(
    () => (history() ? item() : null),
    (e) => fetchRsiOverview({ ...e.scope, authority: captureApiAuthority() }),
  )
  const [diff] = createResource(() => {
    const e = item(),
      a = e.deploymentBefore,
      b = e.deploymentAfter
    const head = b?.commitSha ?? e.generationCommit
    const pair = comparison() ?? (a && head ? { commitSha: head, baseCommitSha: a.commitSha } : null)
    return pair ? { ...e.scope, ...pair, authority: captureApiAuthority() } : null
  }, fetchRsiGenerationDiff)
  const preview = createMemo(() => {
    if (diff.error || diff.loading || !diff()?.diffText.trim()) return []
    return parsePatch(diff()!.diffText)
      .map((p) => ({
        file: p.newFileName?.replace(/^[ab]\//, ""),
        lines: p.hunks.flatMap((h) => h.lines.filter((l) => l.startsWith("+") || l.startsWith("-"))).slice(0, 8),
      }))
      .filter((p) => Boolean(p.file) && p.lines.length > 0)
      .slice(0, 3)
  })
  const label = () =>
    item().reasonCode === "quote_overrun" ? t("rsi.operation.overrun") : t(`rsi.event.${item().kind}`)
  async function act(action: "approve" | "rollback" | "reject") {
    const e = item(),
      before = e.deploymentBefore
    if (!before || busy()) return
    setBusy(true)
    setNotice("")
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
        setNotice(t("rsi.operation.refresh"))
        setHistory(true)
        wakeInbox()
      } else setNotice(t("rsi.action_failed"))
    } finally {
      setBusy(false)
    }
  }
  return (
    <article
      class="rsi-evolution-bubble"
      data-action={item().kind}
      data-exiting={exiting() ? "true" : "false"}
      role="status"
    >
      <span class="rsi-bubble-sheen" aria-hidden="true" />
      <div class="rsi-evolution-bubble-head">
        <div class="rsi-evolution-bubble-badges">
          <Badge tone={pinned(item()) ? "warn" : "ok"}>{label()}</Badge>
          <Badge tone="neutral">{item().scope.projectID ?? t("rsi.scope.global_short")}</Badge>
          <RsiInfoIcon
            label={t("rsi.info.bubble_details")}
            heading={t("rsi.info.bubble_details")}
            entries={[
              ...(item().effectiveTier ? [{ label: t("rsi.info.tier"), value: `T${item().effectiveTier}` }] : []),
              ...(diff()
                ? [
                    {
                      label: t("rsi.info.commit_change"),
                      value: `${diff()!.baseCommitSha.slice(0, 8)} → ${diff()!.commitSha.slice(0, 8)}`,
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
          <Button size="sm" variant="ghost" tone="neutral" onClick={() => animatedDismiss(props.items)}>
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
                size="sm"
                variant="ghost"
                tone="neutral"
                onClick={() => {
                  setIndex(i())
                  setComparison()
                  setNotice("")
                  setFull(false)
                  setHistory(false)
                }}
              >
                #{event.seq} · {event.title}
              </Button>
            )}
          </For>
        </details>
      </Show>
      <strong class="rsi-evolution-bubble-title">
        {item().kind === "supersede" ||
        item().kind === "breaker" ||
        item().kind === "rollback" ||
        item().reasonCode === "quote_overrun"
          ? label()
          : item().title}
      </strong>
      <span class="rsi-genome-stat-meta">
        {new Date(item().createdAt).toLocaleString(localeTag())}
      </span>
      <Show when={item().versionNotes && ["activate", "stage"].includes(item().kind)}>
        <p class="rsi-evolution-bubble-notes-body">{item().versionNotes}</p>
      </Show>
      <Show when={diff.error}>
        <Feedback tone="error">{t("rsi.action_failed")}</Feedback>
      </Show>
      <Show when={!diff.error && !diff.loading && diff()}>
        {(d) => (
          <Show when={d().diffText.trim().length > 0}>
            <div class="rsi-evolution-bubble-expand">
              <div class="rsi-evolution-bubble-preview">
                <Show
                  when={full()}
                  fallback={
                    <For each={preview()}>
                      {(p) => (
                        <div>
                          <strong>{p.file}</strong>
                          <pre class="rsi-genome-code-block">{p.lines.join("\n")}</pre>
                        </div>
                      )}
                    </For>
                  }
                >
                  <pre class="rsi-genome-code-block">{d().diffText}</pre>
                </Show>
              </div>
              <Button size="sm" variant="ghost" tone="neutral" onClick={() => setFull(!full())}>
                {full() ? t("rsi.bubble.hide_changes") : t("rsi.generation.view_diff")}
              </Button>
            </div>
          </Show>
        )}
      </Show>
      <Show when={notice()}>
        <Feedback tone="warning">{notice()}</Feedback>
      </Show>
      <div class="rsi-evolution-bubble-actions">
        <Show when={item().kind === "stage"}>
          <Button size="sm" variant="solid" tone="accent" disabled={busy()} onClick={() => void act("approve")}>
            {t("rsi.staged.approve_promote")}
          </Button>
          <Button size="sm" variant="outline" tone="neutral" disabled={busy()} onClick={() => void act("reject")}>
            {t("rsi.event.reject")}
          </Button>
        </Show>
        <Show when={item().kind === "activate" && item().changedAssets.length > 0 && item().deploymentBefore}>
          {(a) => (
            <Button size="sm" variant="outline" tone="neutral" disabled={busy()} onClick={() => void act("rollback")}>
              {t("rsi.bubble.rollback_prev", { sha: a().commitSha.slice(0, 8) })}
            </Button>
          )}
        </Show>
        <Show when={item().deploymentAfter}>
          <Button size="sm" variant="ghost" tone="neutral" onClick={() => setHistory(!history())}>
            {t("rsi.lineage.title")}
          </Button>
        </Show>
        <Button
          size="sm"
          variant="ghost"
          tone="neutral"
          data-ui="rsi-bubble-open-dock"
          onClick={() => {
            const dir = item().scope.scope === "project" ? activeProjectDirectory().trim() : ""
            void openRsiDock({
              scope: item().scope.scope,
              projectDirectory: dir || undefined,
              subTab: "generations",
            })
          }}
        >
          {t("rsi.bubble.open_genome")}
        </Button>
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
                setFull(true)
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

  // Single lightweight background observer keeping sidebar/header badges and
  // work-time proactive suggestion bubbles synced to real Gateway facts.
  let observerSequence = 0
  createEffect(() => {
    if (!online()) {
      syncLiveProactiveOverview(null, "global", "")
      return
    }
    if (rsiDockOpen()) return
    const dir = activeProjectDirectory().trim()
    const preferredScope = dir ? "project" : "global"
    rsiRevision()
    const seq = ++observerSequence
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    void fetchRsiOverview({
      scope: preferredScope,
      directory: dir || undefined,
      authority,
      signal: controller.signal,
    })
      .then((overview) => {
        if (seq !== observerSequence || controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
        syncLiveProactiveOverview(overview, preferredScope, dir)
      })
      .catch(() => {})
  })

  const critical = createMemo(() => rsiInbox().items.filter(pinned))
  const groups = createMemo(() => groupedEvents(rsiInbox().items).slice(0, 3))
  const proactive = createMemo(() => {
    const opportunity = activeProactiveOpportunity()
    if (opportunity && opportunity.projectDirectory === activeProjectDirectory().trim()) return opportunity
    return null
  })

  return (
    <Show when={rsiInbox().gap || rsiSyncError() || critical().length || groups().length || proactive()}>
      <section
        class="rsi-evolution-bubble-stack"
        aria-label={t("rsi.bubble.region_label")}
        data-expanded={String(rsiDockExpanded())}
      >
        <Show when={rsiSyncError()}>
          <div class="rsi-evolution-bubble">{t("rsi.event.retry")}</div>
        </Show>
        <Show when={rsiInbox().gap}>
          {(gap) => (
            <div class="rsi-evolution-bubble">
              <span class="rsi-bubble-sheen" aria-hidden="true" />
              <strong>
                {t("rsi.event.gap", {
                  from: gap().from.toLocaleString(localeTag()),
                  to: gap().to.toLocaleString(localeTag()),
                })}
              </strong>
              <For each={gap().recovery}>
                {(r) => (
                  <code>
                    {r.deployment.scopeKey} · {r.deployment.commitSha.slice(0, 8)}{" "}
                    {r.stagedOperationID && t("rsi.operation.staged") + " " + r.stagedOperationID}
                  </code>
                )}
              </For>
              <Button
                size="sm"
                variant="solid"
                tone="accent"
                onClick={() => {
                  acknowledgeGap()
                  void openRsiDock({ scope: "global", subTab: "generations" })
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
  )
}
