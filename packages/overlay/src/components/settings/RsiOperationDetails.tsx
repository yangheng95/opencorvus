import { Key } from "@solid-primitives/keyed"
import { For, Show, createEffect, createResource, createSignal, createUniqueId, onCleanup } from "solid-js"
import { fetchRsiOperation, type RsiEvolveResponse, type RsiOverviewResponse } from "../../services/rsi-genome"
import { captureApiAuthority } from "../../services/api"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { RsiInfoIcon } from "./RsiInfoIcon"

export default function RsiOperationDetails(props: {
  id: string
  revision?: RsiEvolveResponse | RsiOverviewResponse["plans"][number]
  planID?: string
}) {
  const [open, setOpen] = createSignal(false)
  const regionID = `rsi-operation-trace-${createUniqueId()}`
  let activeFetch: AbortController | undefined
  function abortActiveFetch() {
    activeFetch?.abort(new DOMException("RSI operation details request aborted", "AbortError"))
    activeFetch = undefined
  }
  onCleanup(abortActiveFetch)
  createEffect(() => {
    if (!open()) abortActiveFetch()
  })
  const [data] = createResource(
    () => (open() ? { id: props.id, authority: captureApiAuthority(), revision: props.revision } : null),
    async (req) => {
      abortActiveFetch()
      const controller = new AbortController()
      activeFetch = controller
      try {
        return await fetchRsiOperation(req.id, req.authority, controller.signal)
      } catch (error) {
        if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
          return undefined
        }
        throw error
      } finally {
        if (activeFetch === controller) activeFetch = undefined
      }
    },
  )
  const status = (s: string) =>
    s === "queued" ? t("rsi.operation.queued") : s === "pass" || s === "fail" ? t(`rsi.trace.${s}`) : t(`rsi.plan.${s}`)
  const micro = (n: number) => t("rsi.trace.micro", { amount: n.toLocaleString(localeTag()) })
  return (
    <div class="rsi-operation-details">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        tone="neutral"
        aria-expanded={open()}
        aria-controls={regionID}
        onClick={() => setOpen((v) => !v)}
      >
        {t("rsi.trace.title")}
      </Button>
      <Show when={open()}>
        <div id={regionID}>
        <Show when={data.error}>
          <Feedback tone="error">{t("rsi.action_failed")}</Feedback>
        </Show>
        <Show when={data.state === "pending"}>
          <div role="status">{t("common.loading")}</div>
        </Show>
        <Show when={(data.state === "ready" || data.state === "refreshing") && data.latest}>
          {(op) => (
            <div class="rsi-trace-drawer">
              <Show when={(op().evaluation?.review as { notes?: string } | undefined)?.notes}>
                {(notes) => <p class="rsi-genome-item-summary">{notes()}</p>}
              </Show>
              <div class="rsi-trace-billing-row">
                <strong>{t("rsi.trace.recordedCost", { amount: micro(op().costMicro) })}</strong>
                <Show when={op().pendingMicro > 0}>
                  <span>
                    {t("rsi.operation.pending")} · {micro(op().pendingMicro)}
                  </span>
                </Show>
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
                <RsiInfoIcon
                  label={t("rsi.info.operation_ids")}
                  heading={t("rsi.info.operation_ids")}
                  entries={[
                    { label: t("rsi.info.operation_id"), value: op().operationID, mono: true },
                    { label: t("rsi.info.reason_code"), value: op().reasonCode, mono: true },
                    { label: t("rsi.info.correlation_id"), value: op().correlationID, mono: true },
                    ...(op().candidateCommit
                      ? [{ label: t("rsi.info.commit"), value: op().candidateCommit!.slice(0, 12), mono: true }]
                      : []),
                    ...Array.from(Map.groupBy(op().charges, (call) => call.state)).map(([state, calls]) => ({
                      label: t(`rsi.trace.${state}`),
                      value: calls.length.toLocaleString(localeTag()),
                    })),
                  ]}
                />
              </div>
              <Show when={op().edges.some((e) => e.rel === "source" || e.rel === "friction")}>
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
              </Show>
              <Key each={op().plans} by="id">
                {(plan) => (
                  <details class="rsi-trace-disclosure" open={plan().id === props.planID}>
                    <summary>
                      {t("rsi.trace.plan")} · {t(`rsi.trace.${plan().purpose}`)} · {t(`rsi.plan.${plan().state}`)}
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
              <Show when={op().charges.length > 0}>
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
                            {t(`rsi.trace.${call.state}`)}
                            {call.micro !== null
                              ? ` · ${micro(call.micro)}`
                              : call.state === "released"
                                ? ""
                                : ` · ${t("rsi.operation.pending")}`}
                          </span>
                        </div>
                      )}
                    </For>
                  </div>
                </details>
              </Show>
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
        </div>
      </Show>
    </div>
  )
}
