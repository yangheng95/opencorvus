import { Key } from "@solid-primitives/keyed"
import { For, Show, createResource, createSignal } from "solid-js"
import { fetchRsiOperation, type RsiEvolveResponse } from "../../services/rsi-genome"
import { captureApiAuthority } from "../../services/api"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"

export default function RsiOperationDetails(props: { id: string; revision?: RsiEvolveResponse }) {
  const [open, setOpen] = createSignal(false)
  const [data] = createResource(
    () => (open() ? { id: props.id, authority: captureApiAuthority(), revision: props.revision } : null),
    (req) => fetchRsiOperation(req.id, req.authority),
  )
  const status = (s: string) =>
    s === "queued" ? t("rsi.operation.queued") : s === "pass" || s === "fail" ? t(`rsi.trace.${s}`) : t(`rsi.plan.${s}`)
  const micro = (n: number) => t("rsi.trace.micro", { amount: n.toLocaleString(localeTag()) })
  return (
    <div class="rsi-operation-details">
      <Button size="sm" variant="ghost" tone="neutral" aria-expanded={open()} onClick={() => setOpen((v) => !v)}>
        {open() ? t("rsi.logs.hide_details") : t("rsi.trace.title")}
      </Button>
      <Show when={open()}>
        <Show when={data.error}>
          <Feedback tone="error">{t("rsi.action_failed")}</Feedback>
        </Show>
        <Show when={data.state === "pending"}>
          <div role="status">{t("common.loading")}</div>
        </Show>
        <Show when={(data.state === "ready" || data.state === "refreshing") && data.latest}>
          {(op) => (
            <div class="rsi-trace-drawer">
              <div class="rsi-trace-meta-grid">
                <span>
                  <code>operationID · {op().operationID}</code>
                </span>
                <span>
                  <code>reasonCode · {op().reasonCode}</code>
                </span>
                <span>
                  <code>correlationID · {op().correlationID}</code>
                </span>
                <Show when={op().candidateCommit}>
                  {(sha) => (
                    <span>
                      <code>commit · {sha()}</code>
                    </span>
                  )}
                </Show>
              </div>
              <Show when={(op().evaluation?.review as { notes?: string } | undefined)?.notes}>
                {(notes) => <p class="rsi-genome-item-summary">{notes()}</p>}
              </Show>
              <div class="rsi-trace-billing-row">
                <strong>
                  {op().charges.some((c) => ["held", "sent", "uncertain"].includes(c.state))
                    ? t("rsi.operation.pending")
                    : op().costMicro
                      ? t("rsi.trace.settled")
                      : op().charges.some((c) => c.micro === 0)
                        ? t("rsi.trace.free")
                        : t("rsi.trace.unbilled")}{" "}
                  · {micro(op().costMicro)} {op().pendingMicro ? "+ " + micro(op().pendingMicro) : ""}
                </strong>
                <Show
                  when={
                    op().evaluation?.meta as { state: string; changes?: { base: number; candidate: number } } | undefined
                  }
                >
                  {(meta) => (
                    <span class="rsi-genome-stat-meta">
                      {t("rsi.trace.metaResult")} · {t(`rsi.plan.${meta().state}`)}
                      <Show when={meta().changes}>
                        {(count) => (
                          <>
                            {" "}
                            ·{" "}
                            {t("rsi.trace.metaChanges", {
                              base: count().base.toLocaleString(localeTag()),
                              candidate: count().candidate.toLocaleString(localeTag()),
                            })}
                          </>
                        )}
                      </Show>
                    </span>
                  )}
                </Show>
              </div>
              <details class="rsi-trace-disclosure">
                <summary>{t("rsi.trace.nodes")}</summary>
                <div class="rsi-trace-disclosure-body">
                  <For each={op().edges.filter((e) => e.rel === "source" || e.rel === "friction")}>
                    {(edge) => (
                      <code>
                        {edge.src} → {t(`rsi.trace.${edge.rel}`)} · {edge.dst}
                      </code>
                    )}
                  </For>
                </div>
              </details>
              <Key each={op().plans} by="id">
                {(plan) => (
                  <details class="rsi-trace-disclosure">
                    <summary>
                      {t("rsi.trace.plan")} · {t(`rsi.trace.${plan().purpose}`)} · {t(`rsi.plan.${plan().state}`)} ·{" "}
                      {plan().id}
                    </summary>
                    <div class="rsi-trace-disclosure-body">
                      <code>
                        {plan().modelID} → {plan().apiModelID}
                      </code>
                      <For each={op().runs.filter((run) => run.planID === plan().id)}>
                        {(run) => (
                          <div class="rsi-genome-version-notes">
                            <code>
                              {run.pairID} · {run.revisionID}
                            </code>
                            <code>
                              {t(`rsi.trace.${run.arm}`)} #{run.rep.toLocaleString(localeTag())}.
                              {run.attempt.toLocaleString(localeTag())} · {status(run.state)} · {run.id}
                            </code>
                          </div>
                        )}
                      </For>
                    </div>
                  </details>
                )}
              </Key>
              <details class="rsi-trace-disclosure">
                <summary>
                  {t("rsi.trace.calls")} · {op().charges.length.toLocaleString(localeTag())}
                </summary>
                <div class="rsi-trace-disclosure-body">
                  <For each={op().charges}>
                    {(call) => (
                      <div class="rsi-genome-version-notes">
                        <code>
                          {call.runID} → {call.callID} → {call.usageID}
                        </code>
                        <span>
                          {t(`rsi.trace.${call.state}`)} ·{" "}
                          {call.micro === null
                            ? call.state === "released"
                              ? t("rsi.trace.released")
                              : t("rsi.operation.pending")
                            : micro(call.micro)}
                        </span>
                      </div>
                    )}
                  </For>
                </div>
              </details>
              <Show when={op().activations.length > 0 || op().audits.length > 0}>
                <div class="rsi-trace-links">
                  <For each={op().activations}>
                    {(a) => (
                      <code>
                        {t("rsi.lineage.title")} · {a.priorID} → {a.id} · {a.commitSha}
                      </code>
                    )}
                  </For>
                  <For each={op().audits}>
                    {(a) => (
                      <code>
                        #{a.seq.toLocaleString(localeTag())} · {a.operationID} → {a.id}
                      </code>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          )}
        </Show>
      </Show>
    </div>
  )
}
