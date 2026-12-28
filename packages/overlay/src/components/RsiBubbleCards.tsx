import { createComputed, createMemo, createResource, createSignal, For, on, onCleanup, Show } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { formatErrorDetails } from "../utils/error-details"
import { openRsiDock, rsiProjectDirectory } from "../services/rsi-dock-control"
import { openRsiGatewayConversation } from "../services/rsi-gateway-conversation"
import { dismissRsiEvents, pinned, rsiRevision, wakeInbox } from "../services/rsi-event-inbox"
import {
  cancelRsiOperation, fetchRsiGenerationDiff, fetchRsiOverview, promoteRsiCommit, rollbackRsiGenome,
  type RsiEvent,
} from "../services/rsi-genome"
import { bubbleFailure, createBubbleDismissal, type BubbleFailure } from "./RsiProactiveCard"
export { restoreBubbleDismissFocus, ProactiveBubbleCard } from "./RsiProactiveCard"
import { localeTag, t } from "../utils/i18n"
import { restoredVersionTitle } from "./settings/rsi-control"
import RsiLineageView from "./settings/RsiLineageView"
import { RsiInfoIcon } from "./settings/RsiInfoIcon"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

export function EvolutionBubbleCard(props: { items: RsiEvent[]; onSnoozeStage?: (auditID: string) => void }) {
  const [selectedID, setSelectedID] = createSignal(props.items.at(-1)!.auditID)
  const item = () => props.items.find(event => event.auditID === selectedID()) ?? props.items.at(-1)!
  const eventID = createMemo(() => item()?.auditID)
  let actionGeneration = 0
  const [busy, setBusy] = createSignal(false)
  const { exiting, dismiss, bind } = createBubbleDismissal()
  const [notice, setNotice] = createSignal<BubbleFailure>()
  const [history, setHistory] = createSignal(false)
  const [changesOpen, setChangesOpen] = createSignal(false)
  const [comparison, setComparison] = createSignal<{ commitSha: string; baseCommitSha: string }>()

  createComputed(on([eventID, () => captureApiAuthority().revision], () => {
    actionGeneration++
    setBusy(false)
    setComparison()
    setNotice()
    setChangesOpen(false)
    setHistory(false)
  }, { defer: true }))

  function animatedDismiss(events: RsiEvent[]) {
    dismiss(() => dismissRsiEvents(events))
  }

  let overviewRequest: AbortController | undefined
  let diffRequest: AbortController | undefined
  onCleanup(() => {
    actionGeneration++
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
    const authority = captureApiAuthority()
    const generation = ++actionGeneration
    const ownsPresentation = () => generation === actionGeneration && eventID() === e.auditID &&
      isApiAuthorityCurrent(authority)
    setBusy(true)
    setNotice()
    try {
      const target = { ...e.scope, expected: before, authority }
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
      // A committed action still belongs to its original inbox event, even
      // when the user has moved to another event in this group.
      if (!isApiAuthorityCurrent(authority)) return
      wakeInbox()
      if (action === "rollback") {
        if (ownsPresentation() && props.items.length === 1) animatedDismiss([e])
        else dismissRsiEvents([e])
      }
    } catch (error) {
      if (!ownsPresentation()) return
      if (error instanceof ApiError && error.status === 409) {
        setNotice({ key: "rsi.operation.refresh", diagnostic: formatErrorDetails(error) })
        setHistory(true)
        wakeInbox()
      } else setNotice(bubbleFailure(error))
    } finally {
      if (ownsPresentation()) setBusy(false)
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
        <Show
          when={item().kind !== "stage"}
          fallback={
            <Show when={props.onSnoozeStage}>
              {(snooze) => (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  tone="neutral"
                  data-ui="rsi-stage-snooze"
                  onClick={() => dismiss(() => snooze()(item().auditID))}
                >
                  {t("common.close")}
                </Button>
              )}
            </Show>
          }
        >
          <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={() => animatedDismiss(props.items)}>
            {pinned(item()) ? t("rsi.event.ack") : t("common.close")}
          </Button>
        </Show>
      </div>
      <Show when={props.items.length > 1}>
        <details>
          <summary>{t("rsi.event.group", { count: props.items.length.toLocaleString(localeTag()) })}</summary>
          <For each={props.items}>
            {(event) => (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                tone="neutral"
                onClick={() => setSelectedID(event.auditID)}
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
              const authority = captureApiAuthority()
              const generation = actionGeneration
              void openRsiDock({
                scope: event.scope.scope,
                projectID: event.scope.projectID ?? null,
                subTab: "generations",
              }).catch(error => {
                if (generation === actionGeneration && isApiAuthorityCurrent(authority) && eventID() === event.auditID) {
                  setNotice(bubbleFailure(error))
                }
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
