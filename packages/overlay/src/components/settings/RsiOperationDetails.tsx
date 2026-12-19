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
        <Show when={!data.error && data.latest}>
          {(op) => (
            <div class="rsi-genome-drawer">
              <code>operationID · {op().operationID}</code>
              <code>reasonCode · {op().reasonCode}</code>
              <Show when={(op().evaluation?.review as { notes?: string } | undefined)?.notes}>
                {(notes) => <p class="rsi-genome-item-summary">{notes()}</p>}
              </Show>
              <code>correlationID · {op().correlationID}</code>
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
                  <strong>
                    {t("rsi.trace.metaResult")} · {t(`rsi.plan.${meta().state}`)}
                    <Show when={meta().changes}>
                      {(count) => (
                        <span>
                          {" "}
                          ·{" "}
                          {t("rsi.trace.metaChanges", {
                            base: count().base.toLocaleString(localeTag()),
                            candidate: count().candidate.toLocaleString(localeTag()),
                          })}
                        </span>
                      )}
                    </Show>
                  </strong>
                )}
              </Show>
              <details>
                <summary>{t("rsi.trace.nodes")}</summary>
                <For each={op().edges.filter((e) => e.rel === "source" || e.rel === "friction")}>
                  {(edge) => (
                    <code>
                      {edge.src} → {t(`rsi.trace.${edge.rel}`)} · {edge.dst}
                    </code>
                  )}
                </For>
              </details>
              <Key each={op().plans} by="id">
                {(plan) => (
                  <details>
                    <summary>
                      {t("rsi.trace.plan")} · {t(`rsi.trace.${plan().purpose}`)} · {t(`rsi.plan.${plan().state}`)} ·{" "}
                      {plan().id}
                    </summary>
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
                  </details>
                )}
              </Key>
              <details>
                <summary>
                  {t("rsi.trace.calls")} · {op().charges.length.toLocaleString(localeTag())}
                </summary>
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
              </details>
              <code>{op().candidateCommit}</code>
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
          )}
        </Show>
      </Show>
    </div>
  )
}
