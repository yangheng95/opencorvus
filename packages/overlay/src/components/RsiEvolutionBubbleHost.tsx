import { parsePatch } from "diff"
import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import { ApiError, captureApiAuthority } from "../services/api"
import { openConfigDialog } from "../services/config-dialog-control"
import { activeProjectDirectory } from "../services/project-directory"
import {
  acknowledgeGap,
  dismissRsiEvents,
  groupedEvents,
  pinned,
  rsiInbox,
  rsiSyncError,
  wakeInbox,
} from "../services/rsi-event-inbox"
import {
  cancelRsiOperation,
  fetchRsiGenerationDiff,
  fetchRsiOverview,
  promoteRsiCommit,
  rollbackRsiGenome,
  type RsiEvent,
} from "../services/rsi-genome"
import { localeTag, t } from "../utils/i18n"
import RsiLineageView from "./settings/RsiLineageView"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"

function EvolutionBubbleCard(props: { items: RsiEvent[] }) {
  const [index, setIndex] = createSignal(props.items.length - 1)
  const item = () => props.items[index()]!
  const [busy, setBusy] = createSignal(false)
  const [notice, setNotice] = createSignal("")
  const [history, setHistory] = createSignal(false)
  const [full, setFull] = createSignal(false)
  const [comparison, setComparison] = createSignal<{ commitSha: string; baseCommitSha: string }>()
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
      if (action === "rollback") dismissRsiEvents([e])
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
    <article class="rsi-evolution-bubble" data-action={item().kind} role="status">
      <div class="rsi-evolution-bubble-head">
        <div class="rsi-evolution-bubble-badges">
          <Badge tone={pinned(item()) ? "warn" : "ok"}>{label()}</Badge>
          <Badge tone="neutral">{item().scope.projectID ?? t("rsi.scope.global")}</Badge>
          <Show when={item().effectiveTier}>
            <code>T{item().effectiveTier}</code>
          </Show>
        </div>
        <Show when={item().kind !== "stage"}>
          <Button size="sm" variant="ghost" tone="neutral" onClick={() => dismissRsiEvents(props.items)}>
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
        {new Date(item().createdAt).toLocaleString(localeTag())} ·{" "}
        {t("rsi.event.assets", {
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
        })}
      </span>
      <Show when={item().versionNotes && ["activate", "stage"].includes(item().kind)}>
        <p class="rsi-evolution-bubble-notes-body">{item().versionNotes}</p>
      </Show>
      <Show when={diff.error}>
        <Feedback tone="error">{t("rsi.action_failed")}</Feedback>
      </Show>
      <Show when={!diff.error && !diff.loading && diff()}>
        {(d) => (
          <>
            <code>
              {d().baseCommitSha.slice(0, 8)} → {d().commitSha.slice(0, 8)}
            </code>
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
          </>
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
          onClick={() => {
            const dir = item().scope.scope === "project" ? activeProjectDirectory() : ""
            void openConfigDialog(dir ? { tab: "rsi", projectDirectory: dir } : "rsi")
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
        )}
      </Show>
    </article>
  )
}
export function RsiEvolutionBubbleHost() {
  const critical = createMemo(() => rsiInbox().items.filter(pinned))
  const groups = createMemo(() => groupedEvents(rsiInbox().items).slice(0, 3))
  return (
    <Show when={rsiInbox().gap || rsiSyncError() || critical().length || groups().length}>
      <section class="rsi-evolution-bubble-stack" aria-label={t("rsi.bubble.region_label")}>
        <Show when={rsiSyncError()}>
          <div class="rsi-evolution-bubble">{t("rsi.event.retry")}</div>
        </Show>
        <Show when={rsiInbox().gap}>
          {(gap) => (
            <div class="rsi-evolution-bubble">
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
                  void openConfigDialog("rsi")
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
      </section>
    </Show>
  )
}
